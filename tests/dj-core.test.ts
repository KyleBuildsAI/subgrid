import { describe, expect, it } from 'vitest';
import { DjCore, type Stereo } from '../src/dj/dj-core';

const RATE = 48000;
const grid = (bpm = 120, offset = 0, downbeat = 0) => ({ bpm, offset, downbeat });
const block = (): Stereo => [new Float32Array(128), new Float32Array(128)];

function rig(seconds = 8) {
  const core = new DjCore(RATE);
  const { a: deckA, b: deckB } = core.decks;
  const first = block();
  const second = block();
  const samples = new Float32Array(seconds * RATE);
  deckA.load(samples, samples, grid());
  function run(time: number) {
    for (let left = Math.round(time * RATE); left > 0; left -= 128) core.render(first, second, Math.min(left, 128));
  }
  return { core, deckA, deckB, samples, run, first };
}

describe('Platter', () => {
  it('holds speed to the sample over a minute, including reverse', () => {
    const { deckA, run } = rig(70);
    deckA.setTempo(0.073);
    deckA.play();
    run(60);
    expect(Math.round(deckA.state.position * RATE)).toBe(Math.round(60 * 1.073 * RATE));
    deckA.setReverse(true);
    run(60 - 1 / RATE);
    expect(deckA.state.position * RATE).toBeCloseTo(1.073, 2);
  });

  it('reads four neighbours on both channels, and ramps tempo and nudge', () => {
    const { deckA, core, samples, first, run } = rig();
    const right = samples.slice();
    samples[RATE - 1] = 1;
    right[RATE + 2] = -0.5;
    deckA.load(samples, right, null, 0.99);
    deckA.play();
    run(0.01);
    deckA.seek(1 + 0.5 / RATE);
    // Put the impulse after the join.
    samples[RATE + 239] = 1;
    right[RATE + 242] = -0.5;
    run(0.005);
    core.render(first, block(), 1);
    expect(first[0][0]).toBeCloseTo(-0.0625);
    expect(first[1][0]).toBeCloseTo(0.03125);
    deckA.setTempo(0.08);
    run(0.005);
    expect(deckA.state.speed).toBeGreaterThan(1);
    expect(deckA.state.speed).toBeLessThan(1.08);
    run(0.012);
    deckA.nudge(1);
    run(0.015);
    expect(deckA.state.speed).toBeCloseTo(1.08 * 1.04, 8);
    deckA.nudge(0);
    run(0.015);
    expect(deckA.state.speed).toBe(1.08);
    deckA.setTempoRange(0.06);
    deckA.setTempo(0.8);
    expect(deckA.state.tempo).toBe(0.06);
  });

  it('joins starts, stops, jumps, direction changes, key lock and wraps without a step', () => {
    const { deckA, samples, core, first } = rig();
    for (let i = 0; i < samples.length; i++) samples[i] = 0.85 * Math.cos(Math.PI * 101 * i / RATE);
    const other = block();
    let previous = 0;
    let largest = 0;
    function listen(count: number) {
      for (let i = 0; i < count; i++) {
        core.render(first, other, 128);
        for (const sample of first[0]) {
          largest = Math.max(largest, Math.abs(sample - previous));
          previous = sample;
        }
      }
    }
    deckA.play();
    listen(5);
    expect(Math.abs(previous)).toBeGreaterThan(0.3);
    deckA.seek(1);
    listen(8);
    deckA.loopBeats(1);
    listen(200);
    deckA.setReverse(true);
    listen(20);
    deckA.setReverse(false);
    deckA.setTempo(0.08);
    deckA.setKeyLock(true);
    listen(90);
    deckA.setKeyLock(false);
    listen(6);
    deckA.pause();
    listen(12);
    expect(previous).toBe(0);
    expect(largest).toBeLessThan(0.035);
  });

  it('follows platter distance in either direction, falls silent and releases', () => {
    const { deckA, samples, run, first } = rig();
    samples.fill(0.6);
    deckA.seek(1);
    deckA.scratchStart();
    deckA.scratchBy(-0.02);
    run(0.002);
    expect(deckA.state.speed).toBeLessThan(0);
    expect(deckA.state.position).toBeGreaterThan(0.98);
    run(0.018);
    expect(deckA.state.position).toBeCloseTo(0.98, 3);
    deckA.scratchBy(0.035);
    run(0.07);
    expect(Math.max(...first[0])).toBe(0);
    deckA.scratchEnd();
    run(0.06);
    expect(deckA.state.position).toBeCloseTo(1.015, 6);
    expect(deckA.state.playing).toBe(false);
    deckA.play();
    deckA.scratchStart();
    deckA.scratchBy(0.01);
    run(0.01);
    deckA.scratchEnd();
    run(0.06);
    expect(deckA.state.speed).toBe(1);
  });

  it('fades in when scratching begins after resting a hand on the stopped record', () => {
    const { deckA, run, samples, first } = rig();
    samples.fill(1);
    deckA.seek(0.5);
    deckA.scratchStart();
    run(0.2);
    deckA.scratchBy(0.04);
    run(128 / RATE);
    expect(first[0][0]).toBeLessThan(0.01);
    expect(first[0][127]).toBeGreaterThan(0.5);
  });

  it('preserves the playing position at a quantized jump right on a beat', () => {
    const { deckA, run } = rig();
    deckA.setTempo(0.08);
    deckA.setQuantize(true);
    deckA.play();
    run(12.5 / 3);
    expect(deckA.state.position).toBeCloseTo(4.5);
    deckA.seek(1.52);
    expect(deckA.state.position).toBeCloseTo(1.5);
  });

  it('reports natural ends once and fades out even at the last nonzero sample', () => {
    const { deckA, samples, run, first } = rig(1);
    samples.fill(0.95);
    deckA.play();
    run(1);
    expect(deckA.state.playing).toBe(false);
    expect(deckA.ended).toBe(1);
    run(0.05);
    expect(deckA.ended).toBe(1);
    expect(first[0][0]).toBe(0);
  });

  it('starts a locked deck from silence and bypasses stretching in reverse or outside half speed travel', () => {
    const { deckA, samples, run, first } = rig();
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * Math.PI * 880 / RATE);
    deckA.setKeyLock(true);
    deckA.setTempoRange(1);
    deckA.setTempo(0.08);
    deckA.play();
    run(0.4);
    function frequency() {
      let previous = 0;
      let count = 0;
      for (let i = 0; i < RATE / 128; i++) {
        run(128 / RATE);
        for (const current of first[0]) {
          if (current >= 0 && previous < 0) count++;
          previous = current;
        }
      }
      return count;
    }
    expect(Math.abs(frequency() - 440)).toBeLessThan(2);
    deckA.setReverse(true);
    run(0.02);
    expect(Math.abs(frequency() - 440 * 1.08)).toBeLessThan(2);
    deckA.setReverse(false);
    deckA.setTempo(0.6);
    run(0.03);
    expect(Math.abs(frequency() - 440 * 1.6)).toBeLessThan(2);
  });
});

