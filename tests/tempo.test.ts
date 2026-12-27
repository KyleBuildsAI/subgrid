import { describe, expect, it } from 'vitest';
import { addTap, gridFromTaps, sameGrid, scaleGrid, TAPS_NEEDED, type Tap } from '../src/audio/tempo';

const DETECTED = { bpm: 150, offset: 0.1, downbeat: 0 };
const JITTER = [0, 14, -12, 9, -16, 11, -7, 15, -10, 6, -13, 8, 12, -9, 5, -14, 10, -6];

/** Taps by hand on every beat of a playing track, from the given place on. */
function tapAlong(bpm: number, count: number, from: number, { playing = true, skip = -1 } = {}): Tap[] {
  let taps: Tap[] = [];
  for (let i = 0; i < count; i++) {
    if (i === skip) continue;
    const at = i * (60_000 / bpm) + JITTER[i % JITTER.length];
    taps = addTap(taps, { at: 5000 + at, position: playing ? from + at / 1000 : null });
  }
  return taps;
}

/** Seconds from a moment to the nearest first beat of a bar. */
function toBarStart(grid: { bpm: number; offset: number; downbeat: number }, seconds: number): number {
  const beat = 60 / grid.bpm;
  const bars = (seconds - grid.offset - grid.downbeat * beat) / (beat * 4);
  return Math.abs(bars - Math.round(bars)) * beat * 4;
}

describe('tapping the tempo', () => {
  it('needs four taps', () => {
    expect(gridFromTaps(tapAlong(150, TAPS_NEEDED - 1, 20.1), DETECTED)).toBeNull();
    expect(gridFromTaps(tapAlong(150, TAPS_NEEDED, 20.1), DETECTED)).not.toBeNull();
  });

  it('takes the exact tempo of the track when the taps are close to it, and the first tap as the 1', () => {
    // 20.1 s + one beat: the second beat of a bar on the detected grid.
    const first = 20.1 - 0.4 * 2 + 0.4;
    for (const count of [4, 5, 6, 7, 8]) {
      const grid = gridFromTaps(tapAlong(150, count, first), DETECTED);
      expect(grid?.bpm).toBe(150);
      expect(toBarStart(grid!, first)).toBeLessThan(0.001);
    }
  });

  it('knows half and double time', () => {
    expect(gridFromTaps(tapAlong(75, 6, 20.1), DETECTED)?.bpm).toBe(75);
    expect(gridFromTaps(tapAlong(300, 8, 20.1), DETECTED)?.bpm).toBe(300);
  });

  it('believes the taps when the track was read wrongly', () => {
    const grid = gridFromTaps(tapAlong(128, 8, 20), DETECTED)!;
    expect(Math.abs(grid.bpm - 128)).toBeLessThan(1);
    expect(toBarStart(grid, 20)).toBeLessThan(0.02);
    const offBeat = gridFromTaps(tapAlong(150, 8, 20.1 + 0.2), DETECTED)!;
    expect(offBeat.bpm).toBe(150);
    expect(toBarStart(offBeat, 20.3)).toBeLessThan(0.02);
  });

  it('works without a detected tempo, and with one beat left out', () => {
    expect(Math.abs(gridFromTaps(tapAlong(140, 8, 3, { skip: 4 }), null)!.bpm - 140)).toBeLessThan(1);
  });

  it('keeps the place of the beats when the track is paused', () => {
    expect(gridFromTaps(tapAlong(150, 6, 0, { playing: false }), DETECTED)).toEqual(DETECTED);
    expect(gridFromTaps(tapAlong(120, 6, 0, { playing: false }), null)).toMatchObject({ offset: 0, downbeat: 0 });
  });

  it('starts over after a pause or a jump in the track', () => {
    const taps = tapAlong(150, 5, 20);
    const last = taps[taps.length - 1];
    expect(addTap(taps, { at: last.at + 2500, position: last.position! + 2.5 })).toHaveLength(1);
    expect(addTap(taps, { at: last.at + 400, position: 80 })).toHaveLength(1);
    expect(addTap(taps, { at: last.at + 400, position: last.position! + 0.4 })).toHaveLength(6);
  });

  it('keeps the 1 through a long row of taps', () => {
    const taps = tapAlong(150, 18, 20.1);
    expect(taps.length).toBeLessThanOrEqual(16);
    expect(toBarStart(gridFromTaps(taps, DETECTED)!, 20.1)).toBeLessThan(0.001);
  });

  it('ignores taps that are no tempo', () => {
    expect(gridFromTaps(tapAlong(1800, 8, 20), DETECTED)).toBeNull();
  });
});

describe('half and double', () => {
  it('scales within the limits and finds the way back', () => {
    const half = scaleGrid(DETECTED, 0.5)!;
    expect(half.bpm).toBe(75);
    expect(scaleGrid(half, 0.5)).toBeNull();
    expect(sameGrid(scaleGrid(half, 2), DETECTED)).toBe(true);
    expect(scaleGrid({ ...DETECTED, bpm: 300 }, 2)).toBeNull();
    expect(sameGrid(half, DETECTED)).toBe(false);
    expect(sameGrid({ ...DETECTED, downbeat: 1 }, DETECTED)).toBe(false);
    expect(sameGrid(null, null)).toBe(true);
    expect(sameGrid(null, DETECTED)).toBe(false);
  });

  it('keeps the 1 where it was', () => {
    for (const downbeat of [1, 2, 3]) {
      const grid = { bpm: 150, offset: 0.1, downbeat };
      const one = 0.1 + downbeat * 0.4;
      for (const factor of [0.5, 2]) {
        const scaled = scaleGrid(grid, factor)!;
        expect(toBarStart(scaled, one)).toBeLessThan(1e-6);
        expect(sameGrid(scaleGrid(scaled, 1 / factor), grid)).toBe(true);
      }
      expect(toBarStart(gridFromTaps(tapAlong(75, 6, 0, { playing: false }), grid)!, one)).toBeLessThan(1e-6);
    }
  });
});
