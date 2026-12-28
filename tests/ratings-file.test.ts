import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseRatings, readRatings, updateRatings, writeRating } from '../electron/ratings.mjs';

const today = '2026-12-26';
const rated = { stars: 4, note: '1:34 drop', bpm: 142.5 };
const clear = { stars: 0, note: '', bpm: null };
const header = '| Stars | Track | BPM | Note | Rated |\n| --- | --- | --- | --- | --- |\n';

describe('the ratings table', () => {
  it('continues across empty lines only up to the footer and preserves the gaps on insert', () => {
    const first = '| 3 | first.wav | | warm | old |\r\n';
    const gap = '\r\n \t\r\n';
    const last = '| 2 | last.wav | | cool | old |\r\n';
    const footer = gap + 'Owner notes\r\n| 4 | extra.wav | | separate | old |\r\n';
    const original = header + first + gap + last + footer;
    expect(Object.keys(parseRatings(original))).toEqual(['first.wav', 'last.wav']);
    expect(updateRatings(original, 'Set', 'last.wav', { note: 'new' }, today)).toBe(
      header + first + gap + last.replace('cool', 'new').replace('old', today) + footer);
    expect(updateRatings(original, 'Set', 'next.wav', { stars: 1 }, today)).toBe(
      header + first + gap + last + '| 1 | next.wav |  |  | 2026-12-26 |\r\n' + footer);
  });

  it('reads whole star ratings in plain text and symbols only when the whole cell matches', () => {
    const examples: [string, number][] = [
      ['4', 4], ['4/5', 4], ['★★★★', 4], ['★★★★☆', 4], ['4 stars', 4],
      ['1 star', 1], ['★★☆☆☆', 2], ['5/5', 5], ['★★★★★', 5],
      ['4.0', 0], ['+4', 0], ['4/10', 0], ['6 stars', 0], ['★★★★★★', 0],
      ['★☆★☆☆', 0], ['★★★★☆ ok', 0], ['about 4 stars', 0], ['4 stars later', 0],
    ];
    for (const [cell, stars] of examples) {
      expect(parseRatings(header + '| ' + cell + ' | a.wav | | | |')['a.wav'].stars, cell).toBe(stars);
    }
  });

  it('changes only the requested cells and date in a handwritten row', () => {
    const row = '  |  ★★★★☆  | A.wav  |  by ear |  left \\| right   | yesterday |  \r\n';
    const original = header + row;
    const starred = updateRatings(original, 'Set', 'a.wav', { stars: 2 }, today);
    expect(starred).toBe(original.replace('  ★★★★☆  ', ' 2 ').replace('yesterday', today));
    const noted = updateRatings(original, 'Set', 'a.wav', { note: 'new', bpm: null }, today);
    expect(noted).toBe(original.replace('  left \\| right   ', ' new ').replace('yesterday', today));
    expect(updateRatings(noted, 'Set', 'a.wav', { bpm: 130 }, today)).toBe(noted.replace('  by ear ', ' 130 '));
    const plain = header + '4 stars | A.wav |  0130.00  | old | yesterday';
    expect(updateRatings(plain, 'Set', 'a.wav', { note: 'new' }, today)).toBe(plain.replace('old', 'new').replace('yesterday', today));
  });

  it('keeps empty edge cells in hand-written rows without outer bars', () => {
    const first = header + '3 | song.wav | 120 | keep | old';
    const cleared = updateRatings(first, 'Set', 'song.wav', { stars: 0 }, today);
    expect(parseRatings(cleared)['song.wav']).toEqual({ stars: 0, note: 'keep', bpm: 120 });
    const last = 'Stars | Track | BPM | Rated | Note\n-|-|-|-|-\n3 | song.wav | 120 | old | draft';
    const erased = updateRatings(last, 'Set', 'song.wav', { note: '' }, today);
    expect(parseRatings(erased)['song.wav']).toEqual({ stars: 3, note: '', bpm: 120 });
  });

  it('keeps unrecognised stars even after the note is cleared, until a star is clicked', () => {
    const original = header + '|  try again?  | a.wav | 140 | draft | yesterday |\n';
    const edited = updateRatings(original, 'Set', 'a.wav', { note: '' }, today);
    expect(edited).toBe(original.replace('draft', '').replace('yesterday', today));
    expect(parseRatings(edited)['a.wav']).toEqual({ ...clear, bpm: 140 });
    expect(updateRatings(edited, 'Set', 'a.wav', { stars: 0 }, today)).toBe(header);
  });

  it('drops an empty rating only if all extra cells are blank', () => {
    const columns = '| Set | Stars | Track | BPM | Note | Rated | Key |\n| - | - | - | - | - | - | - |\n';
    for (const row of ['| live | 3 | a.wav | 120 | | old | |', '| | 3 | a.wav | 120 | | old | F |', '| | 3 | a.wav | 120 | | old | | more |']) {
      expect(updateRatings(columns + row, 'Set', 'a.wav', { stars: 0 }, today)).toBe(columns + row.replace('3', '').replace('old', today));
    }
    expect(updateRatings(columns + '| | 3 | a.wav | 120 | | old |  |', 'Set', 'a.wav', { stars: 0 }, today)).toBe(columns);
  });

  it('writes a heading, an explanation and a table, escaping pipes and backslashes exactly once', () => {
    const track = 'Köln/Äther | 夜.flac';
    const note = '🔥 \\| bass\r\nünison \\left | right\rbridge\nend\\';
    const text = updateRatings('', 'Köln', track, { ...rated, note }, today);
    expect(text).toContain('# RATINGS Köln (2026-12-26) from SUBGRID\n');
    expect(text).toMatch(/1.*5/);
    expect(text).toContain(header);
    expect(text).toContain('| 4 | Köln/Äther \\| 夜.flac | 142.5 | 🔥 \\\\\\| bass ünison \\\\left \\| right bridge end\\\\ | 2026-12-26 |');
    expect(parseRatings(text)).toEqual({ [track]: { ...rated, note: '🔥 \\| bass ünison \\left | right bridge end\\' } });
  });

  it.each(['\n', '\r\n'])('keeps the BOM and lines on both sides when editing a table with %j ends', (end) => {
    const before = [
      '\uFEFFSet list', '', '| Track | Stars | Key | BPM | Note | Rated | Show |',
      '| :--- | ---: | --- | --- | --- | --- | --- |', '| a/song.wav | 2 | F | 130 | Set 1 | 2026-12-01 | live |',
    ].join(end) + end;
    const row = '| B/Song.wav | 1 |  F\\|G  | 128 | quiet | 2026-12-02 | keep \\\\ |';
    const after = end + end + 'Leave this line alone.  ' + end + '| owner | notes |';
    const edited = updateRatings(before + row + after, 'Tour', 'b/song.WAV', rated, today);
    expect(edited).toBe(before + '| B/Song.wav | 4 |  F\\|G  | 142.5 | 1:34 drop | 2026-12-26 | keep \\\\ |' + after);
    expect(parseRatings(edited)).toEqual({
      'a/song.wav': { stars: 2, note: 'Set 1', bpm: 130 },
      'B/Song.wav': rated,
    });
    const added = updateRatings(edited, 'Tour', 'c/song.wav', { ...clear, note: 'outro' }, today);
    expect(added).toBe(edited.slice(0, -after.length) + end + '| c/song.wav |  |  |  | outro | 2026-12-26 |  |' + after);
    expect(parseRatings(added)['c/song.wav']).toEqual({ ...clear, note: 'outro' });
    expect(updateRatings(added, 'Tour', 'C/song.wav', clear, today)).toBe(edited);
    expect(updateRatings(edited, 'Tour', 'b/song.wav', clear, today)).toBe(before + '| B/Song.wav |  |  F\\|G  | 142.5 |  | 2026-12-26 | keep \\\\ |' + after);
  });

  it('leaves a different table and the last line in place, even without a final line break', () => {
    const original = '\uFEFF| Track | BPM |\r\n| -- | -- |\r\n| song.mp3 | 120 |\r\nHandwritten';
    expect(updateRatings(original, 'Tour', 'song.mp3', clear, today)).toBe(original);
    const appended = updateRatings(original, 'Tour', 'song.mp3', rated, today);
    expect(appended.startsWith(original + '\r\n\r\n# RATINGS Tour')).toBe(true);
    expect(appended).not.toMatch(/(?<!\r)\n/);
    expect(parseRatings(appended)).toEqual({ 'song.mp3': rated });
  });

  it('accepts a hand-written table without outer bars and preserves the missing final newline', () => {
    const original = '\uFEFFStars | Track | BPM | Note | Rated\n---|---|---|---|---\n2 | Röy.flac | | warm \\| cool | 2026-12-01';
    expect(parseRatings(original)).toEqual({ 'Röy.flac': { ...clear, stars: 2, note: 'warm | cool' } });
    const appended = updateRatings(original, 'Set', 'bird.mp3', rated, today);
    expect(appended).toBe(original + '\n| 4 | bird.mp3 | 142.5 | 1:34 drop | 2026-12-26 |');
  });

  it('inserts before a footer that contains a bar and leaves the original line ends alone', () => {
    const intro = 'Owner notes\r\n\r\n' + header;
    const footer = 'Lights | Stage notes\r\n';
    expect(parseRatings(intro + footer)).toEqual({});
    const edited = updateRatings(intro + footer, 'Set', 'bird.mp3', rated, today);
    expect(edited).toBe(intro + '| 4 | bird.mp3 | 142.5 | 1:34 drop | 2026-12-26 |\n' + footer);
  });

  it('reads past a missing trailing date and fills it in without adding a duplicate', () => {
    const intro = '| 4 | Intro.wav | 120 | good |\n';
    const outro = '| 3 | Outro.wav | 100 | long | 2026-12-22 |\n';
    const footer = 'Notes | Set order';
    const original = header + intro + outro + footer;
    expect(parseRatings(original)).toEqual({
      'Intro.wav': { stars: 4, bpm: 120, note: 'good' },
      'Outro.wav': { stars: 3, bpm: 100, note: 'long' },
    });
    expect(updateRatings(original, 'Set', 'intro.wav', rated, today)).toBe(
      header + '| 4 | Intro.wav | 142.5 | 1:34 drop | 2026-12-26 |\n' + outro + footer,
    );
    expect(updateRatings(original, 'Set', 'outro.wav', clear, today)).toBe(header + intro + footer);
  });

  it('reads and updates only the first matching name, preserving its spelling and later duplicates', () => {
    const first = '| 1 | Club/Intro.wav | 122 | calm | 2026-12-24 |\n';
    const duplicates = '| 2 | CLUB/intro.WAV | 125 | short | 2026-12-20 |\n| 5 | Club/Intro.wav | 130 | encore | 2026-12-22 |\n';
    const original = header + first + duplicates;
    expect(parseRatings(original)).toEqual({ 'Club/Intro.wav': { stars: 1, bpm: 122, note: 'calm' } });
    const edited = updateRatings(original, 'Set', 'club/intro.wav', rated, today);
    expect(edited).toBe(header + '| 4 | Club/Intro.wav | 142.5 | 1:34 drop | 2026-12-26 |\n' + duplicates);
    expect(parseRatings(edited)).toEqual({ 'Club/Intro.wav': rated });
  });
});

