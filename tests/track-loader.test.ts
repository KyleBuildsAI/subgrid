import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyseMono, ANALYSIS_SAMPLE_RATE } from '../src/audio/analysis-core';
import { analyseInWorker, decodeToMono } from '../src/audio/analyze-track';
import { songGain } from '../src/dj/loudness';
import type { Track } from '../src/app/operator';
import type { Platform } from '../src/app/platform';
import { TrackCache, type AnalysisStore } from '../src/app/track-cache';
import { TrackLoader } from '../src/app/track-loader';

vi.mock('../src/audio/analyze-track', () => ({
  analyseInWorker: vi.fn(),
  decodeToMono: vi.fn(async () => new Float32Array(100)),
}));
vi.mock('../src/dj/loudness', () => ({ songGain: vi.fn(() => 0.75) }));

const sample = analyseMono(new Float32Array(ANALYSIS_SAMPLE_RATE * 2), ANALYSIS_SAMPLE_RATE);
const current = () => true;
function setup() {
  const track: Track = { id: 1, name: 'one', duration: 90, error: null, meta: null, bpm: null,
    source: { kind: 'path', path: 'one.wav' } };
  const files = new Map<string, unknown>();
  const store: AnalysisStore = {
    read: vi.fn(async path => structuredClone(files.get(path))),
    write: vi.fn(async (path, entry) => { files.set(path, structuredClone(entry)); }),
  };
  let key = 'version-1';
  const release = vi.fn();
  const platform = {
    readBytes: vi.fn(async () => new ArrayBuffer(24)),
    audioStream: vi.fn(async () => ({ url: 'app://subgrid/audio/valid', release })),
    trackVersion: vi.fn(async () => ({ key, size: 24 })),
  } as unknown as Platform;
  const make = () => new TrackLoader(platform, new TrackCache(store));
  const channel = new Float32Array(5);
  const ctx = {
    sampleRate: 48000,
    decodeAudioData: vi.fn(async () => ({ sampleRate: 48000, getChannelData: () => channel, numberOfChannels: 2 })),
  } as unknown as AudioContext;
  const engine = { load: vi.fn(async (_url: string) => {}) };
  return { track, store, files, platform, release, engine, make, loader: make(), ctx, edit: () => { key = 'version-2'; } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(analyseInWorker).mockResolvedValue(sample);
});
afterEach(() => vi.useRealTimers());

