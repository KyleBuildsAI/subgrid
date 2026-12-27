import { describe, expect, it } from 'vitest';
import { rememberHotCues, sanitizeState } from '../src/app/state';

describe('DJ session settings', () => {
  it('sanitizes individual pads and keeps the remaining console settings opaque', () => {
    const dj = { a: { keyLock: true, quantize: false, range: 0.1 }, curve: 'sharp' };
    const state = sanitizeState({
      hotCues: { outside: [0, null, -1, '2', Infinity, 42, 1201, 10, 12], bad: true, empty: [null], short: [3] },
      phonesDevice: 'booth', dj,
    });
    expect(state.hotCues).toEqual({ outside: [0, null, null, null, null, 42, null, 10], short: [3, null, null, null, null, null, null, null] });
    expect(state.phonesDevice).toBe('booth');
    expect(state.dj).toEqual(dj);
    for (const invalid of [undefined, null, 7, [], ' ', 'x'.repeat(4096)]) {
      expect(sanitizeState({ hotCues: invalid, phonesDevice: invalid, dj: invalid })).toMatchObject({ hotCues: {}, phonesDevice: null, dj: null });
    }
  });

  it('limits files on both read and write, preserving recently changed pads outside the queue', () => {
    const paths = Array.from({ length: 2001 }, (_, index) => ['song' + index, [1]]);
    const { hotCues } = sanitizeState({ hotCues: Object.fromEntries(paths) });
    expect(Object.keys(hotCues)).toHaveLength(2000);
    expect(hotCues.song0).toBeUndefined();
    const pads = [2];
    rememberHotCues(hotCues, 'song1', pads);
    pads[0] = 5;
    rememberHotCues(hotCues, 'new', [3]);
    expect(Object.keys(hotCues)).toHaveLength(2000);
    expect(hotCues.song1[0]).toBe(2);
    expect(hotCues.song2).toBeUndefined();
    rememberHotCues(hotCues, 'new', [null]);
    expect(hotCues.new).toBeUndefined();
  });
});
