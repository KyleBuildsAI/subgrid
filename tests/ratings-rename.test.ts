import { mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerUpdateIpc } from '../electron/updater.mjs';
import { waitForRatings, writeRating } from '../electron/ratings.mjs';

// A real Windows file lock is timing-dependent. Keep real file I/O around the failure under test.
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>();
  return { ...files, open: vi.fn(files.open), rename: vi.fn(files.rename) };
});

const name = 'SUBGRID ratings.md';
const rating = { stars: 5, note: 'Finale', bpm: 140 };
let folder: string;
let file: string;
let song: string;

beforeEach(async () => {
  folder = await mkdtemp(path.resolve('tests', 'ratings-rename-'));
  file = path.join(folder, name);
  song = path.join(folder, 'track.flac');
  await writeFile(file, 'Owner notes');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(open).mockReset();
  vi.mocked(rename).mockReset();
  await rm(folder, { recursive: true });
});

it('stops before rename when flushing the temporary file fails', async () => {
  const files = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const handle = await files.open(...args);
    vi.spyOn(handle, 'sync').mockRejectedValue(new Error('Flush failed'));
    return handle;
  });
  await expect(writeRating(folder, song, rating)).rejects.toThrow('Flush failed');
  expect(rename).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe('Owner notes');
  expect(await readdir(folder)).toEqual([name]);
});

it('waits for the page and the last queued write before shutdown', async () => {
  let release!: () => void;
  const page = new Promise<void>((resolve) => { release = resolve; });
  const done = vi.fn();
  const waiting = waitForRatings(page).then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  const first = writeRating(folder, song, rating);
  const second = writeRating(folder, song, { note: 'Last' });
  release();
  await waiting;
  expect(rename).toHaveBeenCalledTimes(2);
  expect(await readFile(file, 'utf8')).toContain('Last');
  await Promise.all([first, second]);
});

it('bounds the whole shutdown wait at three seconds', async () => {
  vi.useFakeTimers();
  const done = vi.fn();
  const waiting = waitForRatings(new Promise<void>(() => {})).then(done);
  await vi.advanceTimersByTimeAsync(2999);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await waiting;
  expect(done).toHaveBeenCalledWith(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('delays update installation until the shell finishes saving ratings', async () => {
  let release!: () => void;
  const saving = new Promise<void>((resolve) => { release = resolve; });
  const install = vi.fn();
  let restart!: (event: { sender: string }) => Promise<void>;
  const options = {
    ipcMain: { handle(channel: string, handler: typeof restart) { if (channel === 'update:install') restart = handler; } },
    updater: { status: { phase: 'ready' }, install } as unknown as Parameters<typeof registerUpdateIpc>[0]['updater'],
    isMain: (sender: unknown) => sender === 'main',
    beforeInstall: () => saving,
  };
  registerUpdateIpc(options);
  const requested = restart({ sender: 'main' });
  expect(install).not.toHaveBeenCalled();
  release();
  await requested;
  expect(install).toHaveBeenCalledOnce();
});

it('retries a locked file using the same temporary file in the chosen folder', async () => {
  vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('Locked'), { code: 'EBUSY' }));
  await writeRating(folder, song, rating);
  const calls = vi.mocked(rename).mock.calls;
  expect(calls).toHaveLength(2);
  const temp = String(calls[0][0]);
  expect(temp).not.toBe(file);
  expect(path.dirname(temp)).toBe(folder);
  expect(calls).toEqual([[temp, file], [temp, file]]);
  expect(await readdir(folder)).toEqual([name]);
  expect(await readFile(file, 'utf8')).toContain('Finale');
});

it('leaves the original intact, removes the temporary file and reports a persistent lock', async () => {
  vi.mocked(rename).mockRejectedValue(Object.assign(new Error('Permission denied'), { code: 'EPERM' }));
  await expect(writeRating(folder, song, rating)).rejects.toThrow('write-protected or open in another program');
  expect(rename).toHaveBeenCalledTimes(5);
  expect(await readdir(folder)).toEqual([name]);
  expect(await readFile(file, 'utf8')).toBe('Owner notes');
});
