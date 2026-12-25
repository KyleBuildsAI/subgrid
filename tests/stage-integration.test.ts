import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mixer } from '../src/app/mixer';
import { nativeVisual, presetVisual, selection } from '../src/app/stage-logic';
import { StageView } from '../src/app/stage-view';
import { CUT } from '../src/app/visual';
import { MilkEngine } from '../src/milk/milk-engine';
import type { MilkTextureFile } from '../src/milk/milk-types';
import { createFrame } from '../src/viz/frame';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { Visualizer } from '../src/viz/visualizer';

// Keep all scheduling, cancellation, canvas switching and sampling in the real StageView.
vi.mock('../src/app/mixer', () => ({ Mixer: { create: vi.fn() } }));
vi.mock('../src/milk/milk-engine', () => ({ MilkEngine: { create: vi.fn() } }));
vi.mock('../src/viz/visualizer', () => ({ Visualizer: { create: vi.fn() } }));

function preset(name: string, textures: MilkTextureFile[] = []) {
  return presetVisual({
    id: `builtin:${name}`, name, textures,
    body: {
      preset: { name }, textures: textures.map((texture) => texture.name),
      flags: { hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false },
    },
  });
}

function canvas(): HTMLCanvasElement {
  return { style: {}, width: 960, height: 540, after: vi.fn(), remove: vi.fn() } as unknown as HTMLCanvasElement;
}

function deck(element: HTMLCanvasElement) {
  return {
    canvas: element, contextLost: false,
    onContextLost: null as (() => void) | null,
    onContextRestored: null as ((error: Error | null) => void) | null,
    onPresetError: null as ((error: Error) => void) | null,
    frame: vi.fn(() => true), loadPreset: vi.fn(async () => undefined),
    startFrom: vi.fn(), resume: vi.fn(), requestPresent: vi.fn(), setTextures: vi.fn(),
    glance: vi.fn(async () => new Uint8Array([255, 255, 255, 255])),
    gpuDone: vi.fn(async () => undefined), dispose: vi.fn(),
  };
}

/** Drain loader tasks without advancing the stage clock or waiting for real timers. */
async function settled(): Promise<void> {
  await vi.runAllTimersAsync();
}

