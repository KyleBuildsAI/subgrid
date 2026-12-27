import { describe, expect, it } from 'vitest';
import { barOffset, overviewTime, scratchSeconds, tileWindow, waveWindow } from '../src/dj/ui/wave-window';

describe('the shared waveform clock', () => {
  it('puts the sound at the middle even when the platter leads it, without pinning either edge of the track', () => {
    const deck = { position: 0.16, audiblePosition: 0.05, tempo: 0 };
    const view = waveWindow(deck, 8);
    expect(view.start).toBeCloseTo(-3.95);
    expect(view.span).toBe(8);
    expect(view.start + view.span / 2).toBeCloseTo(deck.audiblePosition);
    const end = waveWindow({ audiblePosition: 180, tempo: 0.1 }, 8);
    expect(end.start + end.span).toBeCloseTo(184.4);
  });

  it.each([2, 8, 32])('puts beats heard together at the same place over %i seconds', (zoom) => {
    // 100 BPM at +20% and 150 BPM at -20% both play at 120 BPM.
    const first = waveWindow({ audiblePosition: 4, tempo: 0.2 }, zoom);
    const second = waveWindow({ audiblePosition: 83, tempo: -0.2 }, zoom);
    for (let beat = -2; beat <= 2; beat++) {
      const place = 0.5 + (beat * 0.5) / zoom;
      expect((4 + beat * 0.6 - first.start) / first.span).toBeCloseTo(place);
      expect((83 + beat * 0.4 - second.start) / second.span).toBeCloseTo(place);
    }
  });

  it('keeps a stopped platter readable at the bottom of the wide tempo range', () => {
    const view = waveWindow({ audiblePosition: 5, tempo: -1 }, 4);
    expect(view.span).toBeGreaterThan(0);
    expect((5 - view.start) / view.span).toBeCloseTo(0.5);
  });

  it('converts dragging the sound to the left into a forward scratch, also at 80% scale', () => {
    const { span } = waveWindow({ audiblePosition: 3, tempo: 0.25 }, 8);
    expect(scratchSeconds(-392, 1568, span)).toBeCloseTo(2.5);
    expect(scratchSeconds(392 * 0.8, 1568 * 0.8, span)).toBeCloseTo(-2.5);
    expect(scratchSeconds(40, 0, span)).toBe(0);
  });

  it('keeps the 1 on the same beat across a grid origin and a page boundary', () => {
    const grid = { bpm: 120, offset: 4.12, downbeat: 3 };
    expect(barOffset(grid, 0)).toBeCloseTo(1.62);
    expect(barOffset(grid, 5.62)).toBeCloseTo(0);
    expect(barOffset(grid, 5.72)).toBeCloseTo(1.9);
    expect(barOffset(grid, 60 * 60)).toBeCloseTo(1.62);
  });

  it('seeks the full song regardless of the detail zoom and clamps drags past the ends', () => {
    expect(overviewTime(0.42, 240)).toBeCloseTo(100.8);
    expect(overviewTime(-0.2, 240)).toBe(0);
    expect(overviewTime(1.1, 240)).toBe(240);
  });

  it.each([2, 8, 64])('keeps the next page ready in either direction for a %i second span', (span) => {
    const tile = 1024 / (22050 / 256);
    for (const centre of [0, 3, 95, 196, 200]) {
      const page = tileWindow(centre - span, centre + span, tile, 200);
      expect(page.warmFirst).toBeGreaterThanOrEqual(0);
      expect(page.warmLimit).toBeLessThanOrEqual(Math.ceil(200 / tile));
      for (const direction of [-1, 1]) {
        const next = Math.min(200, Math.max(0, centre + direction * (span / 2 + 1 / 30)));
        const after = tileWindow(next - span, next + span, tile, 200);
        expect(after.first).toBeGreaterThanOrEqual(page.warmFirst);
        expect(after.limit).toBeLessThanOrEqual(page.warmLimit);
      }
    }
  });
});