describe('the ratings file', () => {
  let folder: string;
  beforeEach(async () => { folder = await mkdtemp(path.resolve('tests', 'ratings-')); });
  afterEach(async () => { await rm(folder, { recursive: true }); });

  it('on a Windows volume, merges each edit into the latest disk row and returns what a fresh read would show', async () => {
    const file = path.join(folder, 'SUBGRID ratings.md');
    await writeRating(folder, 'song.wav', rated, false);
    await writeFile(file, header + '| 2/5 | Song.WAV | by ear | owner \\| note | old |\n');
    const starred = await writeRating(folder, 'song.wav', { stars: 5 }, false);
    expect(starred).toEqual({ stars: 5, note: 'owner | note', bpm: null });
    expect(await readRatings(folder, false)).toEqual({ 'Song.WAV': starred });
    await writeFile(file, header + '| ★★★☆☆ | Song.WAV | 134 | edited | old |\n');
    const noted = await writeRating(folder, 'song.wav', { note: 'new\nnote' }, false);
    expect(noted).toEqual({ stars: 3, note: 'new note', bpm: 134 });
    expect(await readRatings(folder, false)).toEqual({ 'Song.WAV': noted });
    expect(await writeRating(folder, 'song.wav', clear, false)).toEqual(clear);
    expect(await readRatings(folder, false)).toEqual({});
  });

  it('uses the local calendar day for the heading and Rated even across UTC midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
    vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026);
    vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(11);
    vi.spyOn(Date.prototype, 'getDate').mockReturnValue(31);
    try {
      await writeRating(folder, 'song.wav', rated);
      const text = await readFile(path.join(folder, 'SUBGRID ratings.md'), 'utf8');
      expect(text).toContain('(2026-12-31) from SUBGRID');
      expect(text).toContain('| 2026-12-31 |');
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('limits both reads and saves to 2 MB of UTF-8 without replacing the original', async () => {
    const file = path.join(folder, 'SUBGRID ratings.md');
    const limit = 'é'.repeat(1024 * 1024);
    await writeFile(file, limit);
    expect(await readRatings(folder)).toEqual({});
    await expect(writeRating(folder, 'song.wav', rated)).rejects.toThrow(/2 MB/);
    expect(await readFile(file, 'utf8')).toBe(limit);
    await writeFile(file, limit + 'x');
    await expect(readRatings(folder)).rejects.toThrow(/2 MB/);
    await expect(writeRating(folder, 'song.wav', clear)).rejects.toThrow(/2 MB/);
    expect(await readFile(file, 'utf8')).toBe(limit + 'x');
  });

  it('on a Windows volume, matches a backslash path on disk without changing its spelling or creating a twin', async () => {
    const file = path.join(folder, 'SUBGRID ratings.md');
    const note = 'x'.repeat(12000);
    await writeFile(file, header + '| 3 | House\\a.mp3 | 128 | ' + note + ' | old |\n');
    expect(await writeRating(folder, 'house/A.mp3', { stars: 5 }, false)).toEqual({ stars: 5, note, bpm: 128 });
    const text = await readFile(file, 'utf8');
    expect(text).toContain('| 5 | House\\a.mp3 | 128 | ' + note + ' |');
    expect(text.split('\n')).toHaveLength(4);
  });

  it('serialises edits in the opened folder, never touching songs or a pre-existing temporary file', async () => {
    const file = path.join(folder, 'SUBGRID ratings.md');
    const first = path.join(folder, 'song.wav');
    const second = path.join(folder, 'Club', 'song.wav');
    await mkdir(path.dirname(second));
    await writeFile(first, 'original');
    await writeFile(second, 'remix');
    await writeFile(file + '.tmp', 'someone else');
    expect(await readRatings(folder)).toEqual({});
    await writeRating(folder, first, clear);
    expect(await readdir(folder)).not.toContain('SUBGRID ratings.md');
    await Promise.all([
      writeRating(folder, first, { ...rated, stars: 1 }),
      writeRating(folder, second, { ...rated, stars: 3 }),
      writeRating(folder, first, rated),
    ]);
    expect(await readRatings(folder)).toEqual({ 'song.wav': rated, 'Club/song.wav': { ...rated, stars: 3 } });
    const ownerEdit = 'Introduction\r\n' + (await readFile(file, 'utf8')).replace('1:34 drop', 'new intro');
    await writeFile(file, ownerEdit);
    await writeRating(folder, second, clear);
    expect((await readFile(file, 'utf8')).startsWith('Introduction\r\n')).toBe(true);
    expect(await readRatings(folder)).toEqual({ 'song.wav': { ...rated, note: 'new intro' } });
    expect(await readFile(first, 'utf8')).toBe('original');
    expect(await readFile(second, 'utf8')).toBe('remix');
    expect(await readFile(file + '.tmp', 'utf8')).toBe('someone else');
    expect((await readdir(folder)).sort()).toEqual(['Club', 'SUBGRID ratings.md', 'SUBGRID ratings.md.tmp', 'song.wav'].sort());
    expect(await readdir(path.dirname(second))).toEqual(['song.wav']);
  });

  it('reports failures without overwriting unreadable text or blocking the next save', async () => {
    const file = path.join(folder, 'SUBGRID ratings.md');
    const track = path.join(folder, 'song.wav');
    await expect(writeRating(folder, path.resolve(folder, '..', 'out.wav'), rated)).rejects.toThrow();
    const invalid = Buffer.from([0xff, 0xfe, 0, 1]);
    await writeFile(file, invalid);
    await expect(writeRating(folder, track, rated)).rejects.toThrow();
    expect(await readFile(file)).toEqual(invalid);
    await writeFile(file, '');
    await writeRating(folder, track, rated);
    expect(await readRatings(folder)).toEqual({ 'song.wav': rated });
  });
});
