import { describe, expect, it } from 'vitest';
import { Director, type PlannedChange } from '../src/app/director';
import { CUT, SHOW_PACES } from '../src/app/visual';
import { INTENSITY_RATE, intensityCurve } from '../src/audio/analysis-core';

function track(bpm: number | null, drops: number[] = [], duration = 180) {
  return { bpm, beatOffset: 0, downbeat: 0, drops: Float32Array.from(drops), duration, intensity: new Float32Array() };
}

function landing(change: PlannedChange, start: number): number {
  return start + change.transition.seconds * change.transition.landing;
}

describe('Phrase grid', () => {
  it.each([
    [60, 8, 4, 2],
    [90, 8, 4, 2],
    [120, 16, 8, 4],
    [174, 16, 8, 4],
    [200, 16, 8, 4],
  ])('rounds each pace to the nearest ratio at %i BPM', (bpm, calm, flow, wild) => {
    const director = new Director(() => 0);
    director.setTrack(track(bpm));
    director.frame(0, 0, true);
    const bars = { calm, flow, wild };
    for (const pace of SHOW_PACES) {
      director.setPace(pace);
      expect(director.plan?.kind).toBe('phrase');
      expect(director.plan?.time).toBeCloseTo(bars[pace] * 240 / bpm, 8);
    }
  });

  it('replans from the last picture when the pace changes mid-phrase', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120));
    director.frame(0, 0, true);
    director.frame(5, 5, true);
    director.setPace('wild');
    expect(director.plan?.time).toBe(8);
    expect(director.progress).toBe(5 / 8);
    director.setPace('calm');
    expect(director.plan?.time).toBe(32);
    expect(director.progress).toBe(5 / 32);
  });

  it('keeps the phrase after a hand change only when at least half a pace remains', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120));
    director.frame(0, 0, true);
    director.frame(8, 8, true);
    director.changed('whip', 8);
    expect(director.plan?.time).toBe(16);
    director.frame(8.01, 8.01, true);
    director.changed('zoom', 8.01);
    expect(director.plan?.time).toBe(32);
    expect(director.plan?.transition.style).not.toBe('zoom');
  });

  it('uses the downbeat before the first drop, including taps far from the song start', () => {
    const director = new Director(() => 0);
    director.setTrack({ ...track(120), beatOffset: 0.25, downbeat: 3 });
    director.frame(0, 0, true);
    expect(director.plan?.time).toBe(17.75);
    director.frame(4, 4, true);
    director.setGrid({ bpm: 100, offset: 0.1, downbeat: 2 });
    expect(director.plan?.time).toBeCloseTo(10.9);
    director.setGrid({ bpm: 50, offset: 0.1, downbeat: 2 });
    expect(director.plan?.time).toBeCloseTo(12.1);
    director.setGrid({ bpm: 200, offset: 17.1, downbeat: 2 });
    // The first downbeat is at 0.9 s, then eight bars of 1.2 s.
    expect(director.plan?.time).toBeCloseTo(10.5);
    director.setGrid(null);
    expect(director.plan).toMatchObject({ kind: 'timer', time: 12 });
  });

  it('adds analysis mid-track and counts phrases from the corrected bar nearest the last drop', () => {
    const director = new Director(() => 0);
    director.frame(0, 0, true);
    director.frame(5, 5, true);
    director.setAnalysis(track(120, [9.25]));
    expect(director.plan).toMatchObject({ kind: 'drop', time: 9.25 });
    expect(director.frame(9, 9, true)?.transition.style).toBe('slam');
    director.changed('slam');
    expect(director.plan?.time).toBe(26);
    director.setGrid({ bpm: 150, offset: 0.2, downbeat: 2 });
    expect(director.plan?.time).toBeCloseTo(21.8);
  });

  it('retries an unready cue a bar later, unless that would take it into the build', () => {
    for (const drop of [26, 42]) {
      const director = new Director(() => 0);
      director.setTrack(track(120, [drop]));
      director.frame(0, 0, true);
      expect(director.frame(15, 15, true)?.time).toBe(16);
      director.missed();
      if (drop === 26) {
        expect(director.plan).toMatchObject({ kind: 'drop', time: 26 });
      } else {
        expect(director.plan).toMatchObject({ kind: 'phrase', time: 18 });
        expect(director.frame(17, 17, true)?.time).toBe(18);
        director.changed('zoom');
        expect(director.plan?.time).toBe(32);
      }
    }
  });
});

