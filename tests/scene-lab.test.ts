import * as THREE from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { shoot, signal } from '../src/viz/scene-lab';
import { Visualizer } from '../src/viz/visualizer';

it('feeds the scope a bounded trace at both clocks and clears it before another scene', () => {
  const a = createFrame(), b = createFrame();
  signal(a, 8, 1 / 60, 16, true);
  signal(b, 8, 1 / 240, 16, true);
  expect(a.wave).toEqual(b.wave);
  expect(Math.max(...a.wave)).toBeGreaterThan(0.1);
  expect(Math.min(...a.wave)).toBeLessThan(-0.1);
  for (let time = 0; time <= 30; time += 0.17) {
    signal(b, time, 1 / 60, 16, true);
    expect(b.wave.every(v => Math.abs(v) <= 1)).toBe(true);
  }
  expect(a.wave).not.toEqual(b.wave);
  signal(b, 30, 1 / 60);
  expect(b.wave.every(v => v === 0)).toBe(true);
});

// Exercise the real frame loop, clock, virtual sampling and resize without opening a context.
// A tiny test pattern stands in for the final draw. It encodes time and whether grain is on.
it('captures eight moments, compares clean frames and waits for both 4K batches', async () => {
  let red = 0;
  const fences = vi.fn(async () => undefined);
  const captions: string[] = [];
  const draws: number[] = [];
  const sceneWidths: number[] = [];
  const clocks: { time: number; snares: number; drops: number }[] = [];
  const context = {
    canvas: { toDataURL: () => 'data:image/jpeg;base64,AA==' },
    drawImage: (canvas: { red: number }) => { red = canvas.red; },
    getImageData: () => ({ data: Uint8ClampedArray.of(red, 90, 50, 255) }),
    fillText: (text: string) => captions.push(text),
    fillRect: vi.fn(),
  };
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn() });
  vi.stubGlobal('document', {
    body: { append: vi.fn() },
    createElement: () => ({
      style: { width: '', height: '' },
      get clientWidth() { return parseInt(this.style.width); },
      get clientHeight() { return parseInt(this.style.height); },
      getContext: () => context,
    }),
  });
  vi.spyOn(Visualizer, 'create').mockImplementation(async (host, options) => {
    const canvas = { width: 0, height: 0, red: 0 };
    const nodeFrame = { frameId: 0 };
    let target: THREE.RenderTarget | null = null;
    const renderer = {
      _nodes: { nodeFrame },
      backend: { isWebGPUBackend: true, device: { queue: { onSubmittedWorkDone: fences }, createShaderModule: vi.fn(), addEventListener: vi.fn() } },
      domElement: canvas,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(canvas.width, canvas.height),
      getRenderTarget: () => target,
      setRenderTarget: (next: THREE.RenderTarget | null) => { target = next; },
      render: () => {
        expect(target?.height).toBe(canvas.height);
        sceneWidths.push(target?.width ?? 0);
      },
      setPixelRatio: vi.fn(),
      setSize: (width: number, height: number) => Object.assign(canvas, { width, height }),
    };
    const viz: Visualizer = Reflect.construct(Visualizer, [host, renderer, options]);
    const state = viz as unknown as { pipeline: THREE.RenderPipeline; grain: { value: number } };
    const render = viz.renderFrame.bind(viz);
    const clock = { time: 0, snares: 0, drops: 0 };
    clocks.push(clock);
    let stamp = 0;
    let lastDraw = -1;
    viz.renderFrame = (frame, nowMs, index, slam, number, output) => {
      stamp = nowMs;
      clock.time = stamp;
      clock.snares = frame.snareCount;
      clock.drops = frame.dropCount;
      render(frame, nowMs, index, slam, number, output);
    };
    state.pipeline.render = () => {
      expect(target).toBeNull();
      expect(nodeFrame.frameId).toBeGreaterThan(lastDraw);
      lastDraw = nodeFrame.frameId;
      draws.push(canvas.width);
      canvas.red = Math.round(stamp * 0.12) % 120 + Math.round(state.grain.value * 500);
    };
    return viz;
  });
  try {
    const result = await shoot({ scene: 'chrome', width: 320, height: 180, hz: 60, webgl: false, palette: 'acid' });
    expect(Object.keys(result.pictures)).toHaveLength(9);
    expect(captions).toHaveLength(16);
    expect(result.report.samples.filter((sample) => sample.rateError === 0)).toHaveLength(2);
    expect(result.report.failures).toEqual([]);
    expect(draws.filter((n) => n === 3840)).toHaveLength(result.report.frames4k + 4);
    expect(sceneWidths).toEqual(draws);
    expect(fences).toHaveBeenCalledTimes(4);
    // A benchmark advances through another snare. The next palette must
    // see the same sequence of triggers even on the non-timed renderer.
    expect(clocks).toHaveLength(2);
    expect(clocks[0].snares).toBeGreaterThan(0);
    expect(clocks[1]).toEqual(clocks[0]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
