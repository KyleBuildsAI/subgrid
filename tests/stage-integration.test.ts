import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mixer } from '../src/app/mixer';
import { nativeVisual, selection, type ObservedBox } from '../src/app/stage-logic';
import { StageView } from '../src/app/stage-view';
import { CUT } from '../src/app/visual';
import { createFrame } from '../src/viz/frame';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { Visualizer } from '../src/viz/visualizer';

// Keep all scheduling, cancellation, canvas switching and sampling in the real StageView.
vi.mock('../src/app/mixer', async (original) => ({
  ...await original<typeof import('../src/app/mixer')>(), Mixer: { create: vi.fn() },
}));
vi.mock('../src/viz/visualizer', () => ({ Visualizer: { create: vi.fn() } }));

function canvas(): HTMLCanvasElement {
  return { style: {}, width: 960, height: 540, after: vi.fn(), remove: vi.fn() } as unknown as HTMLCanvasElement;
}

/** Drain loader tasks without advancing the stage clock or waiting for real timers. */
async function settled(): Promise<void> {
  await vi.runAllTimersAsync();
}

async function setup(drawFirst = true) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', { createElement: () => Object.assign(canvas(), { width: 300, height: 150 }) });
  let resize!: (width: number, height: number) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(observe: (entries: ObservedBox[]) => void) {
      resize = (width, height) => observe([{
        devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }],
        contentRect: { width: 960, height: 540 },
      }]);
    }
    observe = vi.fn();
    disconnect = vi.fn();
  });
  const viz = {
    canvas: canvas(), sceneNames: NATIVE_SCENES.map(({ name }) => name), onLost: null as (() => void) | null,
    setPalette: vi.fn(), software: false,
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
  const host = { getBoundingClientRect: () => ({ width: 960, height: 540 }) } as unknown as HTMLElement;
  const stage = await StageView.create(host, { maxPixelRatio: 1 });
  const frame = createFrame();
  const source = { features: vi.fn(() => frame) };
  const step = (ms: number) => stage.step(ms, source);
  if (drawFirst) {
    step(-1);
    await settled();
    vi.clearAllMocks();
  }
  const frames = (startMs: number, count: number) => {
    for (let i = 0; i < count; i++) step(startMs + i * 1000 / 240);
  };
  return { stage, viz, mixer, source, step, frames, resize };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
    expect(vi.mocked(Mixer.create).mock.calls[0][1]).toBe(viz.canvas);
    expect(vi.mocked(Mixer.create).mock.calls[0][0]).toMatchObject({ width: 960, height: 540 });
    await stage.show(nativeVisual(1), selection());
    expect(step(5)).toBe(viz.canvas);
    expect(stage.transitioning).toBe(false);
    finish();
    await settled();
    await stage.show(nativeVisual(2), selection());
    expect(step(10)).toBe(mixer.canvas);
  });

  it('posts each startup step after two more presented frames and compiles all 100 on request', async () => {
    const { stage, viz, step, source } = await setup(false);
    const ready = stage.prepareAll();
    expect(stage.prepareAll()).toBe(ready);
    await settled();
    for (let i = 0; i < stage.sceneCount; i++) {
      step(2 * i);
      expect(viz.compileScene).toHaveBeenCalledTimes(i);
      await settled();
      expect(viz.compileScene).toHaveBeenCalledTimes(i + 1);
      step(2 * i + 1);
      await settled();
      expect(viz.compileScene).toHaveBeenCalledTimes(i + 1);
    }
    await ready;
    expect(viz.compileScene.mock.calls.flat()).toEqual(NATIVE_SCENES.map((_, i) => i));
    expect(source.features).toHaveBeenCalledTimes(200);
  });

  it('avoids background shader work on CPU drivers but keeps explicit scene choices active', async () => {
    const { stage, viz, step } = await setup(false);
    viz.software = true;
    stage.warmNeighbours();
    for (let i = 0; i < 10; i++) {
      step(i);
      await settled();
    }
    expect(viz.compileScene).not.toHaveBeenCalled();
    expect(await stage.show(nativeVisual(8), CUT)).toBe(true);
    expect(viz.compileScene.mock.calls.flat()).toEqual([8]);
    expect(stage.showing?.scene).toBe(8);
  });

  it('keeps parked scenes out of speculative compilation, cues and direct presentation in the preview', async () => {
    vi.stubEnv('VITE_VERIFIED_ONLY', '1');
    const { stage, viz, step } = await setup(false);
    expect(await stage.show(nativeVisual(15), CUT)).toBe(true);
    viz.compileScene.mockClear();
    const ready = stage.warmNeighbours();
    for (let i = 0; i < 14; i++) {
      step(i);
      await settled();
    }
    await ready;
    expect(viz.compileScene.mock.calls.flat()).toEqual([15]);
    expect(await stage.cue(nativeVisual(74))).toBe(false);
    expect(await stage.show(nativeVisual(75), CUT)).toBe(false);
    expect(stage.showing?.scene).toBe(15);
    expect(await stage.cue(nativeVisual(92))).not.toBe(false);
    expect(await stage.show(nativeVisual(92), CUT)).toBe(true);
    expect(viz.compileScene.mock.calls.flat()).toEqual([15, 92]);
  });

  it('limits initial compilation to four nearby scenes, wrapping from scene 100', async () => {
    const { stage, viz, step } = await setup(false);
    await stage.show(nativeVisual(99), CUT);
    viz.compileScene.mockClear();
    const ready = stage.warmNeighbours();
    for (let i = 0; i < 14; i++) {
      step(i);
      await settled();
    }
    await ready;
    expect(viz.compileScene.mock.calls.flat()).toEqual([99, 0, 1, 2]);
  });

  it('yields to a manual show through its last mixed frame', async () => {
    const { stage, viz, step, frames } = await setup(false);
    const ready = stage.prepareAll(4);
    step(0);
    await settled();
    const show = stage.show(nativeVisual(37), selection());
    expect(await show).toBe(true);
    frames(10, 61);
    await settled();
    expect(viz.compileScene.mock.calls.flat()).toEqual([0, 37]);
    step(610);
    await settled();
    expect(viz.compileScene.mock.calls.flat()).toEqual([0, 37, 38]);
    stage.dispose();
    await ready;
  });

  it('does not start a neighbouring on-demand model until a real cue', async () => {
    const { stage, viz, frames } = await setup();
    await stage.show(nativeVisual(76), CUT);
    viz.compileScene.mockClear();
    const warming = stage.warmNeighbours();
    for (let i = 0; i < 6; i++) {
      frames(i * 20, 4);
      await settled();
    }
    await warming;
    expect(viz.compileScene.mock.calls.flat()).not.toContain(77);
    await stage.cue(nativeVisual(77));
    expect(viz.compileScene.mock.calls.flat()).toContain(77);
  });

  it('leaves failed startup steps available to retry without rejecting prepareAll', async () => {
    const { stage, viz, step } = await setup(false);
    viz.compileScene.mockRejectedValueOnce(new Error('pipeline'));
    const ready = stage.prepareAll(2);
    for (let i = 0; i < 4; i++) {
      step(i);
      await settled();
    }
    await ready;
    await stage.cue(nativeVisual(0));
    expect(viz.compileScene.mock.calls.filter(([index]) => index === 0)).toHaveLength(2);
    stage.dispose();
  });

  it('uses one native draw at rest and switches visibility on the exact endpoint frames', async () => {
    const { stage, viz, mixer, step, source } = await setup();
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
    expect(source.features).toHaveBeenCalledTimes(4);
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

  it('prepares a hidden mixer once the deck has settled at its new stage size', async () => {
    const { stage, mixer, viz, resize } = await setup();
    resize(1600, 900);
    await vi.advanceTimersByTimeAsync(80);
    resize(1920, 1080);
    await vi.advanceTimersByTimeAsync(80);
    expect(mixer.canvas).toMatchObject({ width: 960, height: 540 });
    await settled();
    expect(mixer.canvas).toMatchObject({ width: 1920, height: 1080 });
    expect(viz.canvas).toMatchObject({ width: 960, height: 540 });
    expect(mixer.copy).not.toHaveBeenCalled();
    expect(mixer.draw).not.toHaveBeenCalled();
    resize(2048, 1152);
    stage.dispose();
    await settled();
    expect(mixer.canvas).toMatchObject({ width: 1920, height: 1080 });
  });

  it('catches a size change while the transition programs are still linking', async () => {
    const { mixer, step, resize } = await setup(false);
    let finish!: () => void;
    vi.mocked(Mixer.create).mockImplementationOnce((element) => {
      mixer.canvas = element;
      return new Promise((resolve) => { finish = () => resolve(mixer as unknown as Mixer); });
    });
    step(0);
    await settled();
    resize(1920, 1080);
    await settled();
    expect(mixer.canvas).toMatchObject({ width: 960, height: 540 });
    finish();
    await settled();
    expect(mixer.canvas).toMatchObject({ width: 1920, height: 1080 });
  });

  it('sizes the mix before drawing either source but keeps a live blend intact for an interrupt', async () => {
    const { stage, mixer, viz, step, resize } = await setup();
    const surface = () => [mixer.canvas.width, mixer.canvas.height];
    const beforeDraw: number[][] = [];
    viz.renderFrame.mockImplementation(() => { beforeDraw.push(surface()); });

    // The source has a capped pixel ratio. The presentation surface uses the full device box.
    resize(1920, 1080);
    await stage.show(nativeVisual(1), selection(2));
    expect(step(0)).toBe(mixer.canvas);
    expect(beforeDraw).toEqual([[1920, 1080], [1920, 1080]]);
    expect(viz.canvas.width).toBe(960);

    // Resizing a visible backing store clears it. A new press must still hold the old image.
    resize(1600, 900);
    await settled();
    expect(surface()).toEqual([1920, 1080]);
    mixer.hold.mockImplementation(() => { expect(surface()).toEqual([1920, 1080]); });
    await stage.show(nativeVisual(2), selection());
    expect(mixer.hold).toHaveBeenCalledOnce();
    expect(step(20)).toBe(mixer.canvas);
    expect(beforeDraw.at(-1)).toEqual([1600, 900]);
    expect(mixer.copy.mock.calls.map(call => call[0])).toEqual([0, 1, 1]);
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

  it('promotes a pending cue without compiling it twice, keeping the following cue in order', async () => {
    const { stage, viz } = await setup();
    let finish!: () => void;
    viz.compileScene.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(undefined); }));
    const cue = stage.cue(nativeVisual(99));
    const show = stage.show(nativeVisual(99), selection());
    const stale = stage.cue(nativeVisual(16));
    const next = stage.cue(nativeVisual(66));
    expect(await cue).toBe(false);
    expect(await stale).toBe(false);
    expect(viz.compileScene.mock.calls.flat()).toEqual([99]);
    finish();
    expect(await show).toBe(true);
    expect(await next).toBeNull();
    expect(stage.cued).toBe(nativeVisual(66).id);
    expect(viz.compileScene.mock.calls.flat()).toEqual([99, 66]);
  });

  it('keeps the visible scene when another fails to compile and allows a manual retry', async () => {
    const { stage, viz } = await setup();
    viz.compileScene.mockRejectedValueOnce(new Error('shader'));
    await expect(stage.show(nativeVisual(83), selection())).rejects.toThrow('could not start');
    expect(stage.showing).toEqual(nativeVisual(0));
    expect(await stage.show(nativeVisual(83), CUT)).toBe(true);
    expect(stage.showing).toEqual(nativeVisual(83));
  });

  it('distinguishes a failing outgoing scene from the valid destination', async () => {
    const { stage, viz, step } = await setup();
    const failures = vi.fn();
    stage.onSceneFailure = failures;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await stage.show(nativeVisual(99), selection());
      viz.renderFrame.mockImplementationOnce(() => { throw new Error('outgoing shader'); });
      expect(step(0)).toBe(viz.canvas);
      expect(stage.transitioning).toBe(false);
      expect(failures).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: nativeVisual(0).id }));
      expect(viz.renderFrame.mock.lastCall?.[2]).toBe(99);
      step(20);
      expect(viz.renderFrame.mock.lastCall?.[2]).toBe(99);
    } finally { log.mockRestore(); }
  });

  it('keeps a visible fallback during a live scene failure until a valid replacement arrives', async () => {
    const { stage, viz, step } = await setup();
    const failures = vi.fn();
    stage.onSceneFailure = failures;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await stage.show(nativeVisual(21), CUT);
      viz.renderFrame.mockImplementationOnce(() => { throw new Error('shader'); });
      step(0);
      step(16);
      expect(failures).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: nativeVisual(21).id }));
      expect(viz.renderFrame.mock.lastCall?.[2]).toBe(0);
      await stage.show(nativeVisual(63), selection());
      expect(step(32)).toBe(viz.canvas);
      expect(viz.renderFrame.mock.lastCall?.[2]).toBe(63);
      expect(stage.transitioning).toBe(false);
    } finally { log.mockRestore(); }
  });

  it('cuts to the new scene when the compositor fails without blaming either shader', async () => {
    const { stage, viz, mixer, step } = await setup();
    const failures = vi.fn();
    stage.onSceneFailure = failures;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await stage.show(nativeVisual(68), selection());
      mixer.draw.mockImplementationOnce(() => { throw new Error('compositor lost'); });
      expect(step(120)).toBe(viz.canvas);
      expect(stage.transitioning).toBe(false);
      expect(failures).not.toHaveBeenCalled();
      expect(viz.renderFrame.mock.lastCall?.[2]).toBe(68);
      expect(log).toHaveBeenCalledOnce();
    } finally { log.mockRestore(); }
  });

  it('rebuilds the cued pipeline on a fresh device before it is needed', async () => {
    const { stage, viz } = await setup();
    await stage.cue(nativeVisual(99));
    const fresh = { ...viz, canvas: canvas(), compileScene: vi.fn(async () => undefined) };
    vi.mocked(Visualizer.create).mockResolvedValueOnce(fresh as unknown as Visualizer);
    viz.onLost?.();
    await settled();
    expect(fresh.compileScene).toHaveBeenCalledExactlyOnceWith(99);
    expect(await stage.show(nativeVisual(99), selection())).toBe(true);
    expect(fresh.compileScene).toHaveBeenCalledTimes(1);
  });

  it('cuts cleanly through mixer context loss and blends again after restore', async () => {
    const { stage, viz, mixer, step } = await setup();
    await stage.show(nativeVisual(2), selection());
    expect(step(0)).toBe(mixer.canvas);
    mixer.ready = false;
    expect(step(16)).toBe(viz.canvas);
    expect(stage.transitioning).toBe(false);
    await stage.show(nativeVisual(9), selection());
    expect(step(32)).toBe(viz.canvas);
    mixer.ready = true;
    await stage.show(nativeVisual(71), selection());
    expect(step(48)).toBe(mixer.canvas);
  });

  it('cancels active and queued work, outstanding reads, and late driver responses on disposal', async () => {
    const { stage, viz, mixer } = await setup();
    let finish!: () => void;
    viz.compileScene.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(undefined); }));
    const showing = stage.show(nativeVisual(71), selection());
    const cue = stage.cue(nativeVisual(0));
    const first = stage.measureLit(), second = stage.measureLit();
    stage.dispose();
    expect(await Promise.all([showing, cue, first, second])).toEqual([false, false, 0, 0]);
    expect(viz.dispose).toHaveBeenCalledOnce();
    expect(mixer.dispose).toHaveBeenCalledOnce();
    finish();
    await settled();
    expect(stage.showing).toBeNull();
    expect(stage.cued).toBeNull();
    expect(await stage.show(nativeVisual(52), CUT)).toBe(false);
  });
});
