import { SCENE_KEYS } from './scene-order';
import type { TrackAnalysis } from '../audio/analysis-core';
import type { AudioEngine } from '../audio/engine';
import type { FeatureExtractor, GridOverride } from '../audio/features';
import type { MilkMotion } from '../milk/milk-types';
import type { PresetLibrary } from '../milk/preset-library';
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
const CHANGE_MS = 20000; // Enough for a wild phrase or a cold preset and its blend, also on a busy computer.
const POLL_MS = 30; // The frame observer below, not this poll, times each landing.
const CAPTURE_ATTEMPTS = 4; // A busy driver may not have a picture on the first request.
const RETRY_MS = 200; // Let the compositor present again between attempts.
const FPS_MS = 1000; // Match MilkDrop's rolling second.
const PANEL_MS = 700; // Three paired samples, one on each side of opening and closing the panel.
const OUTPUT_SAMPLE_MS = 200; // Only the lit share or motion mode is needed.
const MODE_MS = 350; // Both decks have to pick up a changed motion mode.
const SETTLE_MS = 900; // After a quick warm-up and the blend, let trails fill in before a PNG.
const LANDING_MS = 50; // Maximum error, measured on the first presented frame at or past the landing.
const DROP_LEAD = 1.2; // Seconds before a drop, comfortably outside the slam's pull.
const PHRASE_LEAD = 1.4; // Seconds into the first post-drop phrase, leaving over half the wild pace.
const SEEK_SECONDS = 5; // One Shift+Right while paused.
const SEEK_TOLERANCE = 0.02; // Seconds of media-clock rounding.
const BEATS_PER_BAR = 4; // The grid used by the feature extractor.
const PLAIN = 'builtin:ice-tunnel';
const SHADER = 'builtin:magma-corona';

