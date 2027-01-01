import { SCENE_KEYS } from './scene-order';
import type { TrackAnalysis } from '../audio/analysis-core';
import type { AudioEngine } from '../audio/engine';
import type { FeatureExtractor, GridOverride } from '../audio/features';
import type { FrameStats } from '../ui/frame-pacing';
import type { PresetPanel } from '../ui/preset-panel';
import { NATIVE_SCENES } from '../viz/scene-info';
import type { DjMode } from './dj-mode';
import type { Director } from './director';
import type { OutputStats } from './link';
import type { OperatorRefs } from './operator-dom';
import type { Show } from './show';
import { progressAt } from './stage-logic';
import type { StageView } from './stage-view';
import type { Transition } from './visual';
import type { VisualList } from './visual-list';

// Milliseconds. The shell also guards the entire run, including a stuck GPU or IPC call.
const STARTUP_MS = 15000; // Analysis and opening a second GPU context can take longer than a change.
const CHANGE_MS = 20000; // Enough for a wild phrase or a cold scene and its blend, also on a busy computer.
const POLL_MS = 30; // The frame observer below, not this poll, times each landing.
const CAPTURE_ATTEMPTS = 4; // A busy driver may not have a picture on the first request.
const RETRY_MS = 200; // Let the compositor present again between attempts.
const FPS_MS = 1000;
const PANEL_MS = 700; // Three paired samples, one on each side of opening and closing the panel.
const OUTPUT_SAMPLE_MS = 200;
const MODE_MS = 350;
const SETTLE_MS = 900; // After a quick warm-up and the blend, let trails fill in before a PNG.
const LANDING_MS = 50; // Maximum error, measured on the first presented frame at or past the landing.
const DROP_LEAD = 1.2; // Seconds before a drop, comfortably outside the slam's pull.
const PHRASE_LEAD = 1.4; // Seconds into the first post-drop phrase, leaving over half the wild pace.
const SEEK_SECONDS = 5; // One Shift+Right while paused.
const SEEK_TOLERANCE = 0.02; // Seconds of media-clock rounding.
const BEATS_PER_BAR = 4; // The grid used by the feature extractor.
const CITY = 'scene:city';
const FLIGHT = 'scene:' + NATIVE_SCENES[16].slug;

interface SmokeApp {
  stage: StageView;
  dj?: DjMode;
  show: Show;
  director: Director;
  list: VisualList;
  engine: AudioEngine;
  features: FeatureExtractor;
  refs: OperatorRefs;
  presetPanel: PresetPanel;
  analysis(): TrackAnalysis | null;
  analysisMs(): number;
  outputShowing(): string | null;
  outputSettled(): boolean;
  measureOutput(ms: number): Promise<OutputStats | null>;
  setLinkCost(counter: { ms: number; messages: number } | null): void;
  setStage(on: boolean): void;
  toggleOutput(): Promise<void>;
  applyPalette(): void;
}

type Target = 'main' | 'output';

interface SceneShot {
  name: string;
  window: Target;
  scene: string;
  lit: number | null;
  stage: { x: number; y: number; width: number; height: number };
}

interface Change {
  id: string;
  transition: Transition;
  startMs: number | null;
  landed: number | null;
}

/** Observe the actual stage handoff and its frame clock, independently of the director's prediction. */
export class SmokeTrace {
  count = 0;
  last: Change | null = null;

  requested(id: string, transition: Transition): void {
    this.count++;
    this.last = { id, transition, startMs: null, landed: null };
  }

  frame(id: string | undefined, mixing: boolean, nowMs: number, songSeconds: number): void {
    const last = this.last;
    if (!last || last.id !== id || last.landed !== null) return;
    if (last.startMs === null) {
      if (!mixing) return;
      last.startMs = nowMs;
    }
    const progress = progressAt(last.startMs, nowMs, last.transition);
    if ((mixing || progress === 1) && progress >= last.transition.landing) last.landed = songSeconds;
  }