describe('Section energy', () => {
  function section(level: number) {
    return new Float32Array(180 * INTENSITY_RATE).fill(level);
  }

  it.each([
    [0.15, 34, 16, 8],
    [0.5, 26, 12, 6],
    [0.9, 16, 8, 4],
  ])('scales every pace on the same 120 BPM grid at intensity %f', (level, calm, flow, wild) => {
    const director = new Director(() => 0);
    director.setTrack({ ...track(120), intensity: section(level) });
    director.frame(0, 0, true);
    for (const pace of SHOW_PACES) {
      director.setPace(pace);
      expect(director.plan).toMatchObject({ kind: 'phrase', time: { calm, flow, wild }[pace] });
    }
  });

  it('uses the analyzer output across a quiet and loud section of one track', () => {
    const rate = 1000;
    const samples = new Float32Array(rate * 48).fill(0.05);
    samples.fill(0.8, rate * 14);
    const director = new Director(() => 0);
    director.setTrack({ ...track(120, [], 48), intensity: intensityCurve(samples, rate) });
    director.frame(0, 0, true);
    expect(director.plan?.time).toBe(16);
    const first = director.frame(16, 16, true)!;
    expect(first.energy).toBeGreaterThan(2 / 3);
    director.changed(first.transition.style);
    expect(director.plan?.time).toBe(24);
  });

  it('averages a bar, keeps a committed target, then measures again from the landing', () => {
    const director = new Director(() => 0);
    const intensity = section(0.2);
    intensity[0] = 1;
    intensity.fill(0.9, 4 * INTENSITY_RATE);
    intensity.fill(0.5, 24 * INTENSITY_RATE);
    director.setTrack({ ...track(120), intensity });
    director.frame(0, 0, true);
    expect(director.plan?.time).toBe(16);
    director.frame(12, 12, true);
    expect(director.progress).toBe(0.75);
    const loud = director.frame(16, 16, true)!;
    expect(loud.transition.style).toBe('shock');
    director.changed(loud.transition.style);
    expect(director.plan?.time).toBe(24);
    const groove = director.frame(23, 23, true)!;
    director.changed(groove.transition.style);
    expect(director.plan?.time).toBe(36);
  });

  it('honours corrected downbeats and protects a drop even at the short end of FLOW', () => {
    const director = new Director(() => 0);
    director.setTrack({ ...track(120, [12.25]), beatOffset: 0.25, intensity: section(0.85) });
    director.frame(0, 0, true);
    expect(director.plan).toMatchObject({ kind: 'drop', time: 12.25 });
    director.changed(director.frame(11.75, 11.75, true)!.transition.style);
    expect(director.plan?.time).toBe(20.25);
    director.setGrid({ bpm: 150, offset: 0.1, downbeat: 3 });
    expect(director.plan?.time).toBeCloseTo(20.5);
  });

  it('uses the local section after a seek or LOCK and never catches up on skipped drops', () => {
    const director = new Director(() => 0);
    const intensity = section(0.15);
    intensity.fill(0.9, 30 * INTENSITY_RATE, 50 * INTENSITY_RATE);
    director.setTrack({ ...track(120, [25, 52]), intensity });
    director.frame(0, 0, true);
    expect(director.plan?.time).toBe(16);
    expect(director.frame(32, 0.1, true)).toBeNull();
    expect(director.plan?.time).toBe(40);
    director.setEnabled(false);
    expect(director.frame(52, 20.1, true)).toBeNull();
    director.setEnabled(true);
    expect(director.frame(54, 22.1, true)).toBeNull();
    expect(director.plan?.time).toBe(70);
  });

  it('adapts a timer after analysis arrives and restores the baseline for incomplete data', () => {
    const director = new Director(() => 0);
    director.frame(0, 0, true);
    director.frame(3, 3, true);
    for (const [level, time] of [[0.9, 8], [0.1, 16], [NaN, 12]]) {
      director.setAnalysis({ ...track(null), intensity: section(level) });
      expect(director.plan).toMatchObject({ kind: 'timer', time });
      expect(Number.isFinite(director.plan!.energy)).toBe(true);
    }
    director.setAnalysis({ ...track(120), intensity: Float32Array.of(1) });
    expect(director.plan?.time).toBe(16);
  });
});

