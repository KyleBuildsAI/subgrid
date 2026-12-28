import { afterEach, expect, it, vi } from 'vitest';
import { analyseInWorker, locateInWorker } from '../src/audio/analyze-track';
import type { WorkerRequest } from '../src/audio/analysis.worker';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('releases a stalled analysis and starts a clean worker on the next request', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const fresh = await import('../src/audio/analyze-track');
  const terminate = vi.fn();
  let attempts = 0;
  class StalledWorker {
    terminate = terminate;
    onmessage!: (e: { data: { ok: true; id: number; result: number } }) => void;
    postMessage(request: WorkerRequest) {
      if (++attempts > 1 && 'id' in request) this.onmessage({ data: { ok: true, id: request.id, result: 42 } });
    }
  }
  vi.stubGlobal('Worker', StalledWorker);
  const stalled = fresh.analyseInWorker(new Float32Array(22050), null, 'old');
  const check = expect(stalled).rejects.toThrow(/timed out/);
  await vi.advanceTimersByTimeAsync(16000);
  await check;
  expect(terminate).toHaveBeenCalledOnce();
  await expect(fresh.analyseInWorker(new Float32Array(10), null)).resolves.toBe(42);
  expect(vi.getTimerCount()).toBe(0);
});

it('ignores late errors from a terminated worker after a new waveform has started', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const fresh = await import('../src/audio/analyze-track');
  const workers: DelayedWorker[] = [];
  class DelayedWorker {
    terminate = vi.fn();
    onerror!: (e: { message: string }) => void;
    onmessage!: (e: { data: { id: number; ok: boolean; result: number } }) => void;
    id = 0;
    postMessage(request: WorkerRequest) {
      if ('id' in request) this.id = request.id;
      workers.push(this);
    }
  }
  vi.stubGlobal('Worker', DelayedWorker);
  const first = fresh.analyseInWorker(new Float32Array(10), null);
  workers[0].onerror({ message: 'worker stopped' });
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  const next = fresh.analyseInWorker(new Float32Array(10), null);
  workers[0].onerror({ message: 'late error' });
  workers[1].onmessage({ data: { id: workers[1].id, ok: true, result: 42 } });
  await expect(next).resolves.toBe(42);
  expect(workers[1].terminate).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('separates the active clock from DJ or speculative work and restores a cached song only on demand', async () => {
  const requests: WorkerRequest[] = [];
  class TestWorker {
    onmessage!: (e: { data: { ok: true; id: number; result: number } }) => void;
    postMessage(request: WorkerRequest) {
      requests.push(request);
      if ('id' in request) this.onmessage({ data: { ok: true, id: request.id, result: 0.035 } });
    }
  }
  vi.stubGlobal('Worker', TestWorker);
  const snippet = { sampleRate: 48000, samples: new Float32Array(100), position: 5 };
  const restored = new Float32Array(4000);
  const restore = vi.fn(async () => restored);
  await analyseInWorker(new Float32Array(5), null, 'active');
  await analyseInWorker(new Float32Array(10), null);
  expect(requests[0]).toMatchObject({ keepClock: true });
  expect(requests[1]).toMatchObject({ keepClock: false });
  expect(await locateInWorker('active', snippet, 1, restore)).toBe(0.035);
  expect(restore).not.toHaveBeenCalled();

  expect(await locateInWorker('other', snippet, 1, async () => null)).toBeNull();
  expect(requests).toHaveLength(3);
  await locateInWorker('cached', snippet, 1, restore);
  await locateInWorker('cached', snippet, 2, restore);
  expect(restore).toHaveBeenCalledOnce();
  expect(requests[3]).toEqual({ clock: restored });
  expect(requests[4]).toMatchObject({ snippet, searchSeconds: 1 });
  expect(requests[5]).toMatchObject({ snippet, searchSeconds: 2 });
});

it('keeps samples until startup, uses the same analysis when a worker hangs and later restores the worker', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const fresh = await import('../src/audio/analyze-track');
  const { analyseMono } = await import('../src/audio/analysis-core');
  const workers: DelayedBoot[] = [];
  class DelayedBoot {
    constructor() { workers.push(this); }
    terminate = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
    postMessage = vi.fn((request: WorkerRequest) => {
      if ('id' in request) this.onmessage({ data: { ok: true, id: request.id, result: 42 } });
    });
  }
  vi.stubGlobal('Worker', DelayedBoot);
  const samples = Float32Array.from({ length: 22050 * 6 }, (_, i) => Math.sin(i * 0.02) * Math.exp(-(i % 11025) / 3600));
  const original = samples.slice();
  fresh.prepareAnalysisWorker();
  const first = fresh.analyseInWorker(samples, null, 'first');
  expect(workers[0].postMessage).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(4000);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(workers[0].postMessage).not.toHaveBeenCalled();
  expect(await first).toEqual(analyseMono(original, 22050));
  const restore = vi.fn(async () => original);
  const snippet = { sampleRate: 48000, samples: new Float32Array(10), position: 5 };
  await expect(fresh.locateInWorker('first', snippet, 2, restore)).resolves.toBeNull();
  expect(restore).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(31000);
  const next = fresh.analyseInWorker(new Float32Array(20), null);
  expect(workers).toHaveLength(2);
  workers[0].onmessage({ data: 'ready' });
  await Promise.resolve();
  expect(workers[1].postMessage).not.toHaveBeenCalled();
  workers[1].onmessage({ data: 'ready' });
  await expect(next).resolves.toBe(42);
  expect(vi.getTimerCount()).toBe(0);
});

it('starts its local analysis even if the worker constructor fails', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const fresh = await import('../src/audio/analyze-track');
  vi.stubGlobal('Worker', class { constructor() { throw new Error('Cannot launch a worker'); } });
  fresh.prepareAnalysisWorker();
  const result = fresh.analyseInWorker(new Float32Array(22050), null);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await result).duration).toBe(1);
});