  /** The phrase grid comes from analysis. A drop is checked against its detected time itself. */
  result(id: string, target: number, grid: GridOverride | null) {
    const last = this.last;
    if (!last || last.id !== id || last.landed === null) throw new Error('No transition landing was presented for ' + id);
    if ((last.transition.style === 'slam') !== (grid === null)) throw new Error('Unexpected ' + last.transition.style + ' on ' + id);
    let expected = target;
    if (grid) {
      const beat = 60 / grid.bpm;
      const first = grid.offset + grid.downbeat * beat;
      const bar = BEATS_PER_BAR * beat;
      expected = first + Math.round((target - first) / bar) * bar;
    }
    const errorMs = (last.landed - expected) * 1000;
    if (Math.abs(errorMs) > LANDING_MS) throw new Error(id + ' landed ' + errorMs.toFixed(1) + ' ms from ' + expected.toFixed(3) + ' s');
    return { id, style: last.transition.style, expected, landed: last.landed, errorMs };
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function key(key: string, shiftKey = false): void {
  const code = key === '.' ? 'Period' : key === ',' ? 'Comma' : /^\d$/.test(key) ? 'Digit' + key : key.length === 1 ? 'Key' + key.toUpperCase() : key;
  (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true, cancelable: true }));
}

function fps(stats: FrameStats, canvas: string) {
  return { fps: Math.round(stats.fps * 10) / 10, p95Ms: Math.round(stats.p95Ms * 100) / 100, frames: stats.frames, seconds: Math.round(stats.seconds * 100) / 100, canvas };
}

/** Track seconds differ between two source tempos. Compare their fractional beats at the master tempo. */
export function beatErrorMs(positionA: number, gridA: GridOverride, positionB: number, gridB: GridOverride, heardBpm: number): number {
  const beats = (positionA - gridA.offset) * gridA.bpm / 60 - (positionB - gridB.offset) * gridB.bpm / 60;
  return Math.abs(beats - Math.round(beats)) * 60000 / heardBpm;
}