describe('Drop priority', () => {
  it('delivers a slam once even if pace or analysis changes before the stage acknowledges it', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120, [5, 20]));
    director.frame(0, 0, true);
    const plan = director.frame(4.5, 4.5, true)!;
    director.setPace('wild');
    director.setAnalysis(track(120, [5, 20]));
    expect(director.frame(4.6, 4.6, true)).toBeNull();
    expect(director.plan).toBe(plan);
    director.changed('slam');
    director.setAnalysis(track(120, [5, 20]));
    expect(director.plan).toMatchObject({ kind: 'phrase', time: 14 });
  });

  it('shortens the pull at track start and plays each close drop once', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120, [0.25, 1.25, 1.5]));
    const first = director.frame(0, 0, true)!;
    expect(first.transition.style).toBe('slam');
    expect(landing(first, 0)).toBeCloseTo(0.25);
    expect(director.frame(0.1, 0.1, true)).toBeNull();
    director.changed('slam');
    expect(director.frame(0.74, 0.74, true)).toBeNull();
    const second = director.frame(0.8, 0.8, true)!;
    expect(landing(second, 0.8)).toBeCloseTo(1.25);
    director.changed('slam');
    expect(director.frame(1.2, 1.2, true)).toBeNull();
    expect(director.frame(1.25, 1.25, true)?.time).toBe(1.5);
    director.changed('slam');
    expect(director.plan?.kind).toBe('phrase');
  });

  it('keeps the last four bars or half a pace clear, including the boundary', () => {
    for (const pace of SHOW_PACES) {
      const phrase = { calm: 32, flow: 16, wild: 8 }[pace];
      const build = Math.min(8, phrase / 2);
      for (const gap of [0.25, build, build + 0.25]) {
        const director = new Director(() => 0);
        director.setPace(pace);
        director.setTrack(track(120, [phrase + gap]));
        director.frame(0, 0, true);
        expect(director.plan?.time).toBe(gap <= build ? phrase + gap : phrase);
      }
    }
  });

  it('caps a slow slam at 0.7 seconds before and 1.2 seconds after', () => {
    const director = new Director(() => 0);
    director.setTrack(track(60, [3]));
    director.frame(0, 0, true);
    const plan = director.plan!;
    expect(plan.transition.seconds).toBeCloseTo(1.9);
    expect(landing(plan, 2.3)).toBeCloseTo(3);
  });

  it('seeks into a pull, back to replay the drop, then over it without a late cut', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120, [10, 20]));
    director.frame(0, 0, true);
    const near = director.frame(9.9, 0.1, true)!;
    expect(landing(near, 9.9)).toBeCloseTo(10);
    director.changed('slam');
    expect(director.frame(6, 0.2, true)).toBeNull();
    expect(director.plan?.time).toBe(10);
    expect(director.progress).toBe(0);
    expect(director.frame(10.5, 0.3, true)).toBeNull();
    expect(director.plan?.time).toBe(20);
  });

  it('uses drops without a tempo and spends a missed drop even on a timer boundary', () => {
    const director = new Director(() => 0);
    director.setTrack(track(null, [12, 21]));
    director.frame(0, 0, true);
    expect(director.frame(11.5, 11.5, true)?.kind).toBe('drop');
    director.missed();
    expect(director.plan).toMatchObject({ time: 21, kind: 'drop' });
    expect(director.frame(20.5, 20.5, true)?.kind).toBe('drop');
    director.changed('slam');
    expect(director.plan).toMatchObject({ time: 33, kind: 'timer' });
  });

  it('never schedules a phrase or a drop at the track end', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120, [16], 16));
    director.frame(0, 0, true);
    expect(director.plan).toBeNull();
    director.setTrack(track(120, [15.75], 16));
    director.frame(0, 0, true);
    expect(director.frame(16, 16, true)).toBeNull();
    director.setTrack(track(120, [15.75], 16));
    director.frame(0, 0, true);
    expect(director.frame(15.5, 15.5, true)?.time).toBe(15.75);
    director.changed('slam');
    expect(director.plan).toBeNull();
  });
});

