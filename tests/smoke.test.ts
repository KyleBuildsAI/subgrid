import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Director } from '../src/app/director';
import { Show } from '../src/app/show';
import { runSmoke, SmokeTrace } from '../src/app/smoke';
import { DEFAULT_SHOW_SETTINGS, type StageVisual, type Transition } from '../src/app/visual';
import { runShowKey, type ShowKey } from '../src/app/visual-keys';
import { VisualList } from '../src/app/visual-list';
import { loadVisual } from '../src/app/visual-loader';
import { createFrame } from '../src/viz/frame';
import { SCENE_KEYS } from '../src/app/scene-order';
import { NATIVE_SCENES } from '../src/viz/scene-info';

interface Image {
  width: number;
  height: number;
  channels: number;
  pixels: Buffer;
}

const script = new URL('../scripts/smoke.mjs', import.meta.url).href;
const { checkDesktop, checkLibrary, decodePng, litShare, consoleProblems } = (await import(/* @vite-ignore */ script)) as {
  consoleProblems(log: unknown[], baseline?: boolean): unknown[];
  checkDesktop(report: unknown, verified?: boolean): string[];
  checkLibrary(report: unknown): string[];
  decodePng(data: Buffer): Image;
  litShare(image: Image, region: { x: number; y: number; width: number; height: number }): number;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('desktop check without a GPU', () => {
  it('requires an independent matching driver trace and keeps app warnings fatal', () => {
    const control = {
      window: 'control', level: 'warning', line: 0,
      message: '[.WebGL-0xabc]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels',
    };
    const main = { ...control, window: 'main', message: control.message.replace('0xabc', '0xdef') };
    const output = { ...main, window: 'output' };
    expect(consoleProblems([main])).toEqual([main]);
    expect(consoleProblems([main], true)).toEqual([main]);
    expect(consoleProblems([control, main, output], true)).toEqual([]);
    expect(consoleProblems([control, main, main], true)).toEqual([main]);
    for (const entry of [
      { ...main, line: 23 }, { ...main, level: 'error' }, { ...main, window: 'shell' },
      { ...main, message: main.message + ' extra' }, { ...main, message: 'GL Error' },
    ]) expect(consoleProblems([control, entry], true)).toEqual([entry]);
    expect(consoleProblems([control, main])).toEqual([control, main]);
  });

  it('requires the sandbox, playback analysis and matching scenes in both package windows', () => {
    const report = {
      desktop: true, sandboxed: true, bpm: 174, duration: 10, drops: [3], scenes: 100,
      visuals: { shots: [{ scene: 'a', window: 'main' }, { scene: 'a', window: 'output' }] },
    };
    expect(checkDesktop(report)).toEqual([]);
    expect(checkDesktop({ ...report, sandboxed: false })).toContain('renderer sandbox unavailable');
    expect(checkDesktop({ ...report, drops: [] })).toContain('missing audio or beat grid');
    expect(checkDesktop({ ...report, scenes: 99 })).toContain('unexpected scene count');
    report.visuals.shots[1].scene = 'b';
    expect(checkDesktop(report)).toContain('operator and output must display the same scene');
  });

  it('refuses a packaged update with missing, shuffled or extra selectable IDs', () => {
    const slots = [...Array.from({ length: 16 }, (_, i) => i + 1), 73, 74, 78, 87, 88, 89, 90, 91, 92, 93, 95];
    const selectable = slots.map(n => 'scene:' + NATIVE_SCENES[n - 1].slug);
    const report = {
      desktop: true, sandboxed: true, bpm: 174, duration: 10, drops: [3], scenes: 100, selectable,
      visuals: { shots: [{ scene: 'scene:magnetic', window: 'main' }, { scene: 'scene:magnetic', window: 'output' }] },
    };
    expect(checkDesktop(report, true)).toEqual([]);
    for (const bad of [undefined, selectable.slice(1), [...selectable].reverse(), [...selectable, 'scene:prism']]) {
      expect(checkDesktop({ ...report, selectable: bad }, true)).toContain('incorrect selectable scenes in package');
    }
  });

  it('counts lit pixels only inside the photographed stage', () => {
    const chunk = (name: string, bytes: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(bytes.byteLength);
      header.write(name, 4);
      return Buffer.concat([header, bytes, Buffer.alloc(4)]);
    };
    const raw = Buffer.from([0, 255, 0, 0, 255, 24, 24, 24, 255]);
    const image = decodePng(Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
      chunk('IDAT', deflateSync(raw)),
    ]));
    expect(litShare(image, { x: 0, y: 0, width: 1, height: 1 })).toBe(0.5);
    expect(litShare(image, { x: 0.5, y: 0, width: 0.5, height: 1 })).toBe(0);
  });

  it('measures the first frame over the line, rejecting a late or missing slam', () => {
    const trace = new SmokeTrace();
    const slam: Transition = { style: 'slam', direction: 1, seed: 0, seconds: 1, landing: 0.3 };
    trace.requested('scene:grid', slam);
    trace.frame('scene:orbit', true, 0, 1);
    trace.frame('scene:grid', true, 100, 1.1);
    trace.frame('scene:grid', true, 395, 1.395);
    expect(() => trace.result('scene:grid', 1.4, null)).toThrow(/No transition/);
    trace.frame('scene:grid', true, 460, 1.46);
    trace.frame('scene:grid', true, 480, 1.48);
    expect(() => trace.result('scene:grid', 1.4, null)).toThrow(/60.0 ms/);
  });

  it('drives every step on a simulated frame clock, with the real director and show', async () => {
    vi.useFakeTimers({ now: 0 });
    const frame = createFrame();
    const list = new VisualList();
    const grid = { bpm: 174, offset: 0, downbeat: 0 };
    const dropAt = 16 * 240 / grid.bpm;
    const analysis = { ...grid, beatOffset: 0, drops: new Float32Array([dropAt]), duration: 72, kicks: [], snares: [], intensity: new Float32Array() };
    const director = new Director(() => 0.1);
    director.setTrack(analysis);
    const stats = { fps: 60, frames: 60, p95Ms: 17, seconds: 1 };
    const visualSettings = { fpsCap: 0 };
    let end = 0;
    const stage = {
      showing: null as StageVisual | null,
      get transitioning() { return Date.now() < end; },
      onFrame: (_frame: typeof frame, _now: number) => undefined,
      cue: async () => null,
      async show(visual: StageVisual, transition: Transition) {
        this.showing = visual;
        end = Date.now() + transition.seconds * 1000;
        return true;
      },
      visualSettings,
      presentedFps: () => 60,
      beginCapture: vi.fn(),
      endCapture: () => stats,
      canvasSize: () => ({ width: 100, height: 100 }),
      measureLit: async () => 0.5,
    };
    const nextName = { textContent: '' };
    const show = new Show({
      list, director, stage, random: () => 0.1, settings: { ...DEFAULT_SHOW_SETTINGS, auto: false },
      load: (id) => loadVisual(id, list),
      onUpcoming: (upcoming) => { nextName.textContent = upcoming?.name ?? ''; },
    });
    show.start(list.entries[0].id);
    const engine = {
      position: 0, duration: 72, playing: true, ctx: {},
      get audiblePosition() { return this.position; },
      pause() { this.playing = false; },
      play() { this.playing = true; },
      seek(position: number) { this.position = position; },
    };
    const tick = setInterval(() => {
      const before = engine.position;
      if (engine.playing) engine.position += 0.016;
      if (before < dropAt && engine.position >= dropAt) frame.dropCount++;
      frame.time = engine.position;
      frame.playing = engine.playing;
      show.frame(frame.time, Date.now() / 1000, frame.playing);
      stage.onFrame(frame, Date.now());
    }, 16);

    const send = (key: ShowKey, shift = false) => runShowKey(key, shift, show, (delta) => engine.seek(engine.position + delta), vi.fn());
    vi.stubGlobal('document', { querySelectorAll: () => [], activeElement: { dispatchEvent({ key, shiftKey }: KeyboardEvent) {
      if (key === undefined) return;
      if (/^\d$/.test(key) && Number(key) <= SCENE_KEYS) show.pick(list.entries[Number(key) - 1].id);
      else if (key === '.' || key === ',') show.step(key === '.' ? 1 : -1);
      else if (key !== 'Home') send(key as ShowKey, shiftKey);
    } } });
    vi.stubGlobal('KeyboardEvent', class { constructor(_type: string, args: KeyboardEventInit) { Object.assign(this, args); } });
    vi.stubGlobal('innerWidth', 100);
    vi.stubGlobal('innerHeight', 100);
    vi.stubGlobal('getComputedStyle', () => ({ opacity: 1 }));
    const finish = vi.fn();
    const outputKey = vi.fn(send);
    const capture = vi.fn(async (name: string) => name);
    vi.stubGlobal('window', { subgrid: { smokeFinish: finish, smokeStep: vi.fn(), smokeOutputKey: outputKey, smokeCapture: capture } });
    let selected = 'All';
    const counts = new Map([['All', list.entries.length], ['Fast', 56], ['Calm', 21]]);
    const search = Object.assign(document.activeElement!, { value: '' });
    const panel = { isOpen: false, el: {
      querySelectorAll(selector: string) {
        return selector.includes('data-speed')
          ? [{ dataset: { speed: selected === 'All' ? 'FLOW' : selected.toUpperCase() } }]
          : [{ textContent: 'ORIGINALS' }];
      },
      querySelector(selector: string) {
        if (selector === '.pp-input') return search;
        if (selector === '.pp-count') return { textContent: search.value ? '1 match' : counts.get(selected) + ' visuals' };
        if (selector.includes('is-highlight')) return { textContent: list.entries.at(-1)?.name };
        const name = selector.match(/title="(\w+)"/)?.[1];
        if (name && counts.has(name)) return { click() { selected = name; }, getAttribute: () => String(selected === name) };
        return { textContent: String(list.entries.length) };
      },
    } };
    let stageInfo = true;
    let outputInfo = false;
    const refs = {
      hud: {
        el: { checkVisibility: () => stageInfo },
        get visibleTitle() { return stageInfo ? 'Song' : null; },
      },
      settings: { panel: { querySelector: (selector: string) => ({
        click() {
          if (selector.includes('INFO ON STAGE')) stageInfo = !stageInfo;
          if (selector.includes('INFO IN OUTPUT')) outputInfo = !outputInfo;
        },
      }) } },
      nextName, readoutFps: { textContent: '60' },
      stage: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
      presetWell: { click() { panel.isOpen = !panel.isOpen; } },
      presetNext: { focus: vi.fn() },
      visualsPanel: { querySelectorAll: () => ['Fast', 'Calm', 'All', 'Wild', 'Display', '60', '120'].map((textContent) => ({
        textContent,
        click() {
          if (textContent === 'Fast' || textContent === 'All' || textContent === 'Calm') show.setSettings({ mix: textContent.toLowerCase() as 'fast' | 'all' | 'calm' });
          else if (textContent === 'Wild') show.setSettings({ pace: 'wild' });
          else visualSettings.fpsCap = Number(textContent) || 0;
        },
      })) },
    };
    const result = runSmoke({
      stage, engine, show, director, refs, list, presetPanel: panel, features: { frame, getGrid: () => grid },
      outputShowing: () => stage.showing?.id, outputSettled: () => !stage.transitioning,
      measureOutput: async () => ({ ...stats, ...visualSettings, lit: 0.5, messagesPerSecond: 60, hudVisible: outputInfo, visibleTitle: outputInfo ? 'Song' : null }),
      setLinkCost(counter: { messages: number } | null) { if (counter) counter.messages++; },
      analysis: () => analysis, analysisMs: () => 0,
      applyPalette: vi.fn(), setStage: vi.fn(), toggleOutput: vi.fn(),
    } as unknown as Parameters<typeof runSmoke>[0]);
    await vi.advanceTimersByTimeAsync(180000);
    clearInterval(tick);
    await result;
    const report = finish.mock.calls[0][0];
    expect(report.error).toBeUndefined();
    expect(checkLibrary(report)).toEqual([]);
    expect(report.visuals.panel.panelGapMs).toBe(16);
    expect(search.value).toBe('100');
    const stalled = { ...report.visuals.panel, panelGapMs: 450 };
    const frozen = { ...report, visuals: { ...report.visuals, panel: stalled } };
    expect(checkLibrary(frozen)).toEqual(['the first visual list opening stalled for 450 ms']);
    expect(report.overlays).toEqual({ stageTitle: 'Song', stageClear: true, outputClear: true, outputTitle: 'Song' });
    expect(outputKey.mock.calls.map(([key]) => key)).toEqual(['ArrowRight', 'ArrowLeft']);
    expect(report.shots).toHaveLength(NATIVE_SCENES.length + 12);
    expect(checkLibrary({ ...report, overlays: { stageClear: false, outputClear: false } })).toHaveLength(2);
    report.keys.output.back = 'wrong';
    report.visuals.auto.drop.landing.errorMs = 60;
    expect(checkLibrary(report)).toEqual(['output Left did not go back in both windows', 'drop landing missed its mark']);
  });
});