async function setup(drawFirst = true) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', { createElement: canvas });
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn();
    disconnect = vi.fn();
  });
  const decks: ReturnType<typeof deck>[] = [];
  const viz = {
    canvas: canvas(), sceneNames: NATIVE_SCENES.map(({ name }) => name), onLost: null as (() => void) | null,
    setPalette: vi.fn(),
    compileScene: vi.fn(async (_index: number) => undefined), renderFrame: vi.fn(),
    gpuDone: vi.fn(async () => undefined), setFrameLoop: vi.fn(), dispose: vi.fn(),
  };
  const mixer = {
    canvas: canvas(), ready: true, copy: vi.fn(), hold: vi.fn(), draw: vi.fn(), setPalette: vi.fn(),
    gpuDone: vi.fn(async () => undefined), dispose: vi.fn(),
  };
  vi.mocked(Mixer.create).mockImplementation(async (element) => {
    mixer.canvas = element;
    return mixer as unknown as Mixer;
  });
  vi.mocked(Visualizer.create).mockResolvedValue(viz as unknown as Visualizer);
  vi.mocked(MilkEngine.create).mockImplementation(async (element) => {
    const engine = deck(element);
    decks.push(engine);
    return engine as unknown as MilkEngine;
  });
  const host = { getBoundingClientRect: () => ({ width: 960, height: 540 }) } as unknown as HTMLElement;
  const stage = await StageView.create(host, { maxPixelRatio: 1, sampleRate: () => 48000 });
  const frame = createFrame();
  const source = { features: vi.fn(() => frame), pcm: vi.fn(() => null) };
  const step = (ms: number) => stage.step(ms, source);
  if (drawFirst) {
    step(-1);
    await settled();
    vi.clearAllMocks();
  }
  const frames = (startMs: number, count: number) => {
    for (let i = 0; i < count; i++) step(startMs + i * 1000 / 240);
  };
  const showFirst = async () => {
    const shown = stage.show(preset('first'), CUT);
    await settled();
    frames(0, 62);
    expect(await shown).toBe(true);
    return decks[0];
  };
  return { stage, decks, viz, mixer, source, step, frames, showFirst };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('StageView with simulated renderers', () => {
  it('draws before creating the mixer and cuts until its programs are ready', async () => {
    const { stage, viz, mixer, step } = await setup(false);
    let finish!: () => void;
    vi.mocked(Mixer.create).mockImplementationOnce((element) => {
      mixer.canvas = element;
      return new Promise((resolve) => { finish = () => resolve(mixer as unknown as Mixer); });
    });
    expect(step(0)).toBe(viz.canvas);
    expect(Mixer.create).not.toHaveBeenCalled();
    await settled();
    expect(Mixer.create).toHaveBeenCalledOnce();
    await stage.show(nativeVisual(1), selection());
    expect(step(5)).toBe(viz.canvas);
    expect(stage.transitioning).toBe(false);
    finish();
    await settled();
    await stage.show(nativeVisual(2), selection());
    expect(step(10)).toBe(mixer.canvas);
  });

  it('posts each startup step after two more presented frames and never ticks the decks', async () => {
    const { stage, decks, viz, step, source } = await setup(false);
    const ready = stage.prepareAll();
    expect(stage.prepareAll()).toBe(ready);
    await settled();
    expect(decks).toHaveLength(0);
    const steps = () => decks.length + viz.compileScene.mock.calls.length;
    for (let i = 0; i < 2 + stage.sceneCount; i++) {
      step(2 * i);
      expect(steps()).toBe(i);
      await settled();
      expect(steps()).toBe(i + 1);
      step(2 * i + 1);
      await settled();
      expect(steps()).toBe(i + 1);
    }
    await ready;
    expect(decks).toHaveLength(2);
    expect(viz.compileScene.mock.calls.flat()).toEqual(NATIVE_SCENES.map((_, i) => i));
    for (const deck of decks) expect(deck.frame).not.toHaveBeenCalled();
    expect(source.pcm).not.toHaveBeenCalled();
  });

  it('shares in-flight startup work and yields to a show through its last mixed frame', async () => {
    const { stage, decks, step, frames } = await setup(false);
    let finish!: () => void;
    vi.mocked(MilkEngine.create).mockImplementationOnce((element) => {
      const engine = deck(element);
      decks.push(engine);
      return new Promise((resolve) => { finish = () => resolve(engine as unknown as MilkEngine); });
    });
    const ready = stage.prepareAll();
    step(0);
    await settled();
    const show = stage.show(preset('first'), selection());
    expect(MilkEngine.create).toHaveBeenCalledOnce();
    finish();
    await settled();
    frames(10, 61);
    expect(await show).toBe(true);
    step(270);
    await settled();
    expect(decks).toHaveLength(1);
    step(870);
    await settled();
    expect(decks).toHaveLength(2);
    stage.dispose();
    await ready;
  });

  it('leaves failed startup steps available to retry without rejecting prepareAll', async () => {
    const { stage, decks, viz, step } = await setup(false);
    vi.mocked(MilkEngine.create).mockRejectedValueOnce(new Error('context'));
    viz.compileScene.mockRejectedValueOnce(new Error('pipeline'));
    const ready = stage.prepareAll();
    for (let i = 0; i < 2 * (stage.sceneCount + 2); i++) {
      step(i);
      await settled();
    }
    await ready;
    expect(decks).toHaveLength(1);
    await stage.cue(nativeVisual(0));
    expect(viz.compileScene.mock.calls.filter(([index]) => index === 0)).toHaveLength(2);
    const retry = stage.cue(preset('first'));
    await settled();
    expect(decks).toHaveLength(2);
    stage.dispose();
    expect(await retry).toBe(false);
  });
  it('uses one native draw at rest and switches visibility on the exact endpoint frames', async () => {
    const { stage, viz, mixer, decks, step, source } = await setup();
    expect(step(10)).toBe(viz.canvas);
    expect(viz.renderFrame.mock.calls[0][2]).toBe(0);
    expect(mixer.draw).not.toHaveBeenCalled();
    const next = nativeVisual(1);
    expect(await stage.cue(next)).toBeNull();
    expect(await stage.show(next, selection())).toBe(true);
    expect(viz.compileScene).toHaveBeenCalledTimes(1);
    const samples: string[] = [];
    stage.step(20, source, (slot, _, p) => samples.push(`${slot}=${p}`));
    expect(samples).toEqual(['a=0', 'b=0', 'mix=0']);
    expect(viz.renderFrame.mock.calls.slice(1).map((call) => call[2])).toEqual([0, 1]);
    expect(viz.canvas.style.visibility).toBe('hidden');
    expect(step(619)).toBe(mixer.canvas);
    await stage.gpuDone();
    expect(viz.gpuDone).toHaveBeenCalledTimes(1);
    expect(mixer.gpuDone).toHaveBeenCalledTimes(1);
    expect(step(620)).toBe(viz.canvas);
    expect(mixer.draw.mock.lastCall?.[1]).toBe(1);
    expect(mixer.canvas.style.visibility).toBe('hidden');
    expect(viz.canvas.style.visibility).toBe('visible');
    expect(decks).toHaveLength(0);
    expect(source.pcm).not.toHaveBeenCalled();
  });

  it('resolves overtaken requests before their driver returns and ignores stale completions', async () => {
    const { stage, viz, step } = await setup();
    let finish!: () => void;
    const pending = new Promise<undefined>((resolve) => { finish = () => resolve(undefined); });
    viz.compileScene.mockReturnValueOnce(pending).mockReturnValueOnce(pending);
    const cue = stage.cue(nativeVisual(1));
    const show = stage.show(nativeVisual(2), CUT);
    const last = stage.show(nativeVisual(3), CUT);
    expect(await cue).toBe(false);
    expect(await show).toBe(false);
    expect(await last).toBe(true);
    finish();
    await settled();
    step(0);
    expect(stage.cued).toBeNull();
    expect(stage.showing?.id).toBe(nativeVisual(3).id);
  });

  it('warms off screen at 60 Hz, samples the warm picture, then spends nothing until show', async () => {
    const { stage, decks, viz, mixer, step, frames, source } = await setup();
    const target = preset('first');
    const cue = stage.cue(target);
    await settled();
    expect(stage.wantsPcm).toBe(true);
    const engine = decks[0];
    engine.glance.mockResolvedValueOnce(new Uint8Array([0, 0, 0, 255]));
    frames(0, 601);
    expect(await cue).toEqual({ lit: 1, white: 0, motion: 1 });
    expect(engine.startFrom).toHaveBeenCalledExactlyOnceWith(viz.canvas);
    expect(engine.frame).toHaveBeenCalledTimes(151);
    expect(engine.glance).toHaveBeenCalledTimes(7);
    expect(stage.cued).toBe(target.id);
    expect(stage.wantsPcm).toBe(false);
    source.pcm.mockClear();
    step(9000);
    expect(source.pcm).not.toHaveBeenCalled();
    expect(engine.frame).toHaveBeenCalledTimes(151);
    expect(await stage.show(target, selection())).toBe(true);
    expect(stage.cued).toBeNull();
    expect(engine.resume).toHaveBeenCalledTimes(1);
    expect(step(9010)).toBe(mixer.canvas);
    mixer.copy.mockClear();
    engine.frame.mockReturnValueOnce(false);
    step(9014);
    expect(mixer.copy).toHaveBeenCalledExactlyOnceWith(0, viz.canvas);
    await stage.gpuDone();
    expect(engine.gpuDone).toHaveBeenCalledTimes(1);
    expect(mixer.gpuDone).toHaveBeenCalledTimes(1);
    expect(step(9610)).toBe(engine.canvas);
    expect(engine.requestPresent).toHaveBeenCalled();
    vi.clearAllMocks();
    frames(10000, 60);
    expect(engine.frame).toHaveBeenCalledTimes(60);
    expect(viz.renderFrame).not.toHaveBeenCalled();
    expect(mixer.draw).not.toHaveBeenCalled();
    expect(mixer.copy).not.toHaveBeenCalled();
    expect(source.pcm).toHaveBeenCalledTimes(60);
  });

  it('promotes a partly warm preset at a quarter second and queues warming until the mix ends', async () => {
    const { stage, decks, frames, step, mixer } = await setup();
    const first = preset('first');
    const cue = stage.cue(first);
    await settled();
    frames(0, 24);
    const show = stage.show(first, selection());
    expect(await cue).toBe(false);
    const next = stage.cue(preset('second'));
    frames(100, 36);
    expect(stage.transitioning).toBe(false);
    step(250);
    expect(await show).toBe(true);
    expect(stage.transitioning).toBe(true);
    expect(step(260)).toBe(mixer.canvas);
    step(850);
    expect(decks).toHaveLength(1);
    step(860);
    await settled();
    expect(decks).toHaveLength(2);
    frames(900, 601);
    await next;
    expect(decks[1].startFrom).toHaveBeenCalledWith(decks[0].canvas);
    expect(await stage.show(preset('second'), CUT)).toBe(true);
    step(3450);
    const third = stage.show(preset('third'), CUT);
    await settled();
    frames(3500, 62);
    expect(await third).toBe(true);
    expect(decks).toHaveLength(2);
    expect(decks[0].startFrom).toHaveBeenLastCalledWith(decks[1].canvas);
    expect(step(3800)).toBe(decks[0].canvas);
  });

  it('keeps both scenes moving until the requested scene has compiled', async () => {
    const { stage, viz, step, mixer } = await setup();
    await stage.show(nativeVisual(1), selection(2));
    step(0);
    let finish!: () => void;
    viz.compileScene.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(undefined); }));
    const next = stage.show(nativeVisual(2), selection());
    viz.renderFrame.mockClear();
    step(600);
    step(620);
    expect(mixer.hold).not.toHaveBeenCalled();
    expect(viz.renderFrame.mock.calls.map((call) => call[2])).toEqual([0, 1, 0, 1]);
    finish();
    expect(await next).toBe(true);
    expect(mixer.hold).toHaveBeenCalledOnce();
    expect(mixer.draw).toHaveBeenCalledBefore(mixer.hold);
    step(640);
    expect(mixer.draw.mock.lastCall?.[1]).toBe(0);
  });

  it('borrows A immediately, keeps B alive, and holds only at the third preset handoff', async () => {
    const { stage, decks, step, showFirst, frames, mixer } = await setup();
    const a = await showFirst();
    const second = stage.show(preset('second'), selection(2));
    await settled();
    frames(300, 61);
    await second;
    const b = decks[1];
    step(560);
    step(1160);
    vi.clearAllMocks();
    let finish!: () => void;
    a.loadPreset.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(undefined); }));
    const third = stage.show(preset('third'), selection());
    step(1165);
    await settled();
    step(1170);
    expect(a.frame).not.toHaveBeenCalled();
    expect(b.frame).toHaveBeenCalledTimes(2);
    expect(mixer.copy.mock.calls.map((call) => call[0])).toEqual([1, 1]);
    expect(mixer.hold).not.toHaveBeenCalled();
    finish();
    await settled();
    frames(1200, 60);
    expect(a.startFrom).toHaveBeenCalledExactlyOnceWith(mixer.canvas);
    expect(b.frame).toHaveBeenCalledTimes(62);
    expect(mixer.hold).not.toHaveBeenCalled();
    expect(stage.showing?.id).toBe('builtin:second');
    step(1450);
    expect(await third).toBe(true);
    expect(mixer.hold).toHaveBeenCalledOnce();
    expect(mixer.draw.mock.lastCall?.[1]).toBeCloseTo(0.445);
    step(1455);
    expect(mixer.draw.mock.lastCall?.[1]).toBe(0);
    expect(step(2055)).toBe(a.canvas);
    expect(stage.showing?.id).toBe('builtin:third');
  });

  it('copies A before reusing it and lets B run alone if its transition finishes first', async () => {
    const { stage, decks, step, showFirst, frames, mixer } = await setup();
    const a = await showFirst();
    const second = stage.show(preset('second'), selection(0.1));
    await settled();
    frames(300, 61);
    await second;
    const b = decks[1];
    const third = stage.show(preset('third'), selection());
    await settled();
    expect(a.loadPreset).toHaveBeenCalledTimes(1);
    step(560);
    expect(mixer.copy).toHaveBeenCalledWith(0, a.canvas);
    await settled();
    expect(a.loadPreset).toHaveBeenCalledTimes(2);
    frames(570, 24);
    expect(step(670)).toBe(b.canvas);
    expect(stage.transitioning).toBe(false);
    frames(675, 40);
    expect(await third).toBe(true);
    expect(mixer.hold).not.toHaveBeenCalled();
    step(845);
    expect(mixer.copy).toHaveBeenCalledWith(0, b.canvas);
  });

  it('uses the free deck when B is native and keeps the outgoing preset drawing', async () => {
    const { stage, decks, step, showFirst, mixer } = await setup();
    const a = await showFirst();
    await stage.show(nativeVisual(2), selection());
    step(300);
    const pending = stage.show(preset('third'), selection());
    await settled();
    a.frame.mockClear();
    step(350);
    expect(a.frame).toHaveBeenCalledOnce();
    expect(decks[1].startFrom).toHaveBeenCalledWith(mixer.canvas);
    stage.dispose();
    expect(await pending).toBe(false);
  });

  it('starts each rapid show on the last displayed mix and never recopies an older A', async () => {
    const { stage, mixer, viz, step } = await setup();
    for (let i = 0; i < 10; i++) {
      const ms = i * 80;
      expect(await stage.show(nativeVisual(1 + i % 2), selection())).toBe(true);
      mixer.copy.mockClear();
      expect(step(ms)).toBe(mixer.canvas);
      expect(mixer.draw.mock.lastCall?.[1]).toBe(0);
      expect(mixer.copy.mock.calls.map((call) => call[0])).toEqual(i === 0 ? [0, 1] : [1]);
      step(ms + 76);
    }
    expect(mixer.hold).toHaveBeenCalledTimes(9);
    expect(step(1320)).toBe(viz.canvas);
    expect(stage.showing?.id).toBe(nativeVisual(2).id);
    expect(stage.transitioning).toBe(false);
  });

  it('falls back to native during a lost deck, cuts while the mixer is lost and resumes on restore', async () => {
    const { stage, viz, mixer, showFirst, step } = await setup();
    const engine = await showFirst();
    engine.contextLost = true;
    engine.onContextLost?.();
    expect(step(300)).toBe(viz.canvas);
    engine.contextLost = false;
    engine.onContextRestored?.(null);
    expect(step(400)).toBe(engine.canvas);
    mixer.ready = false;
    await stage.show(nativeVisual(1), selection());
    expect(step(500)).toBe(viz.canvas);
    expect(stage.transitioning).toBe(false);
    mixer.ready = true;
    await stage.show(nativeVisual(2), selection());
    expect(step(600)).toBe(mixer.canvas);
    mixer.ready = false;
    expect(step(610)).toBe(viz.canvas);
    expect(stage.transitioning).toBe(false);
  });

  it('keeps warming from a timer while the window presents one frame a second', async () => {
    const { stage, decks, step } = await setup();
    const pcm = vi.fn(() => null);
    const cue = stage.cue(preset('hidden'));
    await settled();
    stage.warmHidden(900, pcm);
    expect(decks[0].frame).not.toHaveBeenCalled();
    step(1000);
    expect(decks[0].startFrom).toHaveBeenCalledOnce();
    for (let ms = 1033; ms < 9000 && !stage.cued; ms += 33) {
      stage.warmHidden(ms, pcm);
      await Promise.resolve();
      await Promise.resolve();
    }
    await settled();
    expect(await cue).not.toBe(false);
    expect(stage.cued).toBe('builtin:hidden');
    expect(decks[0].startFrom).toHaveBeenCalledOnce();
  });

  it('replaces the native renderer after its graphics device is lost, trying again when that fails', async () => {
    const { stage, viz, source, step } = await setup();
    stage.start(source);
    const fresh = { ...viz, canvas: canvas(), renderFrame: vi.fn(), setFrameLoop: vi.fn(), dispose: vi.fn() };
    vi.mocked(Visualizer.create).mockRejectedValueOnce(new Error('No device')).mockResolvedValueOnce(fresh as unknown as Visualizer);
    viz.onLost?.();
    await settled();
    expect(viz.dispose).toHaveBeenCalledOnce();
    expect(fresh.setFrameLoop).toHaveBeenCalledOnce();
    expect(step(100)).toBe(fresh.canvas);
    expect(fresh.renderFrame).toHaveBeenCalledOnce();
    expect(fresh.onLost).toBeTypeOf('function');
  });

  it('distinguishes failure of a hidden deck from failure of a preset in the picture', async () => {
    const { stage, decks, showFirst, step } = await setup();
    const first = await showFirst();
    const failure = vi.fn();
    stage.onPresetFailure = failure;
    const cue = stage.cue(preset('broken'));
    await settled();
    decks[1].onPresetError?.(new Error('Internal shader diagnostic'));
    await expect(cue).rejects.toThrow('This preset could not start.');
    expect(failure).not.toHaveBeenCalled();
    expect(step(300)).toBe(first.canvas);
    first.onPresetError?.(new Error('Internal shader diagnostic'));
    expect(failure).toHaveBeenCalledExactlyOnceWith({ id: 'builtin:first', message: 'This preset stopped drawing.' });
  });

  it('closes the replaced preset bitmap and cancels an unfinished cue on disposal', async () => {
    const { stage, decks } = await setup();
    const bitmap = { close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const cue = stage.cue(preset('image', [{ name: 'map', bytes: new ArrayBuffer(1), mime: 'image/png' }]));
    await settled();
    expect(bitmap.close).not.toHaveBeenCalled();
    const next = stage.cue(preset('replacement'));
    expect(await cue).toBe(false);
    await settled();
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    stage.dispose();
    expect(await next).toBe(false);
    expect(decks[0].dispose).toHaveBeenCalledTimes(1);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });
});
