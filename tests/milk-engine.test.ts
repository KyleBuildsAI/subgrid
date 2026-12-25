import { afterEach, describe, expect, it, vi } from 'vitest';
import * as butterchurn from '../vendor/butterchurn/src/index.js';
import { DEFAULT_MILK_QUALITY, type MilkMotion, type MilkPresetBody } from '../src/milk/milk-types';
import {
  MILK_MAX_NATIVE_STEP_SECONDS,
  MILK_MAX_TICKS_PER_FRAME,
  MILK_TICK_SECONDS,
  MilkEngine,
  RateWindow,
  advanceTickClock,
  createTickClock,
  feedbackSize,
  fitPcm,
  lineWidthFor,
  nativeStep,
  pcmToBytes,
  planSmoothFrame,
  resolveSamplerName,
  scaleDecay,
  scaleMeshMotion,
  scaleOpacity,
} from '../src/milk/milk-engine';

/** Replace the WebGL boundary, leaving the real engine, clock and fence polling in charge. */
async function deck(motion: MilkMotion) {
  const gl = {
    getParameter: () => 4096,
    getExtension: () => null,
    isContextLost: () => false,
    createFramebuffer: () => ({}),
    createRenderbuffer: () => ({}),
    createBuffer: () => ({}),
    bindFramebuffer: vi.fn(),
    bindRenderbuffer: vi.fn(),
    bindBuffer: vi.fn(),
    renderbufferStorage: vi.fn(),
    framebufferRenderbuffer: vi.fn(),
    blitFramebuffer: vi.fn(),
    deleteRenderbuffer: vi.fn(),
    deleteFramebuffer: vi.fn(),
    deleteBuffer: vi.fn(),
    bufferData: vi.fn(),
    readPixels: vi.fn(),
    getBufferSubData: vi.fn(),
    fenceSync: vi.fn(() => ({})),
    deleteSync: vi.fn(),
    flush: vi.fn(),
    COLOR_BUFFER_BIT: 0x4000,
    LINEAR: 0x2601,
    TIMEOUT_EXPIRED: 1,
    WAIT_FAILED: 2,
    clientWaitSync: vi.fn(() => 3),
  };
  const canvas = Object.assign(new EventTarget(), { width: 960, height: 540, getContext: () => gl });
  const renderer = {
    setInterpolation: vi.fn(),
    setTextures: vi.fn(),
    compilePreset: vi.fn(async () => ({ baseVals: {} })),
    usePresetAsync: vi.fn(async () => true),
    startFrom: vi.fn(),
    tick: vi.fn(),
    present: vi.fn(),
    presentInterpolated: vi.fn(),
    cancelStartedLoad: vi.fn(),
    dispose: vi.fn(),
  };
  vi.spyOn(butterchurn, 'createVisualizer').mockResolvedValue(renderer as unknown as butterchurn.Visualizer);
  const quality = { ...DEFAULT_MILK_QUALITY, motion };
  const engine = await MilkEngine.create(canvas as unknown as HTMLCanvasElement, quality, { synchronousTicks: true });
  return { engine, renderer, canvas, gl };
}

