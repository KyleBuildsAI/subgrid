import { describe, expect, it, vi } from 'vitest';
import type { Rating } from '../electron/ratings.mjs';
import { Ratings } from '../src/app/ratings';

const intro = { kind: 'path', path: 'D:\\Set\\Warmup\\Intro.flac', folder: 'D:\\Set' } as const;
const encore = { ...intro, path: 'd:/set/End/Intro.flac', folder: 'd:/set/' };
const browserTrack = { kind: 'url', url: 'demo.mp3' } as const;
const saved = { stars: 4, note: 'Drop', bpm: 174 };

function setup() {
  const readRatings = vi.fn(async (_folder: string): Promise<Record<string, Rating>> => ({ 'warmup/INTRO.flac': saved }));
  const writeRating = vi.fn(async (_folder: string, _track: string, changes: Partial<Rating>) => ({ ...saved, ...changes }));
  const changed = vi.fn();
  const report = vi.fn();
  const store = new Ratings({ readRatings, writeRating }, changed, report);
  return { store, readRatings, writeRating, changed, report };
}

describe('ratings on the page', () => {
  it('loads only requested folders, once each, and distinguishes same-named tracks', async () => {
    const { store, readRatings } = setup();
    expect(store.get(intro)).toBeUndefined();
    expect(readRatings).not.toHaveBeenCalled();
    await Promise.all([store.load([intro, encore, browserTrack]), store.load([intro])]);
    expect(readRatings.mock.calls).toEqual([['D:\\Set']]);
    expect(store.get(browserTrack)).toBeUndefined();
    expect(store.get(intro)).toEqual(saved);
    expect(store.get(encore)).toMatchObject({ stars: 0, note: '' });
    readRatings.mockResolvedValueOnce({ 'End/Intro.flac': saved });
    await store.load([intro, encore], true);
    expect(readRatings).toHaveBeenCalledTimes(2);
    expect(store.get(intro)).toMatchObject({ stars: 0, note: '' });
    expect(store.get(encore)).toEqual(saved);
  });

  it('uses the parent of a single file, including drive roots and POSIX paths', async () => {
    const { store, readRatings } = setup();
    const paths = ['D:\\Music\\One.mp3', 'E:\\Two.mp3', '/music/Three.mp3', '/Four.mp3'];
    await store.load(paths.map((path) => ({ kind: 'path', path })));
    expect(readRatings.mock.calls.map(([folder]) => folder)).toEqual(['D:\\Music', 'E:\\', '/music', '/']);
  });

  it('sends only the edit and displays the merged row returned by the file', async () => {
    const { store, writeRating, changed } = setup();
    await store.load([intro]);
    const ownerNote = { stars: 1, note: 'Updated on disk', bpm: 138 };
    writeRating.mockResolvedValueOnce(ownerNote);
    await store.set(intro, { stars: 1 }, saved.bpm);
    expect(writeRating.mock.calls[0][2]).toStrictEqual({ stars: 1 });
    expect(store.get(intro)).toEqual(ownerNote);
    expect(changed).toHaveBeenCalledTimes(2);
    const ownerStars = { stars: 5, note: 'New note', bpm: null };
    writeRating.mockResolvedValueOnce(ownerStars);
    await store.set(intro, { note: ' New note ' }, null);
    expect(writeRating.mock.calls[1][2]).toStrictEqual({ note: 'New note' });
    expect(store.get(intro)).toEqual(ownerStars);
  });

  it('omits unusable tempo estimates from edits', async () => {
    const { store, writeRating } = setup();
    await store.load([intro]);
    for (const bpm of [0, -1, NaN, Infinity]) {
      await store.set(intro, { note: 'Check tempo' }, bpm);
      expect(writeRating).toHaveBeenLastCalledWith(intro.folder, intro.path, { note: 'Check tempo' });
    }
  });

  it('applies edits immediately without losing the other field, and retains a rejected write until the next save succeeds', async () => {
    const { store, writeRating, changed, report } = setup();
    await store.load([intro]);
    writeRating.mockRejectedValueOnce(new Error('Folder is read-only.'));
    const writing = store.set(intro, { note: '1:23 breakdown' }, 172);
    expect(store.get(intro)).toEqual({ stars: 4, note: '1:23 breakdown', bpm: 172 });
    expect(changed).toHaveBeenCalledWith(intro);
    await writing;
    expect(writeRating).toHaveBeenCalledWith(intro.folder, intro.path, { note: '1:23 breakdown', bpm: 172 });
    expect(store.get(intro)).toEqual({ stars: 4, note: '1:23 breakdown', bpm: 172, saveError: expect.stringContaining('Folder is read-only.') });
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Folder is read-only.'));
    await store.set(intro, { stars: 0 }, null);
    expect(writeRating).toHaveBeenLastCalledWith(intro.folder, intro.path, { stars: 0, note: '1:23 breakdown', bpm: 172 });
    expect(store.get(intro)).toEqual({ stars: 0, note: '1:23 breakdown', bpm: 172 });
    await store.set(browserTrack, { stars: 4 }, null);
    expect(writeRating).toHaveBeenCalledTimes(2);
  });

  it('keeps the latest click visible through overlapping saves and retries only the newest failed value', async () => {
    const { store, writeRating, report } = setup();
    await store.load([intro]);
    writeRating.mockResolvedValueOnce({ ...saved, stars: 1 }).mockRejectedValueOnce(new Error('Locked')).mockRejectedValueOnce(new Error('Locked'));
    const first = store.set(intro, { stars: 1 }, null);
    const second = store.set(intro, { stars: 2 }, null);
    const third = store.set(intro, { stars: 3 }, null);
    await first;
    expect(store.get(intro)?.stars).toBe(3);
    await Promise.all([second, third]);
    expect(store.get(intro)).toMatchObject({ stars: 3, saveError: expect.stringContaining('Locked') });
    expect(report).toHaveBeenCalledTimes(2);
    await store.load([intro], true);
    expect(writeRating).toHaveBeenLastCalledWith(intro.folder, intro.path, { stars: 3 });
    expect(store.get(intro)).toEqual({ ...saved, stars: 3 });
  });

  it('keeps a failed note over a refresh, retries quietly and clears the error after success', async () => {
    const { store, writeRating, readRatings, report } = setup();
    await store.load([intro]);
    writeRating.mockRejectedValueOnce(new Error('Locked')).mockRejectedValueOnce(new Error('Still locked'));
    await store.set(intro, { note: 'Mix here' }, null);
    readRatings.mockResolvedValueOnce({ 'Warmup/Intro.flac': { ...saved, stars: 2 } });
    await store.load([intro, encore], true);
    expect(writeRating).toHaveBeenCalledTimes(2);
    expect(store.get(intro)).toMatchObject({ stars: 2, note: 'Mix here', saveError: expect.stringContaining('Still locked') });
    expect(report).toHaveBeenCalledTimes(1);
    await store.load([intro], true);
    expect(store.get(intro)).toEqual({ ...saved, note: 'Mix here' });
    expect(writeRating).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('still retries a failed write when a focus read also fails without repeating the toast', async () => {
    const { store, writeRating, readRatings, report } = setup();
    await store.load([intro]);
    writeRating.mockRejectedValue(new Error('Access denied'));
    await store.set(intro, { note: 'Retain' }, null);
    readRatings.mockRejectedValue(new Error('Access denied'));
    await store.load([intro], true);
    await store.load([intro], true);
    expect(writeRating).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(1);
    expect(store.get(intro)).toMatchObject({ note: 'Retain', saveError: expect.stringContaining('Access denied') });
  });

  it('retries the original track on edits in its folder only, and refreshes its row', async () => {
    const { store, writeRating, report, changed } = setup();
    const other = { ...intro, folder: 'D:/Other', path: 'D:/Other/song.wav' };
    await store.load([intro, encore, other]);
    writeRating.mockRejectedValueOnce(new Error('Locked'));
    await store.set(intro, { note: 'Draft' }, null);
    await store.set(other, { stars: 2 }, null);
    expect(writeRating).toHaveBeenCalledTimes(2);
    changed.mockClear();
    await store.set(encore, { stars: 2 }, null);
    expect(writeRating).toHaveBeenCalledTimes(4);
    expect(writeRating.mock.calls.filter(([, path]) => path === intro.path)).toEqual([
      [intro.folder, intro.path, { note: 'Draft' }], [intro.folder, intro.path, { note: 'Draft' }],
    ]);
    expect(changed).toHaveBeenCalledWith(intro);
    expect(store.get(intro)).toEqual({ ...saved, note: 'Draft' });
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('keeps an oversized handwritten note out of a star edit', async () => {
    const { store, readRatings, writeRating } = setup();
    const long = { ...saved, note: 'x'.repeat(12_000) };
    readRatings.mockResolvedValueOnce({ 'Warmup/Intro.flac': long });
    writeRating.mockResolvedValueOnce({ ...long, stars: 5 });
    await store.load([intro]);
    await store.set(intro, { stars: 5 }, null);
    expect(writeRating).toHaveBeenCalledExactlyOnceWith(intro.folder, intro.path, { stars: 5 });
    expect(store.get(intro)?.note).toBe(long.note);
  });

  it('waits for edits queued behind a running save before telling the shell to close', async () => {
    const { store, writeRating } = setup();
    await store.load([intro]);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    writeRating.mockImplementationOnce(async () => { await blocked; return saved; });
    const first = store.set(intro, { stars: 4 }, null);
    const last = store.set(intro, { note: 'Last edit' }, null);
    const finished = vi.fn();
    const closing = store.flush().then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    release();
    await closing;
    expect(store.get(intro)).toEqual({ ...saved, note: 'Last edit' });
    expect(writeRating).toHaveBeenCalledTimes(2);
    await Promise.all([first, last]);
  });

  it('includes a later edit queued while the shell is already waiting for the page', async () => {
    const { readRatings, writeRating } = setup();
    let flush!: () => Promise<void>;
    const store = new Ratings({
      readRatings, writeRating,
      onRatingsFlush: (callback) => { flush = callback; },
    }, vi.fn(), vi.fn());
    await store.load([intro]);
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    writeRating.mockImplementationOnce(async () => { await blocked; return saved; });
    writeRating.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      order.push('last write');
      return { ...saved, note: 'Last' };
    });
    const first = store.set(intro, { stars: 4 }, null);
    const closing = flush().then(() => order.push('close'));
    const last = store.set(intro, { note: 'Last' }, null);
    release();
    await Promise.all([first, last, closing]);
    expect(order).toEqual(['last write', 'close']);
  });

  it('keeps edits made while a focus refresh was reading, and reports read failures without erasing the cache', async () => {
    const { store, readRatings, report } = setup();
    await store.load([intro]);
    const refresh = store.load([intro], true);
    const writing = store.set(intro, { stars: 5 }, 174);
    await Promise.all([refresh, writing]);
    expect(store.get(intro)?.stars).toBe(5);
    readRatings.mockRejectedValueOnce(new Error('No access'));
    await store.load([intro], true);
    expect(store.get(intro)?.stars).toBe(5);
    expect(report).toHaveBeenCalledWith(expect.stringContaining('No access'));
  });

  it('keeps a queued focus refresh attached when the very first read fails', async () => {
    const { store, readRatings, report } = setup();
    readRatings.mockRejectedValueOnce(new Error('File locked'));
    await Promise.all([store.load([intro]), store.load([intro], true)]);
    expect(report).toHaveBeenCalledOnce();
    expect(store.get(intro)).toEqual(saved);
  });

  it('retries a failed refresh before changing stars so a hand-edited note survives', async () => {
    const { store, readRatings, writeRating } = setup();
    await store.load([intro]);
    const updated = { ...saved, note: 'New intro' };
    readRatings.mockRejectedValueOnce(new Error('File locked')).mockResolvedValueOnce({ 'Warmup/Intro.flac': updated });
    await store.load([intro], true);
    writeRating.mockResolvedValueOnce({ ...updated, stars: 5 });
    await store.set(intro, { stars: 5 }, null);
    expect(readRatings).toHaveBeenCalledTimes(3);
    expect(writeRating).toHaveBeenCalledWith(intro.folder, intro.path, { stars: 5 });
    expect(store.get(intro)).toEqual({ ...updated, stars: 5 });
  });

  it('clears a blank note in the queue just as it does on disk', async () => {
    const { store, writeRating } = setup();
    await store.load([intro]);
    await store.set(intro, { note: '  ' }, null);
    expect(store.get(intro)?.note).toBe('');
    expect(writeRating).toHaveBeenCalledWith(intro.folder, intro.path, { note: '' });
  });

  it('retries a rejected note together with the next queued star click', async () => {
    const { store, writeRating } = setup();
    await store.load([intro]);
    writeRating.mockRejectedValueOnce(new Error('Locked'));
    await Promise.all([store.set(intro, { note: 'Draft' }, 164), store.set(intro, { stars: 5 }, null)]);
    expect(store.get(intro)).toEqual({ ...saved, stars: 5, note: 'Draft', bpm: 164 });
    expect(writeRating).toHaveBeenLastCalledWith(intro.folder, intro.path, { stars: 5, note: 'Draft', bpm: 164 });
  });
});
