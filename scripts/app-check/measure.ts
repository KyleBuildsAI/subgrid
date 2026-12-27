import assert from 'node:assert/strict';

export function clock(text: string): number {
  const match = /^(\d+):([0-5]\d(?:\.\d)?)$/.exec(text);
  assert(match, 'Invalid elapsed time ' + JSON.stringify(text));
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Both displays round to tenths. Allow a few more frames for the two reads and the output delay. */
export function continuity(before: number, after: number, elapsedMs: number): number {
  const drift = after - before - elapsedMs / 1000;
  assert(Math.abs(drift) <= 0.35, `Playback jumped from ${before} to ${after} s in ${elapsedMs.toFixed(0)} ms`);
  return drift;
}

/** Elapsed track seconds advance at the synced rate, while BPM is given in wall time. */
export function wrappedBeats(before: number, after: number, elapsedMs: number, bpm: number, speed: number): number {
  return ((before - after) / speed + elapsedMs / 1000) * bpm / 60;
}

export function pictureRate(samples: number[]): number {
  assert(samples.length === 5 && samples.every((rate) => Number.isFinite(rate) && rate > 0), 'Invalid FPS readings ' + samples.join(', '));
  return samples.reduce((sum, rate) => sum + rate, 0) / samples.length;
}

/** Read the fixed, unescaped fixture cells independently of the program's Markdown parser. */
export function ratingRows(text: string) {
  const lines = text.split(/\r?\n/);
  assert.match(lines[0], /^# RATINGS Songs \(\d{4}-\d{2}-\d{2}\) from SUBGRID$/);
  const header = lines.indexOf('| Stars | Track | BPM | Note | Rated |');
  assert(header > 1 && lines.slice(1, header).some((line) => /stars/i.test(line)), 'Missing stars explanation or table header');
  assert.match(lines[header + 1], /^\|(?:\s*-{3,}\s*\|){5}$/);
  const seen = new Set<string>();
  const rows = [];
  for (const line of lines.slice(header + 2)) {
    if (!line.trim()) break;
    const cells = line.split('|').map((cell) => cell.trim());
    assert(cells.length === 7 && !cells[0] && !cells[6], 'Malformed rating ' + line);
    const [, stars, track, bpm, note, date] = cells;
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(stars, /^[1-5]?$/);
    assert(track && !seen.has(track) && (!bpm || (Number.isFinite(Number(bpm)) && Number(bpm) > 0)), 'Invalid or duplicate rating ' + line);
    seen.add(track);
    rows.push({ track, stars: Number(stars), bpm: bpm ? Number(bpm) : null, note });
  }
  return rows;
}
