import { afterEach, expect, it, vi } from 'vitest';
import { WebGPURenderer } from 'three/webgpu';
import { Visualizer } from '../src/viz/visualizer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Stop the real renderer at init, where Three.js takes over adapter selection. */
async function begin(gpu: unknown, search = '') {
  const canvas = { width: 300, height: 150, style: {}, classList: { add: vi.fn() }, remove: vi.fn() };
  const host = { prepend: vi.fn() };
  vi.stubGlobal('location', { search });
  vi.stubGlobal('navigator', { gpu });
  vi.stubGlobal('document', { createElementNS: () => canvas });
  const failure = new Error('GPU unavailable in this test');
  const start = vi.spyOn(WebGPURenderer.prototype, 'init').mockRejectedValue(failure);
  await expect(Visualizer.create(host as unknown as HTMLElement, { maxPixelRatio: 1 }))
    .rejects.toMatchObject({ cause: failure });
  expect(start).toHaveBeenCalledOnce();
  expect(host.prepend).toHaveBeenCalledWith(canvas);
  expect(canvas.remove).toHaveBeenCalledOnce();
  return (start.mock.instances[0] as WebGPURenderer).backend;
}

it('lets the renderer make the only adapter request', async () => {
  const requestAdapter = vi.fn(async () => ({}));
  const backend = await begin({ requestAdapter });
  expect(backend).toMatchObject({ isWebGPUBackend: true });
  expect(requestAdapter).not.toHaveBeenCalled();
});

it('starts directly in WebGL2 when the GPU interface is absent', async () => {
  expect(await begin(undefined)).toMatchObject({ isWebGLBackend: true });
});

it('honours an explicit WebGL2 selection without touching an available adapter', async () => {
  const requestAdapter = vi.fn();
  expect(await begin({ requestAdapter }, '?renderer=webgl')).toMatchObject({ isWebGLBackend: true });
  expect(requestAdapter).not.toHaveBeenCalled();
});
