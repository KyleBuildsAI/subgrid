import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { it, expect, vi } from 'vitest';
import { readRatings, writeRating } from '../electron/ratings.mjs';
import { sourceName, sourceFileName } from '../src/app/platform';
import { Ratings } from '../src/app/ratings';

const song = (file: string) => ({ kind: 'path' as const, path: '/Sets/' + file });
const loud = { bpm: 170, stars: 5, note: 'fast' };
const calm = { bpm: 90, stars: 3, note: 'slow' };

it('keeps Unix case and literal backslashes separate when displaying song and folder ratings', async () => {
  const rows = { 'Mix.wav': loud, 'mix.wav': calm, 'B\\mix.wav': loud, 'B/mix.wav': calm };
  const read = vi.fn(async () => rows);
  const store = new Ratings({ readRatings: read, writeRating: vi.fn() }, vi.fn(), vi.fn());
  const sources = Object.keys(rows).map((name) => ({ ...song(name), folder: '/Sets' }));
  await store.load(sources);
  expect(sources.map(source => store.get(source))).toEqual(Object.values(rows));
  expect(store.get({ kind: 'path', path: '/sets/mix.wav' })).toBeUndefined();
  expect(sourceName(song('B\\mix.wav'))).toBe('B\\mix');
  expect(sourceFileName(song('B\\mix.wav'))).toBe('B\\mix.wav');
  await store.load([song('B\\mix.wav')]);
  expect(read).toHaveBeenCalledTimes(1);
});

it('stores case-sensitive ratings independently and edits only the specified row', async () => {
  const folder = await mkdtemp(path.resolve('tests', 'case-test-'));
  try {
    await writeRating(folder, 'Mix.wav', loud, true);
    await writeRating(folder, 'mix.wav', calm, true);
    expect(await readRatings(folder, true)).toEqual({ 'Mix.wav': loud, 'mix.wav': calm });
    await writeRating(folder, 'mix.wav', { stars: 0, bpm: null, note: '' }, true);
    expect(await readRatings(folder, true)).toEqual({ 'Mix.wav': loud });
  } finally {
    await rm(folder, { recursive: true });
  }
});

it.runIf(process.platform !== 'win32')('keeps distinct Unix paths and preserves permissions during atomic saves', async () => {
  const folder = await mkdtemp(path.resolve('tests', 'unix-test-'));
  const file = path.join(folder, 'SUBGRID ratings.md');
  try {
    await writeFile(file, 'Set notes\n', { mode: 0o600 });
    await writeRating(folder, 'House\\a.mp3', loud);
    await writeRating(folder, 'House/a.mp3', calm);
    expect(await readRatings(folder)).toEqual({ 'House\\a.mp3': loud, 'House/a.mp3': calm });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const before = await readFile(file, 'utf8');
    await chmod(file, 0o444);
    await expect(writeRating(folder, 'House/a.mp3', loud)).rejects.toThrow(/write-protected/);
    expect(await readFile(file, 'utf8')).toBe(before);
  } finally {
    await rm(folder, { recursive: true });
  }
});
