import { afterEach, expect, it, vi } from 'vitest';
import { analyseInWorker, locateInWorker } from '../src/audio/analyze-track';
import type { WorkerRequest } from '../src/audio/analysis.worker';

afterEach(() => vi.unstubAllGlobals());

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
