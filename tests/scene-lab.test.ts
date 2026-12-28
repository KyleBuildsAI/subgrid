import * as THREE from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import { shoot } from '../src/viz/scene-lab';
import { Visualizer } from '../src/viz/visualizer';

// Exercise the real frame loop, clock, virtual sampling and resize without opening a context.
// A tiny test pattern stands in for the final draw. It encodes time and whether grain is on.
it('captures eight moments, compares clean frames and waits for both 4K batches', async () => {
  let red = 0;
  const fences = vi.fn(async () => undefined);
  const captions: string[] = [];
  const draws: number[] = [];
  const sceneWidths: number[] = [];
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
    let stamp = 0;
    let lastDraw = -1;
    viz.renderFrame = (frame, nowMs, index, slam, number, output) => {
      stamp = nowMs;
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
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
