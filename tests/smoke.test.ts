import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Director } from '../src/app/director';
import { Show } from '../src/app/show';
import { runSmoke, SmokeTrace } from '../src/app/smoke';
import { DEFAULT_SHOW_SETTINGS, type StageVisual, type Transition } from '../src/app/visual';
import { runShowKey, type ShowKey } from '../src/app/visual-keys';
import { VisualList } from '../src/app/visual-list';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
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
const { checkLibrary, decodePng, litShare } = (await import(/* @vite-ignore */ script)) as {
  checkLibrary(report: unknown): string[];
  decodePng(data: Buffer): Image;
  litShare(image: Image, region: { x: number; y: number; width: number; height: number }): number;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('desktop check without a GPU', () => {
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
    const entries = ['broken-shader', 'classic-no-shader', 'ps2-shaders', 'ps3-shaders'].map((name) => ({ id: 'lib:' + name, group: '', name }));
    const failures = new Map<string, string>();
    const library = {
      ready: Promise.resolve(),
      entries: [...BUILTIN_PRESETS.map((item) => item.entry), ...entries],
      isFailed: (id: string) => failures.has(id),
      markFailed(id: string, message: string) {
        failures.set(id, message);
        return { id, message };
      },
      clearFailure: (id: string) => { failures.delete(id); },
      get failures() { return [...failures].map(([id, message]) => ({ id, message })); },
    };
    const list = new VisualList(library);
    const grid = { bpm: 174, offset: 0, downbeat: 0 };
    const dropAt = 16 * 240 / grid.bpm;
    const analysis = { ...grid, beatOffset: 0, drops: new Float32Array([dropAt]), duration: 72, kicks: [], snares: [], intensity: new Float32Array() };
    const director = new Director(() => 0.1);
    director.setTrack(analysis);
    const stats = { fps: 60, frames: 60, p95Ms: 17, seconds: 1 };
    let motion = 'smooth';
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
      milkMode: () => ({ motion }),
      milkStats: () => null,
      presentedFps: () => 60,
      beginCapture: vi.fn(),
      endCapture: () => stats,
      canvasSize: () => ({ width: 100, height: 100 }),
      measureLit: async () => 0.5,
    };
    const nextName = { textContent: '' };
    let lastPreset = '';
    const show = new Show({
      list, director, stage, random: () => 0.1, settings: { ...DEFAULT_SHOW_SETTINGS, auto: false },
      load: async (id) => {
        if (id === entries[0].id) throw new Error('Bad fixture');
        const name = list.entry(id)?.name;
        return { id, name, kind: id.startsWith('scene:') ? 'scene' : 'preset' } as StageVisual;
      },
      onUpcoming: (upcoming) => { nextName.textContent = upcoming?.name ?? ''; },
      onChange: (current) => {
        if (!current.id.startsWith('scene:')) lastPreset = current.id;
      },
    });
    show.start(list.entries[0].id);
    const engine = {
      position: 0, playing: true, ctx: {}, pcmTap: {},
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
      if (/^\d$/.test(key)) show.pick(Number(key) <= SCENE_KEYS ? list.entries[Number(key) - 1].id : lastPreset);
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
    const panel = { isOpen: false, el: { querySelectorAll: () => [{ textContent: '3D SCENES' }], querySelector: () => ({ textContent: String(list.entries.length) }) } };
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
      visualsPanel: { querySelectorAll: () => ['3D scenes', 'Wild', 'Smooth', 'Classic'].map((textContent) => ({
        textContent,
        click() {
          if (textContent === '3D scenes') show.setSettings({ mix: 'scenes' });
          else if (textContent === 'Wild') show.setSettings({ pace: 'wild' });
          else motion = textContent.toLowerCase();
        },
      })) },
    };
    const result = runSmoke({
      stage, engine, show, director, refs, list, library, presetPanel: panel, features: { frame, getGrid: () => grid },
      outputShowing: () => stage.showing?.id, outputSettled: () => !stage.transitioning,
      measureOutput: async () => ({ ...stats, motion, pcmPerSecond: 60, hudVisible: outputInfo, visibleTitle: outputInfo ? 'Song' : null }),
      setLinkCost(counter: { messages: number } | null) { if (counter) counter.messages++; },
      analysis: () => analysis, analysisMs: () => 0,
      applyPalette: vi.fn(), setStage: vi.fn(), toggleOutput: vi.fn(),
    } as unknown as Parameters<typeof runSmoke>[0]);
    await vi.advanceTimersByTimeAsync(55000);
    clearInterval(tick);
    await result;
    const report = finish.mock.calls[0][0];
    expect(report.error).toBeUndefined();
    expect(checkLibrary(report)).toEqual([]);
    expect(report.overlays).toEqual({ stageTitle: 'Song', stageClear: true, outputClear: true, outputTitle: 'Song' });
    expect(outputKey.mock.calls.map(([key]) => key)).toEqual(['ArrowRight', 'ArrowLeft']);
    expect(report.shots).toHaveLength(NATIVE_SCENES.length + 12);
    expect(checkLibrary({ ...report, overlays: { stageClear: false, outputClear: false } })).toHaveLength(2);
    report.keys.output.back = 'wrong';
    report.milk.library.auto.drop.landing.errorMs = 60;
    expect(checkLibrary(report)).toEqual(['output Left did not go back in both windows', 'drop landing missed its mark']);
  });
});