interface SmokeApp {
  stage: StageView;
  dj?: DjMode;
  show: Show;
  director: Director;
  list: VisualList;
  library: PresetLibrary;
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

interface MilkShot {
  name: string;
  window: Target;
  preset: string;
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

function fps(stats: FrameStats, canvas: string, motion?: string | null) {
  return { fps: Math.round(stats.fps * 10) / 10, p95Ms: Math.round(stats.p95Ms * 100) / 100, frames: stats.frames, seconds: Math.round(stats.seconds * 100) / 100, canvas, motion: motion ?? undefined };
}

/** Track seconds differ between two source tempos. Compare their fractional beats at the master tempo. */
export function beatErrorMs(positionA: number, gridA: GridOverride, positionB: number, gridB: GridOverride, heardBpm: number): number {
  const beats = (positionA - gridA.offset) * gridA.bpm / 60 - (positionB - gridB.offset) * gridB.bpm / 60;
  return Math.abs(beats - Math.round(beats)) * 60000 / heardBpm;
}

/** The desktop check exercises the running show and the real MessagePort with both windows hidden. */
export async function runSmoke(app: SmokeApp): Promise<void> {
  const { stage, show, director, list, library, engine, features, refs, presetPanel } = app;
  const bridge = window.subgrid;
  if (!bridge) throw new Error('The desktop check requires the SUBGRID window.');
  const shots: string[] = [];
  const milkShots: MilkShot[] = [];
  let captureRetries = 0;
  let linked = false;
  let step = '';
  const trace = new SmokeTrace();
  const originalShow = stage.show;
  const originalFrame = stage.onFrame;
  stage.show = (visual, transition) => {
    trace.requested(visual.id, transition);
    return originalShow.call(stage, visual, transition);
  };
  stage.onFrame = (frame, now) => {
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
    enter('two DJ decks playing in sync');
    refs.djButton.click();
    await until(() => dj.active && !refs.djButton.disabled, STARTUP_MS);
    try {
      const player = dj.engine;
      check(player && refs.app.classList.contains('is-dj'), 'The DJ deck did not open.');
      const first = player.decks.a;
      const second = player.decks.b;
      const buttons = refs.queueList.querySelectorAll<HTMLButtonElement>('.track-load[data-deck="b"]');
      check(buttons[1], 'Missing deck B load button on the second test track.');
      buttons[1].click();
      await until(() => first.state.playing && second.state.loaded, STARTUP_MS);
      await until(() => !!dj.grid('a') && !!dj.grid('b') && !!first.state.trackBpm && !!second.state.trackBpm, STARTUP_MS);
      const gridA = dj.grid('a');
      const gridB = dj.grid('b');
      check(gridA && gridB, 'Both DJ tracks need grids.');
      first.setMaster();
      second.setQuantize(true);
      second.setSync(true);
      second.play();
      await until(() => second.state.synced && second.state.playing, 2000);
      const startA = first.state.position;
      const startB = second.state.position;
      let phaseMs = 0;
      let peak = 0;
      // Both positions come from the same audio block and the same extrapolation.
      for (let sample = 0; sample < 10; sample++) {
        await wait(POLL_MS);
        check(first.state.playing && second.state.playing && second.state.synced && first.state.bpm, 'DJ playback or sync stopped.');
        phaseMs = Math.max(phaseMs, beatErrorMs(first.state.position, gridA, second.state.position, gridB, first.state.bpm));
        peak = Math.max(peak, player.mixer.masterLevel());
      }
      const advancedA = first.state.position - startA;
      const advancedB = second.state.position - startB;
      check(advancedA > 0 && advancedB > 0, 'Both DJ playheads must advance.');
      check(phaseMs < 5, 'DJ phase error reached ' + phaseMs.toFixed(2) + ' ms.');
      check(peak > 0, 'Silent DJ master.');
      await capture('17-dj-deck');
      app.setStage(true);
      try {
        checkStageControls();
        check(refs.hud.visibleTitle, 'Missing stage title with DJ decks open.');
      } finally {
        app.setStage(false);
      }
      return { advancedA, advancedB, phaseMs, peak };
    } finally {
      key('d');
      await until(() => !dj.active && !refs.app.classList.contains('is-dj') && engine.playing, STARTUP_MS);
    }
  };
  const mainFrames = async (ms: number) => {
    stage.beginCapture();
    await wait(ms);
    const size = stage.canvasSize();
    return fps(stage.endCapture(), size.width + 'x' + size.height, stage.milkMode()?.motion);
  };
  const outputFrames = async (ms: number) => {
    const stats = await app.measureOutput(ms);
    check(stats, 'The output window did not answer the frame-rate request.');
    return stats;
  };
  const captureMilk = async (name: string, target: Target = 'main', measured?: OutputStats) => {
    enter(name + ' lit pixels');
    const lit = target === 'main' ? await stage.measureLit() : (measured ?? await outputFrames(OUTPUT_SAMPLE_MS)).lit;
    const rect = refs.stage.getBoundingClientRect();
    const crop = target === 'main'
      ? { x: rect.left / innerWidth, y: rect.top / innerHeight, width: rect.width / innerWidth, height: rect.height / innerHeight }
      : { x: 0, y: 0, width: 1, height: 1 };
    await capture(name, target);
    milkShots.push({ name, window: target, preset: stage.showing?.id ?? '', lit, stage: crop });
  };
  const option = (group: string, label: string) => {
    const buttons = refs.visualsPanel.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`);
    const button = [...buttons].find((candidate) => candidate.textContent === label);
    check(button, 'No ' + label + ' option under ' + group);
    button.click();
  };
  const folderPreset = (name: string) => {
    const entry = list.entries.find((item) => item.family === 'library' && item.name === name);
    check(entry, 'Fixture missing: ' + name);
    return entry;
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
    enter('the analysed test track, preset folder and first scene');
    option('Mix', '3D scenes');
    check(show.settings.mix === 'scenes' && !show.settings.auto, 'Expected scene cues with AUTO off.');
    await library.ready;
    const first = 'scene:' + NATIVE_SCENES[0].slug;
    await until(() => !!app.analysis() && engine.playing && both(first), STARTUP_MS);
    const analysis = app.analysis();
    const grid = features.getGrid();
    check(analysis && analysis.drops.length && grid, 'The test track needs both a beat grid and a drop.');
    const dropAt = analysis.drops[0];
    const builtin = list.entries.filter((entry) => entry.family === 'builtin');
    const folder = list.entries.filter((entry) => entry.family === 'library');
    const good = folderPreset('ps2-shaders');
    const broken = folderPreset('broken-shader');

    enter('the operator frame rate on ' + first);
    const windowed = await mainFrames(FPS_MS);
    for (const [index, scene] of NATIVE_SCENES.entries()) {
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

    // A quick machine reaches MilkDrop before the intro ends. Compare the presets over the loud passage.
    enter('music after the test drop for the MilkDrop pictures');
    await seek(dropAt + PHRASE_LEAD);
    await engine.play();
    await change('scene to preset', PLAIN, () => show.pick(PLAIN));
    await wait(SETTLE_MS);
    await captureMilk('10-stage-milkdrop-ice-tunnel');
    await change('preset to preset', SHADER, () => show.pick(SHADER));
    const milkStage = await mainFrames(FPS_MS);
    await captureMilk('11-stage-milkdrop-magma-corona');
    const engineStats = stage.milkStats();
    const engineMode = stage.milkMode();
    app.setStage(false);
    enter('the operator rate on ' + SHADER);
    const milkWindowed = await mainFrames(FPS_MS);
    await captureMilk('9-operator-milkdrop-magma-corona');
    await change('preset to preset', PLAIN, () => show.pick(PLAIN));
    await wait(SETTLE_MS);
    await captureMilk('8-operator-milkdrop-ice-tunnel');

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

    await change('scene to preset with the MilkDrop key', PLAIN, () => key('9'));
    await wait(SETTLE_MS);
    await captureMilk('12-output-milkdrop-ice-tunnel', 'output');
    await change('preset to preset with output', SHADER, () => show.pick(SHADER));
    const cost = { ms: 0, messages: 0 };
    app.setLinkCost(cost);
    const output = await outputFrames(FPS_MS);
    app.setLinkCost(null);
    check(cost.messages && output.pcmPerSecond > 0, 'No PCM reached the output window.');
    await captureMilk('13-output-milkdrop-magma-corona', 'output', output);

    await change('folder preset', good.id, () => show.pick(good.id));
    await wait(SETTLE_MS);
    await captureMilk('14-operator-milkdrop-folder-preset');
    await captureMilk('15-output-milkdrop-folder-preset', 'output');
    const preset = { name: good.name, shown: stage.showing?.id === good.id, outputShows: app.outputShowing() === good.id };

    const panelRates = async (state: string) => {
      enter('both frame rates with list ' + state);
      const [main, remote] = await Promise.all([mainFrames(PANEL_MS), outputFrames(PANEL_MS)]);
      return { main: main.fps, mainP95Ms: main.p95Ms, output: remote.fps, outputP95Ms: remote.p95Ms };
    };
    const closed = await panelRates('closed');
    enter('the list and 3D SCENES group');
    refs.presetWell.click();
    key('Home');
    await until(() => presetPanel.isOpen && [...presetPanel.el.querySelectorAll('.pp-row.is-head:not([hidden]) .pp-name')].some((row) => row.textContent === '3D SCENES'));
    // The rows are virtual. Count the full list using its footer instead of the small pool of DOM nodes.
    const rows = Number(presetPanel.el.querySelector('.pp-totals b')?.textContent);
    const open = await panelRates('open');
    await capture('16-operator-preset-list');
    refs.presetWell.click();
    const panel = { open: true, rows, closed: !presetPanel.isOpen, fps: { closed, open, closedAgain: await panelRates('closed again') } };

    const last = builtin[builtin.length - 1];
    check(folder[0]?.id === broken.id, 'The broken preset must follow the built-ins.');
    await change('last built-in', last.id, () => show.pick(last.id));
    await change('period to skip the broken fixture', folder[1].id, () => key('.'));
    const to = stage.showing?.id;
    await change('comma to go back in list order', last.id, () => key(','));
    const next = { from: last.id, skipped: broken.id, to, back: stage.showing?.id };
    enter('a manual pick of ' + broken.name + ' to fail without disturbing either picture');
    show.pick(broken.id);
    await until(() => list.isFailed(broken.id) && !!show.upcoming);
    const failure = { name: broken.name, failed: list.isFailed(broken.id), message: library.failures.find((item) => item.id === broken.id)?.message, keptRunning: both(last.id) };

    const motion: Partial<Record<MilkMotion, unknown>> = {};
    for (const mode of ['classic', 'smooth'] as const) {
      enter(mode + ' motion in both windows and one full second of frames');
      option('Motion', mode === 'classic' ? 'Classic' : 'Smooth');
      await wait(MODE_MS);
      const loop = await mainFrames(FPS_MS);
      const engineFps = stage.presentedFps();
      const remote = await outputFrames(OUTPUT_SAMPLE_MS);
      motion[mode] = { motion: stage.milkMode()?.motion, engineFps, loopFps: loop.fps, readout: refs.readoutFps.textContent, outputMotion: remote.motion };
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
      fps: { windowed, stage: stageFps, milkWindowed, milkStage, milkOutput: fps(output, output.canvas, output.motion) },
      milk: {
        shots: milkShots,
        fpsPreset: SHADER,
        engine: engineStats && {
          precision: engineMode?.precision, feedback: engineStats.width + 'x' + engineStats.height,
          mesh: engineStats.meshWidth + 'x' + engineStats.meshHeight, ticksPerSecond: engineStats.ticksPerSecond,
          tickMs: engineStats.tickMs, frameMs: engineStats.frameMs,
        },
        audio: {
          sampleRate: ctx.sampleRate, outputLatencyMs: toMs(ctx.outputLatency || 0), baseLatencyMs: toMs(ctx.baseLatency || 0),
          engineLatencyMs: toMs(stage.milkLatencySeconds), tapDelayMs: toMs(engine.pcmTap.delaySeconds),
        },
        link: { sendMs: cost.ms / cost.messages, messagesPerSecond: output.messagesPerSecond, pcmPerSecond: output.pcmPerSecond },
        library: {
          list: { total: list.entries.length, scenes: NATIVE_SCENES.length, builtin: builtin.length, folder: folder.length },
          preset, broken: failure, next, panel, motion, auto,
        },
      },
      captureRetries, shots,
    });
  } catch (error) {
    await bridge.smokeFinish({ error: step + ': ' + (error instanceof Error ? error.message : String(error)), captureRetries, shots, milk: { shots: milkShots } });
  } finally {
    stage.show = originalShow;
    stage.onFrame = originalFrame;
    app.setLinkCost(null);
  }
}