describe('track preparation', () => {
  it('reuses typed arrays and level across sessions, then invalidates a same-size edit', async () => {
    const { loader, track, ctx, make, edit } = setup();
    const first = await loader.prepare(track, ctx, current);
    await first!.ready;
    const another = make();
    const repeat = await another.prepare(track, ctx, current);
    expect(repeat?.analysis?.wavePeak).toBeInstanceOf(Float32Array);
    expect(repeat?.analysis?.wavePeak).toEqual(sample.wavePeak);
    expect(repeat?.gain).toBe(0.75);
    expect(songGain).toHaveBeenCalledOnce();
    expect(analyseInWorker).toHaveBeenCalledOnce();
    edit();
    await (await another.prepare(track, ctx, current))!.ready;
    expect(songGain).toHaveBeenCalledTimes(2);
    expect(analyseInWorker).toHaveBeenCalledTimes(2);
  });

  it('drops the previous regular player analysis when entering DJ after a file edit', async () => {
    const { track, loader, ctx, edit } = setup();
    const old = await loader.regular(track, current);
    edit();
    const updated = { ...sample, bpm: 145 };
    vi.mocked(analyseInWorker).mockResolvedValueOnce(updated);
    const prepared = await loader.prepare(track, ctx, current, old);
    expect(await prepared!.ready).toBe(updated);
    expect(analyseInWorker).toHaveBeenCalledTimes(2);
  });

  it('falls back to fresh analysis for corrupt, unavailable and full storage', async () => {
    const { store, track, loader, make } = setup();
    vi.mocked(store.read).mockResolvedValueOnce({ version: '1:version-1', analysis: { ...sample, waveHigh: [] } })
      .mockRejectedValueOnce(new Error('no storage'));
    vi.mocked(store.write).mockRejectedValue(new Error('storage full'));
    expect(await loader.regular(track, current)).toEqual(sample);
    expect(await make().regular(track, current)).toEqual(sample);
    expect(analyseInWorker).toHaveBeenCalledTimes(2);
  });

  it('continues with fresh audio when the cache never responds', async () => {
    vi.useFakeTimers();
    const { track, loader, store, ctx } = setup();
    vi.mocked(store.read).mockReturnValueOnce(new Promise(() => {}));
    const loading = loader.prepare(track, ctx, current);
    await vi.advanceTimersByTimeAsync(510);
    expect((await loading)?.gain).toBe(0.75);
  });

  it('never associates changed bytes with the previous file version', async () => {
    const { track, loader, platform, ctx, edit, store } = setup();
    vi.mocked(platform.readBytes).mockImplementationOnce(async () => {
      edit();
      return new ArrayBuffer(2);
    });
    await expect(loader.prepare(track, ctx, current)).rejects.toThrow('Track changed');
    expect(store.write).not.toHaveBeenCalled();
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
  });

  it('starts the deck with a safe gain even when analysis is stalled or fails', async () => {
    const { loader, ctx, track } = setup();
    let reject!: (reason: Error) => void;
    vi.mocked(analyseInWorker).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const prepared = await loader.prepare(track, ctx, current);
    expect(prepared?.analysis).toBeNull();
    expect(prepared?.gain).toBe(0.75);
    reject(new Error('worker stopped'));
    expect(await prepared?.ready).toBeNull();
    expect(await loader.regular(track, current)).toEqual(sample);
  });

  it('reuses regular analysis on a DJ deck and remeasures gain at a new output rate', async () => {
    const { loader, track, ctx, make } = setup();
    await loader.regular(track, current);
    await loader.prepare(track, ctx, current);
    const otherRate = { ...ctx, sampleRate: 44100, decodeAudioData: async () => ({
      sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(3),
    }) } as unknown as AudioContext;
    await make().prepare(track, otherRate, current);
    expect(decodeToMono).toHaveBeenCalledOnce();
    expect(songGain).toHaveBeenCalledTimes(2);
  });

  it('shares the same version across duplicate queue rows, including in-flight analysis', async () => {
    const { loader, track } = setup();
    const results = await Promise.all([loader.regular(track, current), loader.regular({ ...track, id: 2 }, current)]);
    expect(results).toEqual([sample, sample]);
    expect(analyseInWorker).toHaveBeenCalledOnce();
  });

  it('limits preloading to the last prediction and consumes a DJ buffer exactly once', async () => {
    vi.useFakeTimers();
    const { loader, track, ctx, platform } = setup();
    loader.preload({ ...track, id: 2 }, ctx);
    loader.preload(track, ctx);
    await vi.advanceTimersByTimeAsync(600);
    expect(platform.readBytes).toHaveBeenCalledOnce();
    await loader.prepare(track, ctx, current);
    expect(ctx.decodeAudioData).toHaveBeenCalledOnce();
    await loader.prepare(track, ctx, current);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(2);
    expect(songGain).toHaveBeenCalledOnce();
  });

  it('keeps all 54 short clips ready for random selections without rereading or decoding them', async () => {
    vi.useFakeTimers();
    const { track, platform, loader, ctx, engine } = setup();
    const queue: Track[] = Array.from({ length: 54 }, (_, id) => ({
      ...track, id, duration: 12.8, source: { kind: 'path', path: id + '.wav' },
    }));
    vi.mocked(platform.trackVersion!).mockImplementation(async source => ({
      key: source.kind === 'path' ? source.path : 'other', size: 3_386_924,
    }));
    loader.preload(queue);
    await vi.advanceTimersByTimeAsync(1000);
    expect(platform.readBytes).toHaveBeenCalledTimes(54);
    for (const index of [43, 14, 31, 43]) {
      const result = await loader.openPlayback(queue[index], engine);
      expect(result.url).toMatch(/^blob:/);
      URL.revokeObjectURL(result.url);
      loader.preload(queue.slice(index).concat(queue.slice(0, index)));
    }
    expect(platform.audioStream).not.toHaveBeenCalled();
    expect(platform.readBytes).toHaveBeenCalledTimes(54);
    loader.preload(queue, ctx);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(54);
    for (const index of [40, 1, 53]) expect(await loader.prepare(queue[index], ctx, current)).toBeDefined();
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(54);
    await loader.prepare(queue[40], ctx, current);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(55);
  });

  it('evicts lower priority buffers to fit the DJ memory budget and drops removed rows', async () => {
    vi.useFakeTimers();
    const { track, platform, loader, ctx } = setup();
    const queue: Track[] = Array.from({ length: 5 }, (_, id) => ({
      ...track, id, duration: 260, source: { kind: 'path', path: id + '.wav' },
    }));
    vi.mocked(platform.trackVersion!).mockImplementation(async source => ({
      key: source.kind === 'path' ? source.path : '', size: 12000,
    }));
    loader.preload(queue, ctx);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(3);
    loader.preload([queue[4], ...queue], ctx);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(4);
    await loader.prepare(queue[4], ctx, current);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(4);
    loader.preload([queue[1]], ctx);
    await loader.prepare(queue[0], ctx, current);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(5);
  });

  it('keeps warming past an unreadable file and discards the pool when the queue is cleared', async () => {
    vi.useFakeTimers();
    const { loader, platform, track } = setup();
    const other: Track = { ...track, id: 4, source: { kind: 'path', path: 'other.wav' } };
    vi.mocked(platform.readBytes).mockRejectedValueOnce(new Error('unplugged'));
    loader.preload([track, other]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await loader.takeBlob(track)).toBeUndefined();
    expect(await loader.takeBlob(other)).toBeInstanceOf(Blob);
    loader.cancelPreload();
    expect(await loader.takeBlob(other)).toBeUndefined();
  });

  it('never preloads unknown lengths, large files or long mixes', async () => {
    vi.useFakeTimers();
    const { loader, track, platform, ctx } = setup();
    for (const duration of [null, 0, 1190, 3600]) {
      loader.preload({ ...track, duration }, ctx);
      await vi.advanceTimersByTimeAsync(600);
    }
    vi.mocked(platform.trackVersion!).mockResolvedValue({ key: 'big', size: 300_000_000 });
    loader.preload(track);
    await vi.advanceTimersByTimeAsync(600);
    expect(platform.readBytes).not.toHaveBeenCalled();
  });

  it('ignores a stale prefetched file on selection and cancels superseded reads', async () => {
    vi.useFakeTimers();
    const { loader, track, edit, platform } = setup();
    loader.preload(track);
    await vi.advanceTimersByTimeAsync(600);
    expect(platform.readBytes).toHaveBeenCalledOnce();
    edit();
    expect(await loader.takeBlob(track)).toBeUndefined();
    loader.preload(track);
    loader.cancelPreload();
    await vi.advanceTimersByTimeAsync(600);
    expect(platform.readBytes).toHaveBeenCalledOnce();
  });
});