describe('Grid, loops and pads', () => {
  it('keeps the fractional beat length and overshoot for 100 laps on the original grid', () => {
    const { deckA, run } = rig();
    deckA.setGrid(grid(137, 0.08));
    deckA.seek(0.1);
    deckA.setQuantize(true);
    deckA.loopBeats(1);
    expect(deckA.state.loop?.start).toBeCloseTo(0.08);
    deckA.setGrid(grid(125));
    deckA.play();
    const elapsed = Math.round((100 * 60 / 137 + 0.005) * RATE);
    run(elapsed / RATE);
    expect(deckA.state.position * RATE).toBeCloseTo((0.1 - 100 * 60 / 137) * RATE + elapsed, 4);
    deckA.loopBeats(1);
    expect(deckA.state.loop?.active).toBe(false);
  });

  it('halves and doubles about IN, snaps manual points and re-enters a loop', () => {
    const { deckA, run } = rig();
    deckA.seek(1);
    deckA.loopBeats(4);
    deckA.play();
    run(1.6);
    deckA.loopScale(0.5);
    expect(deckA.state.position).toBeCloseTo(1.6);
    expect(deckA.state.loop).toEqual({ start: 1, end: 2, active: true, beats: 2 });
    deckA.loopScale(2);
    expect(deckA.state.loop?.end).toBe(3);
    deckA.loopToggle();
    run(2.9);
    deckA.loopToggle();
    expect(deckA.state.position).toBeCloseTo(2.5);
    deckA.pause();
    deckA.loopToggle();
    deckA.setQuantize(true);
    deckA.seek(1.12);
    deckA.loopIn();
    deckA.seek(2.88);
    deckA.loopOut();
    expect(deckA.state.loop).toMatchObject({ start: 1, end: 3, active: true });
  });

  it('sets, previews and cancels CUE. PLAY takes over from a held cue', () => {
    const { deckA, samples, run } = rig();
    deckA.load(samples, samples, grid(120, 0.12), 1.16);
    expect(deckA.state.cue).toBe(0.12);
    deckA.setQuantize(true);
    deckA.cueDown();
    deckA.cueUp();
    expect(deckA.state.cue).toBeCloseTo(1.12);
    expect(deckA.state.position).toBeCloseTo(1.12);
    deckA.cueDown();
    run(0.1);
    expect(deckA.state.previewing).toBe(true);
    deckA.cueUp();
    expect(deckA.state.position).toBeCloseTo(1.12);
    expect(deckA.state.playing).toBe(false);
    deckA.cueDown();
    deckA.play();
    deckA.cueUp();
    run(0.1);
    expect(deckA.state.playing).toBe(true);
    deckA.cueDown();
    expect(deckA.state.playing).toBe(false);
    expect(deckA.state.position).toBeCloseTo(1.12);
  });

  it('snaps new pads, preserves beat phase when jumping live, clears pads on load', () => {
    const { deckA, samples, run } = rig();
    deckA.setQuantize(true);
    deckA.seek(1.39);
    deckA.hotCueDown(3);
    deckA.hotCueUp(3);
    expect(deckA.state.hotCues[3]).toBe(1.5);
    deckA.seek(2);
    deckA.hotCueDown(3);
    run(0.08);
    expect(deckA.state.position).toBeCloseTo(1.58);
    deckA.hotCueUp(3);
    expect(deckA.state.position).toBe(1.5);
    expect(deckA.state.playing).toBe(false);
    deckA.play();
    run(0.66);
    deckA.hotCueDown(3);
    expect(deckA.state.position).toBeCloseTo(1.66);
    deckA.hotCueUp(3);
    deckA.seek(3.08);
    expect(deckA.state.position).toBeCloseTo(3.16);
    deckA.beatJump(-2);
    expect(deckA.state.position).toBeCloseTo(2.16);
    deckA.clearHotCue(3);
    expect(deckA.state.hotCues[3]).toBeNull();
    deckA.setHotCues([1, 2]);
    expect(deckA.state.hotCues).toHaveLength(8);
    deckA.setTempoRange(0.16);
    deckA.setTempo(0.13);
    deckA.setKeyLock(true);
    deckA.load(samples, samples, null);
    expect(deckA.state.hotCues).toEqual(Array(8).fill(null));
    expect(deckA.state).toMatchObject({ tempo: 0.13, tempoRange: 0.16, keyLock: true, quantize: true });
  });

  it('runs slip under loops, reverse, scratching and held pads, even when combined', () => {
    const { deckA, run } = rig();
    deckA.setSlip(true);
    deckA.setHotCues([0.1]);
    deckA.seek(1);
    deckA.play();
    deckA.loopBeats(1 / 4);
    run(0.4);
    expect(deckA.state.position).toBeCloseTo(1.025);
    deckA.loopToggle();
    expect(deckA.state.position).toBeCloseTo(1.4);
    deckA.setReverse(true);
    run(0.1);
    expect(deckA.state.position).toBeCloseTo(1.3);
    deckA.setReverse(false);
    expect(deckA.state.position).toBeCloseTo(1.5);
    deckA.scratchStart();
    deckA.scratchBy(-0.2);
    run(0.25);
    deckA.scratchEnd();
    expect(deckA.state.position).toBeCloseTo(1.75);
    deckA.hotCueDown(0);
    run(0.13);
    deckA.setReverse(true);
    deckA.hotCueUp(0);
    run(0.12);
    deckA.setReverse(false);
    expect(deckA.state.position).toBeCloseTo(2);
  });

  it('keeps slip rolling when reverse or a held pad runs out of samples', () => {
    const { deckA, samples, run, first } = rig(2);
    samples.fill(0.7);
    deckA.seek(0.03);
    deckA.setSlip(true);
    deckA.play();
    deckA.setReverse(true);
    run(0.1);
    expect(deckA.ended).toBe(0);
    expect(first[0][0]).toBe(0);
    deckA.setReverse(false);
    expect(deckA.state.position).toBeCloseTo(0.13);
    deckA.setHotCues([1.98]);
    deckA.hotCueDown(0);
    run(0.1);
    expect(deckA.ended).toBe(0);
    deckA.hotCueUp(0);
    expect(deckA.state.position).toBeCloseTo(0.23);
    expect(deckA.state.playing).toBe(true);
  });

  it('follows only the requested scratch distance across a loop wrap', () => {
    const { deckA, run } = rig();
    deckA.seek(2);
    deckA.loopBeats(1);
    deckA.scratchStart();
    deckA.scratchBy(-0.04);
    run(0.06);
    expect(deckA.state.position).toBeCloseTo(2.46, 5);
    deckA.scratchBy(0.06);
    run(0.06);
    expect(deckA.state.position).toBeCloseTo(2.02, 5);
  });
});

