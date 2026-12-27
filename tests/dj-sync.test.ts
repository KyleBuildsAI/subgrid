import { describe, expect, it } from 'vitest';
import { DjCore, type Stereo } from '../src/dj/dj-core';

const RATE = 48000;
const grid = (bpm: number, offset = 0, downbeat = 0) => ({ bpm, offset, downbeat });

function pair(bpm: number) {
  const core = new DjCore(RATE);
  const { a: deckA, b: deckB } = core.decks;
  const samples = new Float32Array(RATE * 90);
  const first: Stereo = [new Float32Array(128), new Float32Array(128)];
  const second: Stereo = [new Float32Array(128), new Float32Array(128)];
  deckA.load(samples, samples, grid(150, 0.09, 2), 3.13);
  deckB.load(samples, samples, grid(bpm, 0.02, 1), 1.76);
  function run(time: number) {
    for (let left = Math.round(time * RATE); left > 0; left -= 128) core.render(first, second, Math.min(left, 128));
  }
  const phase = () => {
    const beats = (deckA.state.position - 0.09) * 150 / 60 * (bpm === 75 ? 0.5 : 1) - (deckB.state.position - 0.02) * bpm / 60;
    return (beats - Math.round(beats)) * 60 / deckB.state.bpm!;
  };
  return { core, deckA, deckB, run, phase, first, second, samples };
}

describe('Beat sync', () => {
  it('also locks from half a beat away when the caller renders a long block', () => {
    const { core, deckA, deckB, phase } = pair(75);
    deckA.seek(0.09);
    deckB.seek(0.419);
    deckA.play();
    deckB.play();
    deckB.setSync(true);
    const length = RATE * 0.8;
    const output = (): Stereo => [new Float32Array(length), new Float32Array(length)];
    core.render(output(), output(), length);
    expect(Math.abs(phase())).toBeLessThan(0.001);
  });

  it.each([140, 75, 174])('locks %i to 150 within two beats and stays there over a minute', bpm => {
    const { deckA, deckB, run, phase } = pair(bpm);
    deckA.play();
    deckB.play();
    deckB.setTempoRange(0.06);
    deckB.setSync(true);
    run(0.8);
    expect(deckB.state.bpm).toBeCloseTo(bpm === 75 ? 75 : 150, 3);
    expect(Math.abs(phase())).toBeLessThan(0.001);
    run(59.2);
    expect(Math.abs(phase())).toBeLessThan(0.001);
    deckA.setTempo(0.075);
    run(0.8);
    expect(deckB.state.bpm).toBeCloseTo(bpm === 75 ? 80.625 : 161.25, 3);
    expect(Math.abs(phase())).toBeLessThan(0.001);
    const tempo = deckB.state.tempo;
    deckB.setSync(false);
    expect(deckB.state.tempo).toBe(tempo);
    expect(deckB.state.tempoRange).toBeGreaterThanOrEqual(Math.abs(tempo));
  });

  it('lines up bars on quantized start and slides back after a scratch', () => {
    const { deckA, deckB, run, phase } = pair(140);
    deckA.play();
    deckB.setQuantize(true);
    deckB.setSync(true);
    deckB.play();
    run(0.1);
    const bars = ((deckA.state.position - 0.09) * 2.5 - 2 - ((deckB.state.position - 0.02) * 140 / 60 - 1)) / 4;
    expect(bars).toBeCloseTo(Math.round(bars), 4);
    deckB.scratchStart();
    deckB.scratchBy(-0.031);
    run(0.09);
    deckB.scratchEnd();
    expect(Math.abs(phase())).toBeGreaterThan(0.02);
    run(0.8);
    expect(Math.abs(phase())).toBeLessThan(0.001);
  });

  it('keeps a hand nudge until the next SYNC press', () => {
    const { deckA, deckB, run, phase } = pair(140);
    deckA.play();
    deckB.play();
    deckB.setSync(true);
    run(1);
    deckB.nudge(1);
    run(0.5);
    deckB.nudge(0);
    run(0.02);
    expect(phase()).toBeCloseTo(-0.02, 3);
    run(2);
    expect(phase()).toBeCloseTo(-0.02, 3);
    deckB.setSync(true);
    run(0.8);
    expect(Math.abs(phase())).toBeLessThan(0.001);
  });

  it('reports missing grids, and hands the master over on pause, end and unload', () => {
    const { core, deckA, deckB, run, samples } = pair(140);
    const errors: string[] = [];
    core.onError = message => errors.push(message);
    expect(deckA.state.master).toBe(true);
    expect(deckB.state.master).toBe(false);
    deckB.setGrid(null);
    deckB.setSync(true);
    expect(deckB.state.synced).toBe(false);
    expect(errors[0]).toMatch(/grid/i);
    deckA.play();
    deckB.play();
    deckA.pause();
    expect(deckB.state.master).toBe(true);
    expect(deckA.state.master).toBe(false);
    deckA.play();
    deckB.seek(89.95);
    run(0.1);
    expect(deckA.state.master).toBe(true);
    deckB.setMaster();
    expect(deckB.state.master).toBe(false);
    deckB.play();
    deckB.setMaster();
    expect(deckB.state.master).toBe(true);
    deckB.unload();
    expect(deckA.state.master).toBe(true);
    deckA.unload();
    expect(deckA.state.master || deckB.state.master).toBe(false);
    deckB.load(samples, samples, null);
    expect(deckB.state.master).toBe(true);
  });

  it('renders two key-locked decks in less than 15 percent of real time', () => {
    const { core, deckA, deckB, samples, first, second, run } = pair(140);
    for (let i = 0; i < RATE * 20; i++) samples[i] = Math.sin(i * 0.057) * 0.5 + Math.sin(i * 0.173) * 0.3;
    deckA.setTempo(0.08);
    deckB.setTempo(-0.08);
    deckA.setKeyLock(true);
    deckB.setKeyLock(true);
    deckA.play();
    deckB.play();
    run(1);
    const count = RATE * 10 / 128;
    const start = performance.now();
    for (let i = 0; i < count; i++) core.render(first, second, 128);
    const milliseconds = performance.now() - start;
    expect(milliseconds / count).toBeLessThan(0.15 * 128000 / RATE);
    expect(Math.max(...first[0])).toBeGreaterThan(0.1);
    expect(Math.max(...second[0])).toBeGreaterThan(0.1);
  });
});