describe('Frame clock and musical landing', () => {
  it('freezes the pips through pause and restarts on a new unanalysed track', () => {
    const director = new Director(() => 0);
    director.frame(0, 0, true);
    director.frame(6, 6, true);
    expect(director.progress).toBe(0.5);
    expect(director.frame(6, 56, false)).toBeNull();
    expect(director.frame(6, 76, true)).toBeNull();
    expect(director.progress).toBe(0.5);
    expect(director.frame(10.99, 80.99, true)).toBeNull();
    const due = director.frame(11.75, 81.75, true)!;
    expect(landing(due, 11.75)).toBeCloseTo(12);
    expect(director.frame(12, 82, true)).toBeNull();
    expect(director.progress).toBe(1);
    director.changed(due.transition.style);
    expect(director.plan?.time).toBe(24);
    director.setTrack(null);
    director.frame(17, 87, true);
    expect(director.progress).toBe(0);
    expect(director.plan?.time).toBe(29);
  });

  it('leaves disabled drops behind and starts counting on release', () => {
    const director = new Director(() => 0);
    director.setTrack(track(120, [9, 18]));
    director.frame(0, 0, true);
    director.setEnabled(false);
    expect(director.plan).toBeNull();
    expect(director.frame(9, 9, true)).toBeNull();
    director.setEnabled(true);
    expect(director.frame(15, 15, true)).toBeNull();
    expect(director.progress).toBe(0);
    expect(director.plan?.time).toBe(18);
  });

  it('distinguishes a 1 Hz frame from a seek and cuts only beyond a quarter beat', () => {
    for (const drop of [4.75, 4.875, 5.25]) {
      const director = new Director(() => 0);
      director.setTrack(track(120, [drop]));
      for (let t = 0; t < 5; t++) expect(director.frame(t, t, true)).toBeNull();
      const due = director.frame(5, 5, true)!;
      if (drop < 4.875) expect(due.transition).toEqual(CUT);
      else {
        expect(due.transition.style).toBe('slam');
        expect(landing(due, 5)).toBeCloseTo(Math.max(drop, 5));
        expect(due.transition.seconds).toBeCloseTo(1 + Math.max(0, drop - 5));
      }
    }
  });

  it('fits a slice and a zoom to the time left, and skips a late shock at 1 Hz', () => {
    for (const sample of [0.5, 0.25, 0]) {
      const director = new Director(() => sample);
      director.setTrack({ ...track(120), beatOffset: 0.25, intensity: Float32Array.of(1) });
      for (let t = 0; t < 16; t++) expect(director.frame(t, t, true)).toBeNull();
      const due = director.frame(16, 16, true);
      if (sample === 0) {
        expect(due).toBeNull();
        expect(director.frame(17, 17, true)).toBeNull();
        expect(director.plan?.time).toBe(32.25);
      } else {
        expect(due?.transition.style).toBe(sample === 0.5 ? 'slice' : 'zoom');
        expect(due?.transition.seconds).toBeCloseTo(sample === 0.5 ? 0.25 : 0.75);
        expect(landing(due!, 16)).toBeCloseTo(16.25);
      }
    }
  });

  it('samples the curve at the landing and alternates styles even with a constant random source', () => {
    const director = new Director(() => 0);
    const intensity = new Float32Array(60 * INTENSITY_RATE);
    intensity[16 * INTENSITY_RATE + 1] = 1;
    director.setTrack({ ...track(120), beatOffset: 0.5 / INTENSITY_RATE, intensity });
    director.frame(0, 0, true);
    expect(director.plan?.energy).toBeCloseTo(0.5);
    expect(director.plan?.transition).toMatchObject({ style: 'zoom', seconds: 2, landing: 0.5 });
    const first = director.frame(15.1, 15.1, true)!;
    director.changed(first.transition.style);
    expect(director.plan?.transition).toMatchObject({ style: 'melt', seconds: 4, landing: 0.5 });
    const second = director.frame(30.1, 30.1, true)!;
    director.changed(second.transition.style);
    expect(director.plan?.transition).toMatchObject({ style: 'luma', seconds: 4, landing: 0.5 });
  });
});