describe('regular transport', () => {
  it('streams without a full read and retains the grant until release', async () => {
    const { loader, track, engine, platform, release } = setup();
    await loader.openPlayback(track, engine);
    expect(platform.readBytes).not.toHaveBeenCalled();
    expect(engine.load).toHaveBeenCalledWith('app://subgrid/audio/valid');
    expect(release).not.toHaveBeenCalled();
    loader.releasePlayback();
    loader.releasePlayback();
    expect(release).toHaveBeenCalledOnce();
  });

  it('falls back once when streaming fails, reusing the same bytes for analysis', async () => {
    const { loader, track, engine, platform, release } = setup();
    engine.load.mockRejectedValueOnce(new Error('stream unavailable'));
    const result = await loader.openPlayback(track, engine);
    expect(result.url).toMatch(/^blob:/);
    URL.revokeObjectURL(result.url);
    expect(release).toHaveBeenCalledOnce();
    await loader.regular(track, current, result.bytes);
    expect(platform.readBytes).toHaveBeenCalledOnce();
  });

  it('revokes a late stream without disturbing the latest selection', async () => {
    const { loader, track, engine, platform, release } = setup();
    let finish!: () => void;
    vi.mocked(platform.audioStream!).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ url: 'app://subgrid/audio/old', release });
    }));
    const old = loader.openPlayback(track, engine);
    await Promise.resolve();
    await loader.openPlayback({ ...track, id: 2 }, engine);
    finish();
    await expect(old).rejects.toThrow('selection changed');
    expect(release).toHaveBeenCalledOnce();
    expect(engine.load).toHaveBeenCalledOnce();
  });
});
