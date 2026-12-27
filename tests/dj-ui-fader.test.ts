import { describe, expect, it } from 'vitest';
import { TEMPO_RANGES } from '../src/dj/dj-types';
import { faderPosition, faderValue } from '../src/dj/ui/fader';

describe('DJ faders', () => {
  it('raises a channel at the top of the slot and clamps a drag past either stop', () => {
    const channel = { min: 0, max: 1 };
    expect(faderPosition(1, channel)).toBe(0);
    expect(faderPosition(0.25, channel)).toBe(0.75);
    expect(faderValue(-0.2, channel)).toBe(1);
    expect(faderValue(1.2, channel)).toBe(0);
  });

  it('travels from A on the left through an even mix to B on the right', () => {
    const cross = { min: -1, max: 1, horizontal: true };
    expect(faderValue(0, cross)).toBe(-1);
    expect(faderValue(0.5, cross)).toBe(0);
    expect(faderValue(1, cross)).toBe(1);
    expect(faderPosition(0.6, cross)).toBeCloseTo(0.8);
  });

  it.each(TEMPO_RANGES)('speeds up downwards over the whole +/- %f range', (range) => {
    const tempo = { min: -range, max: range, tempo: true };
    expect(faderPosition(-1, tempo)).toBe(0);
    expect(faderPosition(1, tempo)).toBe(1);
    expect(faderValue(0.25, tempo)).toBeCloseTo(-range / 2);
    expect(faderValue(0.75, tempo)).toBeCloseTo(range / 2);
    for (const position of [0, 0.123, 0.5, 0.956, 1]) {
      expect(faderPosition(faderValue(position, tempo), tempo)).toBeCloseTo(position, 8);
    }
  });

  it('clicks into zero near the centre unless dragging fine', () => {
    const tempo = { min: -0.1, max: 0.1, tempo: true };
    expect(faderValue(0.49, tempo, 0.02)).toBe(0);
    expect(faderValue(0.51, tempo, 0.02)).toBe(0);
    expect(faderValue(0.475, tempo, 0.02)).toBeCloseTo(-0.005);
    expect(faderValue(0.51, tempo)).toBeCloseTo(0.002);
  });
});