describe('Sync handover', () => {
  it.each(['off', 'pause', 'end', 'unload', 'replace'])('keeps 112 at 128 BPM on %s', action => {
    const { deckA, deckB, samples, run } = pair(112);
    deckA.setGrid(grid(128));
    deckA.play();
    deckB.setSync(true);
    deckB.play();
    run(1);
    if (action === 'off') deckB.setSync(false);
    if (action === 'pause') deckA.pause();
    if (action === 'end') {
      deckA.seek(89.999);
      run(0.002);
    }
    if (action === 'unload') deckA.unload();
    if (action === 'replace') deckA.load(samples, samples, grid(95));
    run(0.04);
    expect(deckB.state).toMatchObject({ master: action !== 'off', synced: false, tempoRange: 0.16, bpm: 128 });
    expect(deckB.state.speed).toBeCloseTo(128 / 112, 8);
  });

  it('waits for playback before lighting SYNC and giving the other deck the lead', () => {
    const { deckA, deckB } = pair(140);
    deckA.play();
    deckA.setSync(true);
    expect(deckA.state).toMatchObject({ master: true, synced: false, bpm: 150 });
    deckB.setMaster();
    expect(deckB.state.master).toBe(false);
    deckB.play();
    expect(deckB.state.master).toBe(true);
    expect(deckA.state).toMatchObject({ master: false, synced: true, bpm: 140 });
  });

  it('takes the lead at the matched speed when PLAY starts the first deck', () => {
    const { deckA, deckB } = pair(130);
    deckB.setSync(true);
    deckB.play();
    expect(deckB.state).toMatchObject({ master: true, synced: false, bpm: 150, tempoRange: 0.16 });
    expect(deckA.state.master).toBe(false);
  });

  it.each(['cue', 'pad'])('plays a held %s exactly from its point until release', kind => {
    const { deckA, deckB, run } = pair(150);
    deckA.play();
    deckB.setQuantize(true);
    deckB.setSync(true);
    const point = kind === 'cue' ? deckB.state.cue : 1.213;
    deckB.seek(deckB.state.cue);
    deckB.setHotCues([point]);
    if (kind === 'cue') deckB.cueDown();
    else deckB.hotCueDown(0);
    expect(deckB.state.position).toBeCloseTo(point, 8);
    run(0.1);
    expect(deckB.state.position).toBeCloseTo(point + 0.1, 8);
    if (kind === 'cue') deckB.cueUp();
    else deckB.hotCueUp(0);
    expect(deckB.state.position).toBeCloseTo(point, 8);
  });
});

function lockedPair() {
  const rig = pair(150);
  const { deckA, deckB, run } = rig;
  deckA.seek(2.09);
  deckB.seek(2.02);
  deckA.play();
  deckB.play();
  deckB.setSync(true);
  run(0.1);
  return rig;
}

describe('Phase correction', () => {
  it.each(['scratch', 'release', 'reverse', 'short loop', 'slip', 'pad', 'nudge'])('ignores master %s', action => {
    const { deckA, deckB, run } = lockedPair();
    if (action === 'scratch') deckA.scratchStart();
    if (action === 'release') {
      deckA.scratchStart();
      deckA.scratchEnd();
    }
    if (action === 'reverse') deckA.setReverse(true);
    if (action === 'short loop') deckA.loopBeats(1 / 32);
    if (action === 'slip') {
      deckA.setSlip(true);
      deckA.loopBeats(2);
      deckA.seek(deckA.state.position + 0.14);
    }
    if (action === 'pad') {
      deckA.setHotCues([1.2]);
      deckA.hotCueDown(0);
    }
    if (action === 'nudge') deckA.nudge(1);
    const start = deckB.state.position;
    run(0.04);
    expect(deckB.state.speed).toBeCloseTo(1, 9);
    expect(deckB.state.position).toBeCloseTo(start + 0.04, 9);
  });

  it('joins a large correction once, with the departing sound intact', () => {
    const { deckA, deckB, run, samples, second, phase } = lockedPair();
    samples.fill(0.7, 2 * RATE, Math.round(2.18 * RATE));
    deckA.seek(deckA.state.position + 0.12);
    run(128 / RATE);
    expect(second[0][0]).toBeCloseTo(0.7);
    expect(Math.abs(phase())).toBeLessThan(1 / RATE);
    run(128 / RATE);
    expect(second[0][127]).toBe(0);
    expect(deckB.state.speed).toBeCloseTo(1, 9);
  });

  it('glides through a small error', () => {
    const { deckA, deckB, run, phase } = lockedPair();
    deckA.seek(deckA.state.position + 0.015);
    run(0.005);
    expect(phase()).toBeGreaterThan(0.01);
    expect(deckB.state.speed).toBeGreaterThan(1);
    run(0.8);
    expect(Math.abs(phase())).toBeLessThan(0.001);
  });
});
