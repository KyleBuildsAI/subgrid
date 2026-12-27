import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expandPaths, expandTracks, ratingsFolder, validateRating } from '../electron/file-scan.mjs';

describe('folders for song ratings', () => {
  let folder: string;
  let set: string;
  let song: string;
  const rating = { stars: 5, note: 'Good intro', bpm: 128 };

  beforeAll(async () => {
    folder = await mkdtemp(path.resolve('tests', 'ratings-paths-'));
    set = path.join(folder, 'Set');
    song = path.join(set, 'Intro.FLAC');
    await mkdir(set);
    await writeFile(song, '');
    await writeFile(path.join(set, 'cover.jpg'), '');
  });
  afterAll(async () => { await rm(folder, { recursive: true }); });

  it('uses the folder the owner opened, even when a track is also added alone', async () => {
    expect(await expandTracks([folder, set, song])).toEqual([
      { path: song, folder },
      { path: song, folder: set },
      { path: song },
    ]);
    expect(await expandPaths([folder, set, song])).toEqual([song, song, song]);
  });

  it('needs an existing directory for both reads and writes', async () => {
    expect(await ratingsFolder(folder + path.sep)).toBe(folder);
    for (const invalid of [null, '', '.', song, path.join(folder, 'missing'), set + '/..']) {
      await expect(ratingsFolder(invalid)).rejects.toThrow(/folder/i);
    }
  });

  it('accepts a nested track and normalises its path', () => {
    expect(validateRating(folder, set + '/./Intro.FLAC', rating)).toEqual({ track: song, rating });
    const clear = { stars: 0, note: '', bpm: null };
    expect(validateRating(set, song, clear)).toEqual({ track: song, rating: clear });
    expect(validateRating(folder, song, { ...rating, note: 'a'.repeat(10_000) }).rating.note).toHaveLength(10_000);
  });

  it('checks only supplied fields and leaves omitted fields absent', () => {
    for (const changes of [{ stars: 0 }, { note: '' }, { bpm: 132.5 }, { note: 'Quiet', bpm: null }]) {
      expect(validateRating(folder, song, changes).rating).toStrictEqual(changes);
    }
    expect(() => validateRating(folder, song, { stars: 1.5 })).toThrow(/star/i);
    expect(() => validateRating(folder, song, { note: null })).toThrow(/note/i);
    expect(() => validateRating(folder, song, { bpm: Infinity })).toThrow(/BPM/);
    expect(() => validateRating(folder, song, {})).toThrow();
  });

  it('rejects traversal, siblings with a common prefix, another drive and non-audio files', () => {
    const parent = path.join(folder, 'set.mp3');
    expect(() => validateRating(path.join(parent, 'tracks'), parent, rating)).toThrow(/audio/i);
    const otherDrive = folder.toLowerCase().startsWith('d:') ? 'C:/track.mp3' : 'D:/track.mp3';
    for (const invalid of [null, 42, 'track.mp3', set + '/../track.mp3', set + '/..\\Set\\track.mp3', folder + '-other/track.mp3',
      path.resolve(folder, '..', 'track.wav'), otherDrive, path.join(set, 'cover.jpg'), song + '\0.wav']) {
      expect(() => validateRating(folder, invalid, rating)).toThrow(/audio/i);
    }
  });

  it('only accepts whole stars and a note of up to 10000 characters', () => {
    for (const stars of [-1, 6, 2.5, NaN, '3', null]) {
      expect(() => validateRating(folder, song, { ...rating, stars })).toThrow(/star/i);
    }
    for (const note of ['a'.repeat(10_001), 123, null, undefined]) {
      expect(() => validateRating(folder, song, { ...rating, note })).toThrow(/note/i);
    }
    expect(() => validateRating(folder, song, null)).toThrow(/star/i);
    expect(() => validateRating(folder, song, { ...rating, bpm: '120|beat' })).toThrow(/BPM/i);
  });
});
