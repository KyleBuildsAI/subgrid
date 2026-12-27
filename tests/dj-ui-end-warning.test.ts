import { describe, expect, it } from 'vitest';
import { emptyDeck } from '../src/dj/dj-core';
import { EndWarning } from '../src/dj/ui/end-warning';

function playing(left: number) {
  return { ...emptyDeck(), loaded: true, playing: true, duration: 120, position: 119, audiblePosition: 120 - left };
}

describe('end warning', () => {
  it.each([[29.999, 1000], [15, 600], [7.5, 400], [0, 200]])('times both steps at %f seconds left', (left, step) => {
    const warning = new EndWarning();
    const state = playing(left);
    expect(warning.lit(state, 0)).toBe(true);
    expect(warning.lit(state, step - 1)).toBe(true);
    expect(warning.lit(state, step)).toBe(false);
    expect(warning.lit(state, 2 * step - 1)).toBe(false);
    expect(warning.lit(state, 2 * step)).toBe(true);
  });

  it('keeps the same deadlines through skipped frames as the clock counts down', () => {
    const slow = new EndWarning();
    const fast = new EndWarning();
    slow.lit(playing(25), 0);
    for (let now = 0; now < 24000; now += 10) {
      const state = playing(25 - now / 1000);
      const lit = fast.lit(state, now);
      if (now % 790 === 0) expect(slow.lit(state, now)).toBe(lit);
    }
  });

  it('keeps blinking as reverse playback approaches the start of the warning interval', () => {
    const warning = new EndWarning();
    const state = { ...playing(15), reverse: true, speed: -1 };
    expect(warning.lit(state, 0)).toBe(true);
    expect(warning.lit({ ...state, audiblePosition: 104.4 }, 600)).toBe(false);
    expect(warning.lit({ ...state, audiblePosition: 90 }, 15000)).toBe(true);
  });

  it('uses the audible clock and starts lit again after pausing, previewing, looping or seeking back', () => {
    for (const change of [{ playing: false }, { previewing: true }, { loop: { active: true, start: 104, end: 108, beats: 8 } },
      { audiblePosition: 90 }, { audiblePosition: 98 }]) {
      const warning = new EndWarning();
      const state = { ...playing(15), loop: { active: false, start: 104, end: 108, beats: 8 } };
      expect(warning.lit(state, 0)).toBe(true);
      expect(warning.lit(state, 610)).toBe(false);
      expect(warning.lit({ ...state, ...change }, 630)).toBe(true);
      expect(warning.lit(state, 650)).toBe(true);
    }
  });
});