describe('Transport boundaries', () => {
  it('snaps sub-beat loops to their own division and longer ones to whole beats', () => {
    const { deckA } = rig();
    deckA.setGrid(grid(120, 0.05));
    deckA.setQuantize(true);
    deckA.seek(1.31);
    deckA.loopBeats(1 / 4);
    expect(deckA.state.loop?.start).toBeCloseTo(1.3);
    deckA.loopBeats(4);
    expect(deckA.state.loop?.start).toBeCloseTo(1.55);
  });

  it('stops at the start in reverse without a natural end', () => {
    const { deckA, run } = rig();
    deckA.setReverse(true);
    deckA.play();
    run(0.01);
    expect(deckA.state).toMatchObject({ playing: false, position: 0 });
    expect(deckA.ended).toBe(0);
  });

  it.each(['loop', 'scratch', 'cue', 'pad'])('clears held %s and its audio on load', action => {
    const { deckA, samples, first, run } = rig();
    samples.fill(0.8);
    deckA.setSlip(true);
    deckA.setHotCues([1]);
    if (action === 'cue') deckA.cueDown();
    if (action === 'pad') deckA.hotCueDown(0);
    if (action === 'loop') {
      deckA.play();
      deckA.loopBeats(1 / 4);
    }
    if (action === 'scratch') {
      deckA.scratchStart();
      deckA.scratchBy(0.3);
    }
    run(0.01);
    const silent = new Float32Array(RATE);
    deckA.load(silent, silent, grid(), 0.4);
    deckA.scratchEnd();
    deckA.hotCueUp(0);
    deckA.cueUp();
    deckA.loopToggle();
    run(128 / RATE);
    expect(deckA.state).toMatchObject({ position: 0.4, playing: false, scratching: false, previewing: false, loop: null, slip: false });
    expect(first[0].every(sample => sample === 0)).toBe(true);
    deckA.play();
    run(0.2);
    expect(deckA.state.position).toBeCloseTo(0.6, 8);
  });
});
