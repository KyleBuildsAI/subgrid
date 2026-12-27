import { describe, expect, it } from 'vitest';
import { clock, continuity, pictureRate, ratingRows, wrappedBeats } from '../measure.ts';

describe('displayed elapsed times', () => {
  it('reads normal, deck and note clocks, rejecting missing times', () => {
    expect(clock('01:03.7')).toBeCloseTo(63.7);
    expect(clock('0:04')).toBe(4);
    expect(() => clock('--:--')).toThrow();
    expect(() => clock('-00:04.2')).toThrow();
  });

  it('allows for rounded tenths and counts the time spent changing modes', () => {
    expect(continuity(6.2, 6.8, 550)).toBeCloseTo(0.05);
    expect(() => continuity(6.2, 0.1, 550)).toThrow();
    expect(() => continuity(6.2, 6.2, 1100)).toThrow();
    expect(() => continuity(6.2, 9, 300)).toThrow();
  });

  it('counts the forward motion between samples when measuring a loop wrap', () => {
    expect(wrappedBeats(5.9, 4, 100, 120, 1)).toBeCloseTo(4);
    expect(wrappedBeats(5.9, 4, 100, 120, 0.9)).toBeCloseTo(4.422222);
  });
});

describe('presented frame rate', () => {
  it('averages five one-second readings and rejects incomplete or stalled runs', () => {
    expect(pictureRate([56, 58, 60, 60, 61])).toBe(59);
    expect(() => pictureRate([60, 60])).toThrow();
    expect(() => pictureRate([60, 60, 0, 60, 60])).toThrow();
    expect(() => pictureRate([60, 60, NaN, 60, 60])).toThrow();
  });
});

describe('the on-disk table', () => {
  const header = [
    '# RATINGS Songs (2026-12-26) from SUBGRID',
    '',
    'Stars run from 1 to 5.',
    '',
    '| Stars | Track | BPM | Note | Rated |',
    '| --- | --- | --- | --- | --- |',
  ].join('\n');
  const first = '| 4 | One.wav | 128 | 0:04 a loop | 2026-12-26 |';
  const second = '| 3 | South/Two.wav |  |  | 2026-12-26 |';

  it('retains the whole relative path, note and empty cells', () => {
    const file = [header, first, second, '', 'Handwritten line'].join('\r\n');
    expect(ratingRows(file)).toEqual([
      { track: 'One.wav', stars: 4, bpm: 128, note: '0:04 a loop' },
      { track: 'South/Two.wav', stars: 3, bpm: null, note: '' },
    ]);
  });

  it('rejects duplicates, incorrect headers and damaged rows', () => {
    expect(() => ratingRows([header, first, first].join('\n'))).toThrow();
    expect(() => ratingRows(header.replace('Track', 'Name'))).toThrow();
    expect(() => ratingRows(header + '\n' + first.replace('2026-12-26', ''))).toThrow();
    expect(() => ratingRows(header + '\n| 4 | One.wav |')).toThrow();
  });
});
