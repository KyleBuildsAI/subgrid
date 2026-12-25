import { describe, expect, it } from 'vitest';
import { compareBytes, jumpBudget, labTransition, rapidStats, shotFrames, stripPlan } from '../src/app/stage-lab';
import { progressAt } from '../src/app/stage-logic';
import { TRANSITION_STYLES } from '../src/app/visual';

describe('stage lab', () => {
  it('plans all 27 strips or exactly the requested subset', () => {
    const plan = stripPlan(null, null);
    expect(plan.pairs.length * plan.styles.length).toBe(27);
    expect(stripPlan('melt', 'scene-preset')).toEqual({ pairs: ['scene-preset'], styles: ['melt'] });
    expect(() => stripPlan('invalid', null)).toThrow('--style');
    expect(() => stripPlan(null, 'invalid')).toThrow('--pair');
  });

  it.each(TRANSITION_STYLES)('samples ten distinct moments before, during and after %s', (style) => {
    const transition = labTransition(style);
    const shots = shotFrames(transition);
    const end = Math.round(transition.seconds * 240);
    expect(shots).toHaveLength(10);
    expect(shots.every((value, i) => i === 0 || value > shots[i - 1])).toBe(true);
    expect(shots[0]).toBeLessThan(0);
    expect(shots[9]).toBeGreaterThan(end);
    expect(shots).toContain(0);
    expect(shots).toContain(end);
    if (style === 'cut') return;
    const start = 123456.7;
    const progress = (i: number) => progressAt(start, start + i * (1000 / 240), transition);
    expect(progress(0)).toBe(0);
    expect(progress(end - 1)).toBeLessThan(1);
    expect(progress(end)).toBe(1);
    if (style === 'slam') {
      const beat = Math.round(end / 3);
      expect(shots).toContain(beat - 1);
      expect(shots).toContain(beat);
      expect(progress(beat)).toBe(transition.landing);
    }
  });

  it('detects a one-byte error and dimension mismatches', () => {
    const bytes = Uint8ClampedArray.of(255, 0, 4, 255);
    expect(compareBytes(bytes, bytes)).toEqual({ count: 0, maximum: 0 });
    expect(compareBytes(bytes, Uint8ClampedArray.of(255, 1, 4, 255))).toEqual({ count: 1, maximum: 1 });
    expect(() => compareBytes(bytes, bytes.slice(1))).toThrow('dimensions');
  });

  it('permits a full jump only at a cut or a slam landing', () => {
    expect(jumpBudget('slam', true, 0)).toBe(1);
    expect(jumpBudget('slam', false, 0)).toBeLessThan(0.1);
    expect(jumpBudget('cut', false, 0)).toBe(1);
    expect(jumpBudget('slice', false, 0)).toBeGreaterThan(jumpBudget('zoom', true, 0));
  });

  it('counts elapsed intervals and allows exactly 50 ms without motion', () => {
    const bytes = new Uint8ClampedArray(16 * 4).fill(127);
    expect(rapidStats(bytes, 1, undefined, 1, 1).longestStillMs).toBe(0);
    expect(rapidStats(bytes, 13, undefined, 1, 1)).toMatchObject({ moving: true, longestStillFrames: 12, longestStillMs: 50 });
    expect(rapidStats(bytes, 14, undefined, 1, 1)).toMatchObject({ moving: false, longestStillFrames: 13 });
  });

  it('recognises a freeze across atlas rows and a one-byte change on the bottom scanline', () => {
    const bytes = new Uint8ClampedArray(2 * 16 * 2 * 4).fill(64);
    for (let i = 0; i < 23; i++) {
      const bottom = (Math.floor(i / 16) * 32 + 16 + i % 16) * 4;
      bytes[bottom] = i < 10 ? i : i < 21 ? 10 : 11;
    }
    const result = rapidStats(bytes, 23, new Set([16, 21]), 1, 2);
    expect(result).toMatchObject({ longestStillFrames: 10, brokenHolds: 1, blackFrames: 0 });
    expect(result.longestStillMs).toBeCloseTo(10000 / 240);
  });
});