/** The desktop check exercises the running show and the real MessagePort with both windows hidden. */
export async function runSmoke(app: SmokeApp, desktop = false): Promise<void> {
  const { stage, show, director, list, engine, features, refs, presetPanel } = app;
  const bridge = window.subgrid;
  if (!bridge) throw new Error('The desktop check requires the SUBGRID window.');
  const shots: string[] = [];
  const sceneShots: SceneShot[] = [];
  let captureRetries = 0;
  let linked = false;
  let step = '';
  const trace = new SmokeTrace();
  const originalShow = stage.show;
  const originalFrame = stage.onFrame;
  // A single cold frame can stop both screens and still be hidden by the 95th percentile.
  let lastFrameMs = 0;
  let openingPanel = false;
  let panelGapMs = 0;
  let simulateFailure: string | null = null;
  stage.show = (visual, transition) => {
    if (simulateFailure === visual.id) return Promise.reject(new Error('Simulated GPU failure'));
    trace.requested(visual.id, transition);
    return originalShow.call(stage, visual, transition);
  };
  stage.onFrame = (frame, now) => {
    if (openingPanel && lastFrameMs > 0) panelGapMs = Math.max(panelGapMs, now - lastFrameMs);
    lastFrameMs = now;
    trace.frame(stage.showing?.id, stage.transitioning, now, frame.time);
    originalFrame?.(frame, now);
  };
  const enter = (name: string) => {
    step = name;
    bridge.smokeStep(name);
  };
  const until = async (condition: () => boolean, limitMs = CHANGE_MS) => {
    const start = performance.now();
    while (!condition()) {
      if (performance.now() - start > limitMs) {
        throw new Error(`Timed out at ${features.frame.time.toFixed(3)} s (main ${stage.showing?.id}, next ${show.upcoming?.id}, output ${app.outputShowing()})`);
      }
      await wait(POLL_MS);
    }
  };
  const both = (id: string) => show.current?.id === id && stage.showing?.id === id && !stage.transitioning && (!linked || (app.outputShowing() === id && app.outputSettled()));
  const change = async (name: string, id: string, action: () => void | Promise<unknown>) => {
    enter(name + ' to show ' + id + (linked ? ' in both windows' : ''));
    const before = trace.count;
    await action();
    await until(() => trace.count > before && both(id));
    check(trace.last?.startMs !== null && trace.last?.id === id, 'No mix was drawn for ' + id);
  };
  const capture = async (name: string, target: Target = 'main') => {
    enter(name + ' screenshot');
    for (let attempt = 1; ; attempt++) {
      try {
        shots.push(await bridge.smokeCapture(name, target));
        return;
      } catch (error) {
        if (attempt >= CAPTURE_ATTEMPTS) throw error;
        captureRetries++;
        await wait(RETRY_MS);
      }
    }
  };
  const toggleInfo = (label: string) => {
    const button = refs.settings.panel.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
    check(button, 'Missing switch ' + label);
    button.click();
  };
  const checkStageControls = () => {
    const controls = document.querySelectorAll<HTMLElement>('.app > :not(.stage), .dj-console, .dj-waves');
    for (const control of controls) check(!control.checkVisibility(), 'Stage shows ' + control.className);
  };
  const checkDj = async (dj: DjMode) => {
    enter('opening the DJ console');
    refs.djButton.click();
    await until(() => dj.active && !refs.djButton.disabled, STARTUP_MS);
    try {
      const player = dj.engine;
      check(player && refs.app.classList.contains('is-dj'), 'The DJ deck did not open.');
      const first = player.decks.a;
      const second = player.decks.b;
      const buttons = refs.queueList.querySelectorAll<HTMLButtonElement>('.track-load[data-deck="b"]');
      check(buttons[1], 'Missing deck B load button on the second test track.');
      enter('loading deck B and analysing both beat grids');
      buttons[1].click();
      await until(() => first.state.playing && second.state.loaded, STARTUP_MS);
      await until(() => !!dj.grid('a') && !!dj.grid('b') && !!first.state.trackBpm && !!second.state.trackBpm, STARTUP_MS);
      const gridA = dj.grid('a');
      const gridB = dj.grid('b');
      check(gridA && gridB, 'Both DJ tracks need grids.');
      enter('starting deck B in sync with deck A');
      first.setMaster();
      second.setQuantize(true);
      second.setSync(true);
      second.play();
      // Snapshot the two playheads from the same audio block. The display refresh
      // can be much slower than the worklet on a virtual GPU.
      let pair = await player.snapshot();
      check(pair.a.playing && pair.b.playing && pair.b.synced, 'The DJ audio thread did not start in sync.');
      const startA = pair.a.position;
      const startB = pair.b.position;
      let phaseMs = 0;
      let maxReportMs = 0;
      let maxClockErrorMs = 0;
      let peak = 0;
      enter('ten audio worklet readings with both decks in sync');
      for (let sample = 0; sample < 10; sample++) {
        const start = performance.now();
        const previous = pair;
        do {
          await wait(POLL_MS);
          pair = await player.snapshot();
          check(pair.a.playing && pair.b.playing && pair.b.synced && pair.a.bpm, 'DJ playback or sync stopped.');
          const elapsedMs = performance.now() - start;
          maxReportMs = Math.max(maxReportMs, elapsedMs);
          check(elapsedMs < 3000, `Late DJ sample ${sample}: ${Math.round(elapsedMs)} ms wall, ` +
            `${Math.round(1000 * (pair.time - previous.time))} ms audio, ` +
            `A +${(pair.a.position - previous.a.position).toFixed(3)} s, B +${(pair.b.position - previous.b.position).toFixed(3)} s`);
        } while (pair.a.position === previous.a.position || pair.b.position === previous.b.position);
        const seconds = pair.time - previous.time;
        check(seconds > 0, 'Audio worklet clock did not advance.');
        for (const id of ['a', 'b'] as const) {
          const actual = pair[id].position - previous[id].position;
          const expected = seconds * pair[id].speed;
          maxClockErrorMs = Math.max(maxClockErrorMs, 1000 * Math.abs(actual - expected));
        }
        check(maxClockErrorMs < 20, 'DJ playback diverged from its audio clock by ' + maxClockErrorMs.toFixed(2) + ' ms.');
        phaseMs = Math.max(phaseMs, beatErrorMs(pair.a.position, gridA, pair.b.position, gridB, pair.a.bpm));
        peak = Math.max(peak, player.mixer.masterLevel());
      }
      const advancedA = pair.a.position - startA;
      const advancedB = pair.b.position - startB;
      check(advancedA > 0 && advancedB > 0, 'Both DJ playheads must advance.');
      check(phaseMs < 5, 'DJ phase error reached ' + phaseMs.toFixed(2) + ' ms.');
      check(peak > 0, 'Silent DJ master.');
      enter('the displayed playheads and sync indicators');
      await until(() => first.state.position > startA && second.state.position > startB
        && first.state.playing && second.state.playing && second.state.synced, 2000);
      // The audio may already be playing while the compositor still shows LOADING.
      // Verify the visible controls, then allow two complete frames before capture.
      const ready = '.dj-deck[aria-busy="false"]';
      await until(() => refs.app.querySelectorAll(ready + ' .play.is-playing').length === 2
        && !!refs.app.querySelector(ready + '[data-deck="b"] [title="Sync to the master deck"][aria-pressed="true"]'), 2000);
      let presented = 0;
      const nextFrame = () => {
        if (++presented < 3) requestAnimationFrame(nextFrame);
      };
      requestAnimationFrame(nextFrame);
      await until(() => presented === 3, STARTUP_MS);
      await capture('17-dj-deck');
      app.setStage(true);
      try {
        checkStageControls();
        check(refs.hud.visibleTitle, 'Missing stage title with DJ decks open.');
      } finally {
        app.setStage(false);
      }
      return { advancedA, advancedB, phaseMs, peak, maxReportMs, maxClockErrorMs };
    } finally {
      key('d');
      await until(() => !dj.active && !refs.app.classList.contains('is-dj') && engine.playing, STARTUP_MS);
    }
  };
  const mainFrames = async (ms: number) => {
    stage.beginCapture();
    await wait(ms);
    const size = stage.canvasSize();
    return fps(stage.endCapture(), size.width + 'x' + size.height);
  };
  const outputFrames = async (ms: number) => {
    const stats = await app.measureOutput(ms);
    check(stats, 'The output window did not answer the frame-rate request.');
    return stats;
  };
  const captureScene = async (name: string, target: Target = 'main', measured?: OutputStats) => {
    enter(name + ' lit pixels');
    const lit = target === 'main' ? await stage.measureLit() : (measured ?? await outputFrames(OUTPUT_SAMPLE_MS)).lit;
    const rect = refs.stage.getBoundingClientRect();
    const crop = target === 'main'
      ? { x: rect.left / innerWidth, y: rect.top / innerHeight, width: rect.width / innerWidth, height: rect.height / innerHeight }
      : { x: 0, y: 0, width: 1, height: 1 };
    await capture(name, target);
    sceneShots.push({ name, window: target, scene: stage.showing?.id ?? '', lit, stage: crop });
  };
  const option = (group: string, label: string) => {
    const buttons = refs.visualsPanel.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`);
    const button = [...buttons].find((candidate) => candidate.textContent === label);
    check(button, 'No ' + label + ' option under ' + group);
    button.click();
  };
  const arrows = async (target: Target) => {
    enter(target + ' NEXT name and ready cue');
    await until(() => !!show.upcoming?.ready);
    const from = show.current?.id;
    const next = show.upcoming;
    check(from && next && next.id !== from && refs.nextName.textContent === next.name, 'The notch did not announce the ready visual.');
    const press = (arrow: 'ArrowLeft' | 'ArrowRight') => target === 'main' ? key(arrow) : bridge.smokeOutputKey(arrow);
    await change(target + ' Right', next.id, () => press('ArrowRight'));
    const to = stage.showing?.id;
    const output = app.outputShowing();
    await change(target + ' Left', from, () => press('ArrowLeft'));
    return { from, announced: next.id, to, output, back: stage.showing?.id, outputBack: app.outputShowing() };
  };
  const seek = async (time: number) => {
    engine.pause();
    engine.seek(time);
    await until(() => !features.frame.playing && Math.abs(features.frame.time - engine.audiblePosition) < SEEK_TOLERANCE);
  };
  try {
    enter('the analysed test track and first scene');
    option('Mix', 'All');
    check(show.settings.mix === 'all' && !show.settings.auto, 'Expected scene cues with AUTO off.');
    const first = 'scene:' + NATIVE_SCENES[0].slug;
    await until(() => !!app.analysis() && engine.playing && both(first), STARTUP_MS);
    const analysis = app.analysis();
    const grid = features.getGrid();
    check(analysis && analysis.drops.length && grid, 'The test track needs both a beat grid and a drop.');
    const dropAt = analysis.drops[0];
    const featured = list.entries.at(-1)!;

    // Native package check for machines without a discrete GPU. The full visual and timing
    // suite still runs by default. Exercise the same analysis, playback and pixel assertions.
    if (desktop) {
      const update = await bridge.updateStatus();
      check(bridge.sandboxed, 'Expected a sandboxed renderer.');
      check(refs.queueList.querySelectorAll('.track').length === 2, 'Expected both launch tracks exactly once.');
      // Sample the same section of the generated track on slow and fast machines.
      await seek(dropAt + PHRASE_LEAD);
      await engine.play();
      await wait(SETTLE_MS);
      await captureScene('desktop-operator');
      const dj = app.dj && await checkDj(app.dj);
      enter('the second window and the same 3D scene');
      // Keep the test track away from its end during cold initialization of a second GPU context.
      await seek(dropAt + PHRASE_LEAD);
      await app.toggleOutput();
      linked = true;
      await until(() => both(first), STARTUP_MS);
      await seek(dropAt + PHRASE_LEAD);
      await engine.play();
      await wait(SETTLE_MS);
      await captureScene('desktop-output', 'output');
      await bridge.smokeFinish({
        desktop: true, sandboxed: bridge.sandboxed, manualUpdate: update.portable, backend: stage.backend, bpm: grid.bpm, duration: engine.duration,
        drops: Array.from(analysis.drops), scenes: list.entries.length, selectable: list.available.map(entry => entry.id), dj, shots, captureRetries,
        visuals: { shots: sceneShots },
      });
      return;
    }

    enter('the operator frame rate on ' + first);
    const windowed = await mainFrames(FPS_MS);
    for (const [index, scene] of NATIVE_SCENES.entries()) {
      if (engine.duration - engine.position < 12) {
        await seek(dropAt + PHRASE_LEAD);
        await engine.play();
      }
      const id = 'scene:' + scene.slug;
      if (index) await change('scene ' + (index + 1), id, () => (index < SCENE_KEYS ? key(String(index + 1)) : show.pick(id)));
      await capture(`${index + 1}-operator-${scene.slug}`);
    }
    app.setStage(true);
    await change('stage mode', first, () => key('1'));
    checkStageControls();
    const stageTitle = refs.hud.visibleTitle;
    check(stageTitle, 'Stage title missing by default.');
    toggleInfo('INFO ON STAGE');
    const extras = [...document.querySelectorAll<HTMLElement>('.app *')].filter((el) => !el.closest('svg') && !el.classList.contains('stage') && !el.querySelector('canvas') && el.tagName !== 'CANVAS' && el.checkVisibility() && el.getBoundingClientRect().width > 0);
    check(!extras.length, 'Stage mode shows more than the picture: ' + extras.slice(0, 3).map((el) => el.className).join(', '));
    const stageClear = !refs.hud.el.checkVisibility() && !extras.length;
    check(stageClear, 'Stage overlay still visible.');
    await capture('5-stage-mode');
    toggleInfo('INFO ON STAGE');
    enter('the stage frame rate on ' + first);
    const stageFps = await mainFrames(FPS_MS);

    enter('the first drop for stage comparisons');
    await seek(dropAt + PHRASE_LEAD);
    await engine.play();
    await change('select city', CITY, () => show.pick(CITY));
    await wait(SETTLE_MS);
    await captureScene('10-stage-city');
    await change('switch scenes', FLIGHT, () => show.pick(FLIGHT));
    const flightStage = await mainFrames(FPS_MS);
    await captureScene('11-stage-flight');
    app.setStage(false);
    enter('the operator rate on ' + FLIGHT);
    const flightWindowed = await mainFrames(FPS_MS);
    await captureScene('9-operator-flight');
    await change('switch scenes', CITY, () => show.pick(CITY));
    await wait(SETTLE_MS);
    await captureScene('8-operator-city');

    await change('scene key 1', first, () => key('1'));
    enter('the output window rendering ' + first);
    await app.toggleOutput();
    linked = true;
    await until(() => both(first), STARTUP_MS);
    // The first frames of a window that has just opened can still be black.
    await wait(SETTLE_MS);
    const initialOutput = await outputFrames(OUTPUT_SAMPLE_MS);
    const outputClear = !initialOutput.hudVisible && initialOutput.visibleTitle === null;
    check(outputClear, 'Output overlay visible by default.');
    await capture('6-output-window', 'output');
    toggleInfo('INFO IN OUTPUT');
    const outputTitle = (await outputFrames(OUTPUT_SAMPLE_MS)).visibleTitle;
    check(outputTitle && outputTitle === refs.hud.visibleTitle, 'Output title does not match the song.');
    toggleInfo('INFO IN OUTPUT');

    // A button keeps focus here. A hidden page still receives DOM key events.
    refs.presetNext.focus();
    const mainKeys = await arrows('main');
    const outputKeys = await arrows('output');
    enter('Shift+Right to seek five seconds without a visual change');
    await seek(dropAt + PHRASE_LEAD);
    await until(() => !!show.upcoming?.ready);
    const announced = show.upcoming?.id;
    const settings = show.settings;
    const beforeSeek = trace.count;
    const position = engine.position;
    key('ArrowRight', true);
    await until(() => features.frame.time > position + SEEK_SECONDS / 2);
    const jump = engine.position - position;
    check(Math.abs(jump - SEEK_SECONDS) < SEEK_TOLERANCE && !engine.playing && settings === show.settings && announced === show.upcoming?.id && beforeSeek === trace.count && both(first), 'Shift+Right changed something besides the playhead.');
    await engine.play();

    await change('ninth scene shortcut', CITY, () => key('9'));
    await wait(SETTLE_MS);
    await captureScene('12-output-city', 'output');
    await change('switch scenes with output', FLIGHT, () => show.pick(FLIGHT));
    const cost = { ms: 0, messages: 0 };
    app.setLinkCost(cost);
    const output = await outputFrames(FPS_MS);
    app.setLinkCost(null);
    check(cost.messages && output.messagesPerSecond > 0, 'No features reached the output window.');
    await captureScene('13-output-flight', 'output', output);

    await change('last scene', featured.id, () => show.pick(featured.id));
    await wait(SETTLE_MS);
    await captureScene('14-operator-finale');
    await captureScene('15-output-finale', 'output');
    const finale = { name: featured.name, shown: stage.showing?.id === featured.id, outputShows: app.outputShowing() === featured.id };

    const panelRates = async (state: string) => {
      enter('both frame rates with list ' + state);
      const [main, remote] = await Promise.all([mainFrames(PANEL_MS), outputFrames(PANEL_MS)]);
      return { main: main.fps, mainP95Ms: main.p95Ms, output: remote.fps, outputP95Ms: remote.p95Ms };
    };
    const closed = await panelRates('closed');
    enter('the list and ORIGINALS group');
    openingPanel = true;
    refs.presetWell.click();
    key('Home');
    await until(() => presetPanel.isOpen && [...presetPanel.el.querySelectorAll('.pp-row.is-head:not([hidden]) .pp-name')].some((row) => row.textContent === 'ORIGINALS'));
    // The rows are virtual. Count the full list using its footer instead of the small pool of DOM nodes.
    const rows = Number(presetPanel.el.querySelector('.pp-totals b')?.textContent);
    const open = await panelRates('open');
    openingPanel = false;
    await capture('16-operator-scene-list');
    enter('Fast, Calm, All and number search without changing the live scene');
    const checkGroup = (name: string, count: number) => {
      const chip = presetPanel.el.querySelector<HTMLButtonElement>(`.pp-chip[title="${name}"]`);
      check(chip, 'Missing visual group ' + name);
      chip.click();
      const shown = presetPanel.el.querySelector('.pp-count')?.textContent;
      const visible = [...presetPanel.el.querySelectorAll<HTMLElement>('.pp-row[data-speed]:not([hidden])')];
      check(chip.getAttribute('aria-pressed') === 'true' && shown === count + ' visuals', name + ' list shows ' + shown);
      check(visible.length && visible.every(row => name === 'All' || row.dataset.speed === name.toUpperCase()), 'Wrong visual speed in ' + name);
    };
    checkGroup('Fast', 56);
    checkGroup('Calm', 21);
    checkGroup('All', rows);
    const search = presetPanel.el.querySelector<HTMLInputElement>('.pp-input');
    check(search && search === document.activeElement, 'Scene search lost keyboard focus');
    search.value = String(rows);
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const hit = presetPanel.el.querySelector('.pp-row.is-highlight:not([hidden]) .pp-name');
    check(presetPanel.el.querySelector('.pp-count')?.textContent === '1 match' && hit?.textContent === featured.name, 'Number search failed');
    check(both(featured.id), 'Filtering or searching changed the live scene');
    refs.presetWell.click();
    const panel = { open: true, rows, panelGapMs, closed: !presetPanel.isOpen, fps: { closed, open, closedAgain: await panelRates('closed again') } };

    const last = featured;
    const broken = list.entries[0];
    enter('a failed GPU request without disturbing either picture');
    simulateFailure = broken.id;
    show.pick(broken.id);
    await until(() => list.isFailed(broken.id) && !!show.upcoming);
    simulateFailure = null;
    const failure = { name: broken.name, failed: list.isFailed(broken.id), message: list.failures().find((item) => item.id === broken.id)?.message, keptRunning: both(last.id) };
    await change('period to skip the failed scene', list.entries[1].id, () => key('.'));
    const to = stage.showing?.id;
    await change('comma to go back in list order', last.id, () => key(','));
    const next = { from: last.id, skipped: broken.id, to, back: stage.showing?.id };
    await change('manual retry', broken.id, () => show.pick(broken.id));
    check(!list.isFailed(broken.id), 'The recovered scene is still disabled.');

    const caps = [];
    for (const cap of [60, 120, 0] as const) {
      enter('FPS cap ' + cap + ' in both windows');
      option('FPS cap', cap ? String(cap) : 'Display');
      await wait(MODE_MS);
      const [loop, remote] = await Promise.all([mainFrames(FPS_MS), outputFrames(FPS_MS)]);
      caps.push({ requested: cap, main: stage.visualSettings.fpsCap, output: remote.fpsCap, mainFps: loop.fps, outputFps: remote.fps });
    }
    for (const mix of ['Fast', 'Calm', 'All'] as const) {
      option('Mix', mix);
      await until(() => !!show.upcoming?.ready && !!show.upcoming && list.allows(list.entry(show.upcoming.id)!, show.settings.mix));
      check(show.settings.mix === mix.toLowerCase(), 'Mix did not follow the menu');
    }

    // Repeat the same passages with LOCK so the same bar and the same drop have to pass unchanged.
    enter('wild pace and a prepared scene');
    option('Pace', 'Wild');
    check(show.settings.pace === 'wild', 'The pace did not follow the VISUALS menu.');
    const passage = async (kind: 'phrase' | 'drop', locked: boolean, expected = 0) => {
      enter((locked ? 'LOCK through ' : 'AUTO on ') + (kind === 'drop' ? 'the drop' : 'a bar line') + ' in both windows');
      await seek(kind === 'drop' ? dropAt - DROP_LEAD : dropAt + PHRASE_LEAD);
      await until(() => !!show.upcoming?.ready);
      if (!show.settings.auto) key('a');
      if (show.settings.locked !== locked) key('l');
      check(show.settings.auto && show.settings.locked === locked, 'A or L did not reach the show.');
      if (!locked) await until(() => director.plan !== null);
      const plan = director.plan;
      check(locked ? !plan : plan?.kind === kind, 'Unexpected AUTO plan: ' + plan?.kind);
      const target = kind === 'drop' ? dropAt : plan?.time ?? expected;
      const from = show.current?.id;
      const nextId = show.upcoming?.id;
      const count = trace.count;
      const drops = features.frame.dropCount;
      check(from && nextId && nextId !== from, 'No new scene cued.');
      await engine.play();
      await until(() => features.frame.time >= target + LANDING_MS / 1000);
      if (kind === 'drop') check(features.frame.dropCount > drops, 'The test track did not cross the analysed drop.');
      const id = locked ? from : nextId;
      await until(() => both(id));
      engine.pause();
      check(trace.count === count + Number(!locked), 'Wrong number of visual changes.');
      if (!locked) check(show.current?.automatic, 'The change was not automatic.');
      return { from, id, output: app.outputShowing(), at: target, landing: locked ? null : trace.result(id, target, kind === 'drop' ? null : grid) };
    };
    const phrase = await passage('phrase', false);
    const drop = await passage('drop', false);
    const lockedPhrase = await passage('phrase', true, phrase.at);
    const lockedDrop = await passage('drop', true);
    const auto = { dropAt, from: drop.from, afterDrop: drop.id, afterLockedDrop: lockedDrop.id, phrase, drop, lockedPhrase, lockedDrop };

    show.setSettings({ auto: false, locked: false });
    enter('Pulse in the magma palette');
    await engine.play();
    app.applyPalette();
    const pulse = NATIVE_SCENES.findIndex((scene) => scene.slug === 'pulse');
    check(pulse >= 0, 'Pulse is missing from the native scenes.');
    if (!both('scene:pulse')) await change('magma palette', 'scene:pulse', () => key(String(pulse + 1)));
    else await wait(MODE_MS);
    await capture('7-operator-magma-pulse');
    const dj = app.dj && await checkDj(app.dj);
    const ctx = engine.ctx;
    const toMs = (seconds: number) => Math.round(seconds * 10000) / 10;
    enter('the report and console log');
    await bridge.smokeFinish({
      backend: stage.backend, bpm: grid.bpm, kicks: analysis.kicks.length, snares: analysis.snares.length,
      drops: Array.from(analysis.drops), analysisMs: Math.round(app.analysisMs()), duration: engine.duration,
      overlays: { stageTitle, stageClear, outputClear, outputTitle },
      dj, keys: { main: mainKeys, output: outputKeys, jump },
      fps: { windowed, stage: stageFps, flightWindowed, flightStage, output: fps(output, output.canvas) },
      visuals: {
        shots: sceneShots, fpsScene: FLIGHT,
        audio: { sampleRate: ctx.sampleRate, outputLatencyMs: toMs(ctx.outputLatency || 0), baseLatencyMs: toMs(ctx.baseLatency || 0) },
        link: { sendMs: cost.ms / cost.messages, messagesPerSecond: output.messagesPerSecond },
        list: { total: list.entries.length, scenes: NATIVE_SCENES.length },
        finale, broken: failure, next, panel, caps, auto,
      },
      captureRetries, shots,
    });
  } catch (error) {
    await bridge.smokeFinish({ error: step + ': ' + (error instanceof Error ? error.message : String(error)), captureRetries, shots, visuals: { shots: sceneShots } });
  } finally {
    stage.show = originalShow;
    stage.onFrame = originalFrame;
    app.setLinkCost(null);
  }
}