describe('MilkEngine on stage', () => {
  const body: MilkPresetBody = {
    preset: {},
    textures: [],
    flags: { hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false },
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reports only fresh pictures and can repeat a classic picture without advancing it', async () => {
    const { engine, renderer } = await deck('classic');
    expect(Array.from({ length: 5 }, (_, i) => engine.frame(i / 240, null))).toEqual([true, false, false, false, true]);
    engine.requestPresent();
    expect(engine.frame(5 / 240, null)).toBe(true);
    expect(renderer.present).toHaveBeenCalledTimes(3);
    expect(renderer.tick).toHaveBeenCalledTimes(2);
    engine.dispose();
    expect(engine.frame(1, null)).toBe(false);
  });

  it.each(['smooth', 'classic', 'native'] as const)('never catches up after waiting in %s motion', async (motion) => {
    const { engine, renderer, canvas } = await deck(motion);
    engine.frame(0, null);
    expect(engine.frame(1 / 240, null)).toBe(motion !== 'classic');
    renderer.tick.mockClear();
    engine.resume();
    expect(engine.frame(300, null)).toBe(true);
    expect(renderer.tick).toHaveBeenCalledExactlyOnceWith(expect.anything(), MILK_TICK_SECONDS, 60, 1);
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(engine.frame(301, null)).toBe(false);
    expect(await engine.glance()).toBeNull();
    engine.dispose();
  });

  it('puts a preset back after one context loss and drops it when a second follows at once', async () => {
    const { engine, renderer, canvas } = await deck('smooth');
    const failure = vi.fn();
    engine.onPresetError = failure;
    await engine.loadPreset(body, 0);
    const lose = async () => {
      const back = new Promise<void>((resolve) => { engine.onContextRestored = () => resolve(); });
      canvas.dispatchEvent(new Event('webglcontextlost'));
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      await back;
    };
    renderer.usePresetAsync.mockClear();
    await lose();
    expect(renderer.usePresetAsync).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
    await lose();
    expect(renderer.usePresetAsync).toHaveBeenCalledOnce();
    expect(failure).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it('yields after texture setup and skips equations overtaken before the next task', async () => {
    const { engine, renderer } = await deck('classic');
    const first = engine.loadPreset(body, 0);
    const second = engine.loadPreset({ ...body, preset: { name: 'second' } }, 0);
    await Promise.resolve();
    expect(renderer.compilePreset).not.toHaveBeenCalled();
    await Promise.all([first, second]);
    expect(renderer.compilePreset).toHaveBeenCalledExactlyOnceWith({ name: 'second' });
    expect(renderer.usePresetAsync).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it('leaves feedback alone by default and when a preset fails, and clears on explicit null', async () => {
    const { engine, renderer } = await deck('classic');
    await engine.loadPreset(body, 0);
    renderer.usePresetAsync.mockRejectedValueOnce(new Error('Invalid preset'));
    await expect(engine.loadPreset(body, 0, { startFrom: null })).rejects.toThrow('Invalid preset');
    expect(renderer.startFrom).not.toHaveBeenCalled();
    await engine.loadPreset(body, 0, { startFrom: null });
    expect(renderer.startFrom).toHaveBeenCalledExactlyOnceWith(null);
    engine.dispose();
  });

  it('captures a canvas before yielding to compilation and closes the private bitmap', async () => {
    const { engine, renderer, canvas } = await deck('smooth');
    const snapshot = { close: vi.fn() };
    const capture = vi.fn(async () => snapshot);
    vi.stubGlobal('createImageBitmap', capture);
    const pending = engine.loadPreset(body, 0, { startFrom: canvas as unknown as HTMLCanvasElement });
    expect(capture).toHaveBeenCalledOnce();
    expect(renderer.compilePreset).not.toHaveBeenCalled();
    await pending;
    expect(renderer.startFrom).toHaveBeenCalledExactlyOnceWith(snapshot);
    expect(snapshot.close).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it('queues a small GPU copy and reads the bytes only when the fence signals', async () => {
    const { engine, gl } = await deck('smooth');
    gl.clientWaitSync.mockReturnValueOnce(gl.TIMEOUT_EXPIRED);
    const pending = engine.glance();
    expect(gl.blitFramebuffer).toHaveBeenCalledWith(0, 0, 960, 540, 0, 0, 64, 36, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    expect(gl.readPixels).toHaveBeenCalledBefore(gl.fenceSync);
    expect(gl.getBufferSubData).not.toHaveBeenCalled();
    expect(await pending).toHaveLength(64 * 36 * 4);
    expect(gl.clientWaitSync).toHaveBeenCalledTimes(2);
    expect(gl.getBufferSubData).toHaveBeenCalledOnce();
    expect(gl.deleteBuffer).toHaveBeenCalledOnce();
    expect(gl.deleteSync).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it('drops a queued glance when its context goes away', async () => {
    const { engine, canvas, gl } = await deck('smooth');
    const pending = engine.glance();
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(await pending).toBeNull();
    expect(gl.getBufferSubData).not.toHaveBeenCalled();
    engine.dispose();
  });

  it('rejects a failed fence and frees the transfer without reading from it', async () => {
    const { engine, gl } = await deck('classic');
    gl.clientWaitSync.mockReturnValueOnce(gl.WAIT_FAILED);
    await expect(engine.glance()).rejects.toThrow('interrupted');
    expect(gl.getBufferSubData).not.toHaveBeenCalled();
    expect(gl.deleteSync).toHaveBeenCalledOnce();
    expect(gl.deleteBuffer).toHaveBeenCalledOnce();
    engine.dispose();
  });
});

/** Feeds frame timestamps `interval` seconds apart and returns the ticks each frame ran. */
function runFrames(interval: number, frames: number, start = 100): number[] {
  const clock = createTickClock();
  const ticks: number[] = [];
  for (let i = 0; i < frames; i++) ticks.push(advanceTickClock(clock, start + i * interval));
  return ticks;
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

describe('advanceTickClock', () => {
  it('runs one tick on the first frame so there is something to present', () => {
    const clock = createTickClock();
    expect(advanceTickClock(clock, 12.5)).toBe(1);
    expect(clock.accumulator).toBe(0);
    expect(clock.phase).toBe(0);
  });

  it('ticks on every fourth frame of a 240 Hz display', () => {
    const ticks = runFrames(1 / 240, 241);
    expect(ticks.slice(0, 9)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(sum(ticks)).toBe(61);
    for (let i = 0; i < ticks.length; i++) expect(ticks[i]).toBe(i % 4 === 0 ? 1 : 0);
  });

  it('keeps the four-frame cadence with timestamps rounded like requestAnimationFrame', () => {
    const clock = createTickClock();
    const ticks: number[] = [];
    // rAF timestamps are milliseconds with limited precision; build them the way the app does.
    for (let i = 0; i < 2400; i++) ticks.push(advanceTickClock(clock, Math.round((5000 + (i * 1000) / 240) * 10) / 10 / 1000));
    for (let i = 0; i < ticks.length; i++) expect(ticks[i]).toBe(i % 4 === 0 ? 1 : 0);
  });

  it('ticks once per frame at 60 Hz and twice per frame at 30 Hz', () => {
    expect(runFrames(1 / 60, 120)).toEqual(new Array(120).fill(1));
    expect(runFrames(1 / 30, 30)).toEqual([1, ...new Array(29).fill(2)]);
  });

  it('simulates 60 ticks per second on displays that do not divide evenly', () => {
    for (const rate of [100, 120, 144, 165]) {
      const ticks = runFrames(1 / rate, rate * 10 + 1);
      expect(Math.max(...ticks)).toBeLessThanOrEqual(1);
      expect(Math.abs(sum(ticks) - 601)).toBeLessThanOrEqual(1);
    }
  });

  it('never runs more than two ticks in a frame', () => {
    const clock = createTickClock();
    advanceTickClock(clock, 0);
    expect(advanceTickClock(clock, 2.5 * MILK_TICK_SECONDS)).toBe(MILK_MAX_TICKS_PER_FRAME);
    expect(clock.accumulator).toBeCloseTo(0.5 * MILK_TICK_SECONDS, 12);
    expect(clock.phase).toBeCloseTo(0.5, 9);
  });

  it('drops the backlog after a stall instead of catching up', () => {
    const clock = createTickClock();
    advanceTickClock(clock, 0);
    expect(advanceTickClock(clock, 3)).toBe(MILK_MAX_TICKS_PER_FRAME);
    expect(clock.accumulator).toBe(0);
    expect(clock.phase).toBe(0);
    // The frames after the stall are back on the normal cadence.
    expect(advanceTickClock(clock, 3 + 1 / 240)).toBe(0);
    expect(advanceTickClock(clock, 3 + 4 / 240)).toBe(1);
  });

  it('treats exactly three ticks of delay as a stall and two as catch-up', () => {
    const late = createTickClock();
    advanceTickClock(late, 0);
    expect(advanceTickClock(late, 2 * MILK_TICK_SECONDS)).toBe(2);
    expect(late.accumulator).toBeCloseTo(0, 12);

    const stalled = createTickClock();
    advanceTickClock(stalled, 0);
    expect(advanceTickClock(stalled, 3 * MILK_TICK_SECONDS)).toBe(2);
    expect(stalled.accumulator).toBe(0);
  });

  it('restarts without a tick when the timestamp runs backwards or is not a number', () => {
    const clock = createTickClock();
    advanceTickClock(clock, 10);
    advanceTickClock(clock, 10.01);
    expect(advanceTickClock(clock, 9)).toBe(0);
    expect(clock.accumulator).toBe(0);
    expect(advanceTickClock(clock, 9 + MILK_TICK_SECONDS)).toBe(1);

    expect(advanceTickClock(clock, Number.NaN)).toBe(0);
    expect(clock.accumulator).toBe(0);
    expect(advanceTickClock(clock, 9 + 2 * MILK_TICK_SECONDS)).toBe(1);
  });

  it('reports the position within the tick as a phase from 0 to 1', () => {
    const clock = createTickClock();
    const phases: number[] = [];
    for (let i = 0; i < 9; i++) {
      advanceTickClock(clock, i / 240);
      phases.push(clock.phase);
    }
    const expected = [0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0];
    phases.forEach((phase, i) => expect(phase).toBeCloseTo(expected[i], 9));
  });
});

/** Runs the smooth-motion plan over frames `interval` seconds apart. */
function planFrames(interval: number, frames: number, start = 50): { ticks: number; phase: number; tickFirst: boolean }[] {
  const clock = createTickClock();
  const plans: { ticks: number; phase: number; tickFirst: boolean }[] = [];
  for (let i = 0; i < frames; i++) {
    const due = advanceTickClock(clock, start + i * interval);
    const plan = planSmoothFrame(due, clock.phase);
    plans.push({ ticks: plan.ticksBefore + plan.ticksAfter, phase: plan.phase, tickFirst: plan.ticksBefore > 0 });
  }
  return plans;
}

describe('planSmoothFrame', () => {
  it('presents the finished tick before simulating the next one when a frame lands on a tick boundary', () => {
    expect(planSmoothFrame(1, 0)).toEqual({ ticksBefore: 0, phase: 1, ticksAfter: 1 });
  });

  it('presents at the clock phase when no tick is due', () => {
    expect(planSmoothFrame(0, 0.25)).toEqual({ ticksBefore: 0, phase: 0.25, ticksAfter: 0 });
    expect(planSmoothFrame(0, 0.75)).toEqual({ ticksBefore: 0, phase: 0.75, ticksAfter: 0 });
  });

  it('simulates first when a tick is due between two boundaries', () => {
    expect(planSmoothFrame(1, 0.4)).toEqual({ ticksBefore: 1, phase: 0.4, ticksAfter: 0 });
    expect(planSmoothFrame(2, 0.5)).toEqual({ ticksBefore: 2, phase: 0.5, ticksAfter: 0 });
  });

  it('keeps one tick for after the presentation when two are due on a boundary', () => {
    expect(planSmoothFrame(2, 0)).toEqual({ ticksBefore: 1, phase: 1, ticksAfter: 1 });
  });

  it('walks the phases 0.25, 0.5, 0.75, 1 on a 240 Hz display', () => {
    const plans = planFrames(1 / 240, 41);
    const expected = [1, 0.25, 0.5, 0.75];
    plans.forEach((plan, i) => {
      expect(plan.phase).toBeCloseTo(expected[i % 4], 9);
      expect(plan.ticks).toBe(i % 4 === 0 ? 1 : 0);
      expect(plan.tickFirst).toBe(false);
    });
  });

  it('keeps that cadence with timestamps rounded like requestAnimationFrame', () => {
    const clock = createTickClock();
    const expected = [1, 0.25, 0.5, 0.75];
    for (let i = 0; i < 2400; i++) {
      const due = advanceTickClock(clock, Math.round((5000 + (i * 1000) / 240) * 10) / 10 / 1000);
      const plan = planSmoothFrame(due, clock.phase);
      expect(Math.abs(plan.phase - expected[i % 4])).toBeLessThan(0.02);
      expect(plan.ticksBefore + plan.ticksAfter).toBe(i % 4 === 0 ? 1 : 0);
    }
  });

  it('presents every frame exactly one tick behind its timestamp on displays that do not divide evenly', () => {
    for (const rate of [100, 144, 165]) {
      const clock = createTickClock();
      let ticksRun = 0;
      for (let i = 0; i < rate * 3; i++) {
        const now = 20 + i / rate;
        const due = advanceTickClock(clock, now);
        const plan = planSmoothFrame(due, clock.phase);
        ticksRun += plan.ticksBefore;
        // Tick n ran at the frame that reached time 20 + (n - 1) ticks; phase is measured from tick n - 1.
        const presented = 20 + (ticksRun - 2 + plan.phase) * MILK_TICK_SECONDS;
        if (i > rate / 10) expect(Math.abs(now - MILK_TICK_SECONDS - presented)).toBeLessThan(MILK_TICK_SECONDS * 0.021);
        ticksRun += plan.ticksAfter;
      }
    }
  });

  it('shows the last tick on every frame of a 60 Hz display', () => {
    const plans = planFrames(1 / 60, 30);
    for (const plan of plans) expect(plan).toEqual({ ticks: 1, phase: 1, tickFirst: false });
  });
});

describe('nativeStep', () => {
  it('starts with one reference tick', () => {
    expect(nativeStep(null, 3)).toEqual({ seconds: MILK_TICK_SECONDS, fps: 60, scale: 1 });
  });

  it('covers a quarter of a reference tick per frame at 240 Hz', () => {
    const step = nativeStep(10, 10 + 1 / 240);
    expect(step).not.toBeNull();
    expect(step?.seconds).toBeCloseTo(1 / 240, 12);
    expect(step?.fps).toBeCloseTo(240, 6);
    expect(step?.scale).toBeCloseTo(0.25, 9);
  });

  it('runs a frame that is one tick long exactly as a classic tick', () => {
    expect(nativeStep(1, 1 + MILK_TICK_SECONDS)?.scale).toBe(1);
    expect(nativeStep(1, 1.0167)?.scale).toBe(1);
    expect(nativeStep(1, 1.02)?.scale).toBeCloseTo(1.2, 9);
  });

  it('cuts a stall to the longest step', () => {
    const step = nativeStep(5, 9);
    expect(step?.seconds).toBe(MILK_MAX_NATIVE_STEP_SECONDS);
    expect(step?.scale).toBeCloseTo(MILK_MAX_TICKS_PER_FRAME, 9);
    expect(step?.fps).toBeCloseTo(30, 9);
  });

  it('does not simulate when no time has passed or the timestamp is unusable', () => {
    expect(nativeStep(5, 5)).toBeNull();
    expect(nativeStep(5, 4.9)).toBeNull();
    expect(nativeStep(5, Number.NaN)).toBeNull();
    expect(nativeStep(null, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('native motion scale factors', () => {
  it('leaves every value untouched at scale 1', () => {
    for (const value of [0, 0.37, 1, 1.7, -0.2]) {
      expect(scaleOpacity(value, 1, false)).toBe(value);
      expect(scaleOpacity(value, 1, true)).toBe(value);
      expect(scaleDecay(value, 1)).toBe(value);
    }
  });

  it('makes four quarter steps of an alpha-blended draw cover like one reference step', () => {
    for (const alpha of [0.05, 3 / 32, 0.5, 0.9]) {
      const quarter = scaleOpacity(alpha, 0.25, false);
      // What is left of the background after four blends must equal one blend at full opacity.
      expect((1 - quarter) ** 4).toBeCloseTo(1 - alpha, 12);
    }
    expect(scaleOpacity(1, 0.25, false)).toBe(1);
    expect(scaleOpacity(0, 0.25, false)).toBe(0);
  });

  it('makes four quarter steps of an additive draw deposit like one reference step', () => {
    expect(4 * scaleOpacity(0.6, 0.25, true)).toBeCloseTo(0.6, 12);
    expect(scaleOpacity(0.6, 2, true)).toBeCloseTo(1.2, 12);
  });

  it('clips opacity to 0..1 first, as a fixed-point target does before blending', () => {
    expect(scaleOpacity(3, 0.25, false)).toBe(1);
    expect(scaleOpacity(-1, 0.25, false)).toBe(0);
    expect(scaleOpacity(3, 0.25, true)).toBe(0.25);
  });

  it('makes four quarter steps of decay fade like one reference step', () => {
    expect(scaleDecay(0.98, 0.25) ** 4).toBeCloseTo(0.98, 12);
    expect(scaleDecay(0.5, 2)).toBeCloseTo(0.25, 12);
    expect(scaleDecay(-0.3, 0.25)).toBe(0);
  });

  it('shortens the displacement of every mesh vertex and leaves an identity mesh alone', () => {
    const meshWidth = 2;
    const meshHeight = 1;
    // Row 0 is the top of the picture (v = 1), row 1 the bottom (v = 0).
    const identity = new Float32Array([0, 1, 0.5, 1, 1, 1, 0, 0, 0.5, 0, 1, 0]);
    const scaled = new Float32Array(identity.length);
    scaleMeshMotion(identity, scaled, meshWidth, meshHeight, 0.25);
    expect([...scaled]).toEqual([...identity]);

    const shifted = identity.map((value, index) => (index % 2 === 0 ? value - 0.08 : value + 0.04));
    scaleMeshMotion(shifted, scaled, meshWidth, meshHeight, 0.25);
    for (let i = 0; i < scaled.length; i += 2) {
      expect(scaled[i]).toBeCloseTo(identity[i] - 0.02, 6);
      expect(scaled[i + 1]).toBeCloseTo(identity[i + 1] + 0.01, 6);
    }
  });

  it('moves a point the same distance in four quarter steps as in one reference step of a shift', () => {
    const shifted = new Float32Array([0.1, 1, 1.1, 1, 0.1, 0, 1.1, 0]);
    const scaled = new Float32Array(shifted.length);
    scaleMeshMotion(shifted, scaled, 1, 1, 0.25);
    expect(4 * (scaled[0] - 0)).toBeCloseTo(shifted[0] - 0, 6);
  });
});

describe('lineWidthFor', () => {
  it('is one pixel up to 1080 lines and grows with the feedback size in whole pixels', () => {
    expect(lineWidthFor(360)).toBe(1);
    expect(lineWidthFor(720)).toBe(1);
    expect(lineWidthFor(1080)).toBe(1);
    expect(lineWidthFor(1440)).toBe(1);
    expect(lineWidthFor(1620)).toBe(2);
    expect(lineWidthFor(2160)).toBe(2);
    expect(lineWidthFor(2880)).toBe(3);
    expect(lineWidthFor(4320)).toBe(4);
  });
});

describe('feedbackSize', () => {
  it('follows the canvas when there is no cap', () => {
    expect(feedbackSize(3840, 2160, 0)).toEqual({ width: 3840, height: 2160 });
    expect(feedbackSize(1281, 721, 0)).toEqual({ width: 1281, height: 721 });
  });

  it('caps the height of a landscape canvas and keeps its aspect ratio', () => {
    expect(feedbackSize(3840, 2160, 1440)).toEqual({ width: 2560, height: 1440 });
    expect(feedbackSize(3840, 2160, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(feedbackSize(3841, 2160, 1080)).toEqual({ width: 1921, height: 1080 });
    expect(feedbackSize(3440, 1440, 1080)).toEqual({ width: 2580, height: 1080 });
  });

  it('does not enlarge a canvas smaller than the cap', () => {
    expect(feedbackSize(1920, 1080, 1440)).toEqual({ width: 1920, height: 1080 });
    expect(feedbackSize(1280, 720, 2160)).toEqual({ width: 1280, height: 720 });
    expect(feedbackSize(3840, 2160, 2160)).toEqual({ width: 3840, height: 2160 });
  });

  it('caps the shorter side of a portrait canvas', () => {
    expect(feedbackSize(1080, 1920, 1080)).toEqual({ width: 1080, height: 1920 });
    expect(feedbackSize(2160, 3840, 1080)).toEqual({ width: 1080, height: 1920 });
  });

  it('stays within the texture size limit and never returns an empty size', () => {
    expect(feedbackSize(20000, 10000, 0, 16384)).toEqual({ width: 16384, height: 8192 });
    expect(feedbackSize(7680, 4320, 2160, 2048)).toEqual({ width: 2048, height: 1152 });
    expect(feedbackSize(0, 0, 1080)).toEqual({ width: 1, height: 1 });
    expect(feedbackSize(3840.6, 2160.4, 0)).toEqual({ width: 3840, height: 2160 });
  });
});

describe('resolveSamplerName', () => {
  it('uses linear filtering with repeat addressing when there is no prefix', () => {
    expect(resolveSamplerName('clouds')).toEqual({ kind: 'image', name: 'clouds', filter: 'linear', wrap: 'repeat', prefixed: false, slot: -1, startsWith: '' });
  });

  it('maps the four prefixes to filter and addressing', () => {
    expect(resolveSamplerName('fw_clouds')).toMatchObject({ name: 'clouds', filter: 'linear', wrap: 'repeat', prefixed: true });
    expect(resolveSamplerName('fc_sunrise')).toMatchObject({ name: 'sunrise', filter: 'linear', wrap: 'clamp', prefixed: true });
    expect(resolveSamplerName('pw_mcode1')).toMatchObject({ name: 'mcode1', filter: 'point', wrap: 'repeat', prefixed: true });
    expect(resolveSamplerName('pc_heart')).toMatchObject({ name: 'heart', filter: 'point', wrap: 'clamp', prefixed: true });
  });

  it('accepts the reversed prefixes and ignores case, as MilkDrop does', () => {
    expect(resolveSamplerName('CF_Sunrise')).toMatchObject({ name: 'sunrise', filter: 'linear', wrap: 'clamp' });
    expect(resolveSamplerName('wp_cells')).toMatchObject({ name: 'cells', filter: 'point', wrap: 'repeat' });
    expect(resolveSamplerName('Altfriends')).toMatchObject({ kind: 'image', name: 'altfriends' });
  });

  it('keeps names that only look like a prefix', () => {
    expect(resolveSamplerName('fire_alpha5')).toMatchObject({ kind: 'image', name: 'fire_alpha5', prefixed: false });
    expect(resolveSamplerName('my_texture')).toMatchObject({ kind: 'image', name: 'my_texture', prefixed: false });
    expect(resolveSamplerName('fw_')).toMatchObject({ kind: 'image', name: 'fw_', prefixed: false });
  });

  it('recognises random texture slots with an optional name filter', () => {
    expect(resolveSamplerName('rand00')).toMatchObject({ kind: 'random', name: 'rand00', slot: 0, startsWith: '', filter: 'linear', wrap: 'repeat' });
    expect(resolveSamplerName('rand02_smalltiled')).toMatchObject({ kind: 'random', name: 'rand02', slot: 2, startsWith: 'smalltiled' });
    expect(resolveSamplerName('pc_rand15_fire')).toMatchObject({ kind: 'random', name: 'rand15', slot: 15, startsWith: 'fire', filter: 'point', wrap: 'clamp' });
  });

  it('treats slots outside 00..15 and near misses as ordinary names', () => {
    expect(resolveSamplerName('rand16')).toMatchObject({ kind: 'image', name: 'rand16' });
    expect(resolveSamplerName('rand1')).toMatchObject({ kind: 'image', name: 'rand1' });
    expect(resolveSamplerName('random')).toMatchObject({ kind: 'image', name: 'random' });
    expect(resolveSamplerName('rand00x')).toMatchObject({ kind: 'image', name: 'rand00x' });
  });

  it('routes prefixed built-in noise textures to the noise set', () => {
    expect(resolveSamplerName('pw_noise_hq')).toMatchObject({ kind: 'noise', name: 'noise_hq', filter: 'point', wrap: 'repeat' });
    expect(resolveSamplerName('fc_noise_lq_lite')).toMatchObject({ kind: 'noise', name: 'noise_lq_lite', wrap: 'clamp' });
    expect(resolveSamplerName('noisevol_hq')).toMatchObject({ kind: 'image', name: 'noisevol_hq' });
  });
});

describe('fitPcm', () => {
  it('copies a block of the right length unchanged, fraction and all', () => {
    const target = new Float32Array(4);
    fitPcm(new Float32Array([0.123456, -0.5, 1.5, -0.000001]), target);
    expect(target[0]).toBeCloseTo(0.123456, 7);
    expect(target[1]).toBe(-0.5);
    expect(target[2]).toBe(1.5);
    expect(target[3]).toBeCloseTo(-0.000001, 9);
  });

  it('takes the newest samples of a longer block', () => {
    const target = new Float32Array(2);
    fitPcm(new Float32Array([1, 2, 3, 4]), target);
    expect([...target]).toEqual([3, 4]);
  });

  it('pads a shorter block with silence at the old end', () => {
    const target = new Float32Array([9, 9, 9, 9]);
    fitPcm(new Float32Array([0.25, -0.25]), target);
    expect([...target]).toEqual([0, 0, 0.25, -0.25]);
  });
});

describe('pcmToBytes', () => {
  it('centres silence on 128 and clamps full scale', () => {
    const bytes = new Uint8Array(5);
    pcmToBytes(new Float32Array([0, 1, -1, 2, -2]), bytes);
    expect([...bytes]).toEqual([128, 255, 0, 255, 0]);
  });

  it('rounds like an AnalyserNode', () => {
    const bytes = new Uint8Array(4);
    pcmToBytes(new Float32Array([0.5, -0.5, 0.004, -0.004]), bytes);
    expect([...bytes]).toEqual([192, 64, 128, 127]);
  });

  it('takes the newest samples of a longer block and pads a shorter one with silence', () => {
    const newest = new Uint8Array(2);
    pcmToBytes(new Float32Array([1, 1, 0, -1]), newest);
    expect([...newest]).toEqual([128, 0]);

    const padded = new Uint8Array(4);
    pcmToBytes(new Float32Array([1, -1]), padded);
    expect([...padded]).toEqual([128, 128, 255, 0]);
  });

  it('turns NaN into silence', () => {
    const bytes = new Uint8Array(2);
    pcmToBytes(new Float32Array([Number.NaN, 0.25]), bytes);
    expect([...bytes]).toEqual([128, 160]);
  });
});

describe('RateWindow', () => {
  it('counts events and averages their cost over the trailing second', () => {
    const window = new RateWindow();
    for (let i = 0; i < 120; i++) window.add(i / 60, i < 60 ? 1 : 3);
    window.trim(119 / 60 + 0.001);
    expect(window.count).toBe(60);
    expect(window.meanCost).toBeCloseTo(3, 9);
  });

  it('is empty once the clock has moved past every event', () => {
    const window = new RateWindow();
    window.add(1, 2);
    window.add(1.5, 4);
    window.trim(1.6);
    expect(window.count).toBe(2);
    expect(window.meanCost).toBeCloseTo(3, 9);
    window.trim(10);
    expect(window.count).toBe(0);
    expect(window.meanCost).toBe(0);
  });

  it('keeps the newest events when more arrive than it can hold', () => {
    const window = new RateWindow();
    for (let i = 0; i < 5000; i++) window.add(i / 10000, 1);
    window.trim(4999 / 10000);
    expect(window.count).toBe(1024);
    expect(window.meanCost).toBeCloseTo(1, 9);
  });

  it('forgets everything when the clock restarts earlier', () => {
    const window = new RateWindow();
    window.add(50, 1);
    window.add(50.1, 1);
    window.trim(3);
    expect(window.count).toBe(0);
  });
});
