import { expect, it, vi } from 'vitest';
import { Mixer } from '../src/app/mixer';
import { TRANSITION_STYLES } from '../src/app/visual';

it('waits for the entire link queue before synchronous uniform lookup', async () => {
  const ready = 0x91b1;
  let count = 0;
  let lastPending = true;
  const lookup = vi.fn(() => null);
  const gl = {
    createShader: () => ({}), createTexture: () => ({}), createProgram: () => ({ id: ++count }),
    getExtension: () => ({ COMPLETION_STATUS_KHR: ready }),
    getProgramParameter: (program: { id: number }, parameter: number) =>
      parameter !== ready || program.id !== TRANSITION_STYLES.length || !lastPending,
    isContextLost: () => false, getUniformLocation: lookup,
  };
  const canvas = {
    addEventListener() {}, removeEventListener() {},
    getContext: () => new Proxy(gl, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }),
  };
  const creating = Mixer.create(canvas as unknown as HTMLCanvasElement);
  expect(count).toBe(TRANSITION_STYLES.length);
  expect(lookup).not.toHaveBeenCalled();
  lastPending = false;
  const mixer = await creating;
  expect(mixer?.ready).toBe(true);
  expect(lookup).toHaveBeenCalled();
});

function deferredDriver() {
  const sync = {};
  let pending = true;
  const gl = {
    createShader: () => ({}), createTexture: () => ({}), createProgram: () => ({}),
    getExtension: () => null,
    getProgramParameter: () => true,
    isContextLost: () => false,
    TIMEOUT_EXPIRED: 0x911b, CONDITION_SATISFIED: 0x911c,
    fenceSync: vi.fn(() => sync),
    clientWaitSync: vi.fn(() => pending ? 0x911b : 0x911c),
    flush: vi.fn(), deleteSync: vi.fn(), getUniformLocation: vi.fn(() => ({})),
    viewport: vi.fn(), drawArrays: vi.fn(), texImage2D: vi.fn(), texSubImage2D: vi.fn(),
  };
  const listeners = new Map<string, (event: Event) => void>();
  const canvas = {
    width: 1920, height: 1080, remove: vi.fn(),
    addEventListener(name: string, fn: (e: Event) => void) { listeners.set(name, fn); },
    removeEventListener(name: string) { listeners.delete(name); },
    getContext: () => new Proxy(gl, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }),
  };
  return {
    gl, canvas, sync,
    start: () => Mixer.create(canvas as unknown as HTMLCanvasElement),
    signal: () => { pending = false; },
    lose: () => listeners.get('webglcontextlost')!(new Event('webglcontextlost')),
  };
}

it('does not query uniforms during a driver stall and primes the direct transition without resizing', async () => {
  const d = deferredDriver();
  const creating = d.start();
  const { gl } = d;
  d.signal();
  expect(gl.clientWaitSync).toHaveBeenCalledWith(d.sync, 0, 0);
  expect(gl.flush).toHaveBeenCalled();
  expect(gl.getUniformLocation).not.toHaveBeenCalled();
  expect(gl.drawArrays).not.toHaveBeenCalled();
  const mixer = await creating;
  expect(gl.deleteSync).toHaveBeenCalledWith(d.sync);
  expect(mixer?.ready).toBe(true);
  expect(gl.viewport).toHaveBeenCalledWith(0, 0, 1, 1);
  expect(gl.drawArrays).toHaveBeenCalledTimes(1);
  expect([d.canvas.width, d.canvas.height]).toEqual([1920, 1080]);
  expect(gl.texImage2D).toHaveBeenCalledTimes(2);
  mixer?.copy(0, d.canvas as unknown as HTMLCanvasElement);
  mixer?.copy(1, d.canvas as unknown as HTMLCanvasElement);
  expect(gl.texImage2D).toHaveBeenCalledTimes(4);
  mixer?.dispose();
});

it('primes a single source pixel before the driver fence without marking either full image as copied', async () => {
  const d = deferredDriver();
  const source = { width: 960, height: 540 } as HTMLCanvasElement;
  const creating = Mixer.create(d.canvas as unknown as HTMLCanvasElement, source);
  d.signal();
  const mixer = await creating;
  expect(d.gl.texSubImage2D).toHaveBeenCalledExactlyOnceWith(
    expect.anything(), 0, 0, 0, 1, 1, expect.anything(), expect.anything(), source,
  );
  expect(d.gl.texSubImage2D).toHaveBeenCalledBefore(d.gl.fenceSync);
  expect(d.gl.texImage2D).toHaveBeenCalledTimes(2);
  mixer?.copy(0, source);
  mixer?.copy(1, source);
  expect(d.gl.texImage2D).toHaveBeenCalledTimes(4);
  expect(d.gl.texSubImage2D).toHaveBeenCalledTimes(3);
  mixer?.dispose();
});

it('abandons pending driver work if the transition context is lost', async () => {
  const d = deferredDriver();
  const creating = d.start();
  d.lose();
  d.signal();
  const mixer = await creating;
  expect(d.gl.getUniformLocation).not.toHaveBeenCalled();
  expect(d.gl.drawArrays).not.toHaveBeenCalled();
  expect(mixer?.ready).toBe(false);
  mixer?.dispose();
});

function parallelDriver() {
  const ready = 0x91b1;
  let completed = 0, launched = 0, maxPending = 0;
  const gl = {
    createShader: () => ({}), createTexture: () => ({}),
    createProgram: () => ({ id: launched + 1 }),
    linkProgram() { maxPending = Math.max(maxPending, ++launched - completed); },
    getExtension: () => ({ COMPLETION_STATUS_KHR: ready }),
    getProgramParameter: (program: { id: number }, parameter: number) =>
      parameter !== ready || program.id <= completed,
    isContextLost: () => false, getUniformLocation: vi.fn(() => null),
  };
  const listeners = new Map<string, (event: Event) => void>();
  const canvas = {
    addEventListener(name: string, fn: (e: Event) => void) { listeners.set(name, fn); },
    removeEventListener() {},
    getContext: () => new Proxy(gl, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }),
  };
  return {
    start: () => Mixer.create(canvas as unknown as HTMLCanvasElement),
    info: () => ({ launched, completed, maxPending }),
    signal: () => { completed = launched; },
    lookup: gl.getUniformLocation,
    lose: () => listeners.get('webglcontextlost')!(new Event('webglcontextlost')),
  };
}

it('bounds driver concurrency and waits for the last style before looking up uniforms', async () => {
  vi.useFakeTimers();
  try {
    const d = parallelDriver();
    const creating = d.start();
    for (let i = 0; i < TRANSITION_STYLES.length && d.info().completed < TRANSITION_STYLES.length; i++) {
      expect(d.lookup).not.toHaveBeenCalled();
      expect(d.info().launched).toBeGreaterThan(d.info().completed);
      expect(d.info().maxPending).toBeLessThanOrEqual(2);
      d.signal();
      await vi.advanceTimersByTimeAsync(8);
    }
    expect(d.info().completed).toBe(TRANSITION_STYLES.length);
    expect(d.lookup).toHaveBeenCalled();
    expect((await creating)?.ready).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('stops issuing later links when the context is lost between groups', async () => {
  vi.useFakeTimers();
  try {
    const d = parallelDriver();
    const creating = d.start();
    const first = d.info().launched;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(TRANSITION_STYLES.length);
    d.lose();
    d.signal();
    await vi.advanceTimersByTimeAsync(12);
    expect((await creating)?.ready).toBe(false);
    expect(d.info().launched).toBe(first);
    expect(d.lookup).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
