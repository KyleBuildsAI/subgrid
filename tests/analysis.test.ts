import { describe, expect, it } from 'vitest';
import { ANALYSIS_SAMPLE_RATE, analyseMono, foldBpm, framePeak, frameRms, frameRmsWindow, HOP, normalise, quantile, splitBands, type TrackAnalysis } from '../src/audio/analysis-core';
import { dropTime, synthTrack, type SynthSpec } from './fixtures/synth';

const SR = ANALYSIS_SAMPLE_RATE;

function analyse(spec: Omit<SynthSpec, 'sampleRate'>, hint?: number): { a: TrackAnalysis; spec: SynthSpec } {
  const full: SynthSpec = { ...spec, sampleRate: SR };
  return { a: analyseMono(synthTrack(full), SR, { bpmHint: hint ?? null }), spec: full };
}

/** Distance in seconds between the analysed bar grid and the true bar starts. */
function barGridError(a: TrackAnalysis, trueBpm: number): number {
  const beat = 60 / (a.bpm ?? trueBpm);
  const bar = beat * 4;
  const firstBar = a.beatOffset + a.downbeat * beat;
  const mod = ((firstBar % bar) + bar) % bar;
  return Math.min(mod, bar - mod);
}

describe('foldBpm', () => {
  it('folds half-time and double-time into the bass-music range', () => {
    expect(foldBpm(70)).toBe(140);
    expect(foldBpm(87)).toBe(174);
    expect(foldBpm(348)).toBe(174);
    expect(foldBpm(128)).toBe(128);
  });
});

describe('analysis memory', () => {
  it('keeps the same trailing power as a full prefix table, including a partial first window', () => {
    const samples = Float32Array.from({ length: HOP * 40 + 137 }, (_, i) => Math.sin(i * 0.5) + Math.cos(i * 0.02));
    const prefix = new Float64Array(samples.length + 1);
    for (let i = 0; i < samples.length; i++) prefix[i + 1] = prefix[i] + samples[i] * samples[i];
    for (const width of [1, HOP - 1, HOP, 772, samples.length * 2]) {
      const expected = Float32Array.from({ length: Math.floor(samples.length / HOP) }, (_, i) => {
        const end = (i + 1) * HOP;
        const start = Math.max(0, end - width);
        return Math.sqrt((prefix[end] - prefix[start]) / (end - start));
      });
      expect(frameRmsWindow(samples, HOP, width)).toEqual(expected);
    }
  });

  it('matches separate band buffers and preserves the original samples used for clock correction', () => {
    const input = Float32Array.from({ length: SR * 3 + 23 }, (_, i) =>
      0.6 * Math.sin(i * 0.015) + 0.2 * Math.cos(i * 0.54) + 0.1 * Math.cos(i * 2.5));
    const original = input.slice();
    const bands = splitBands(original, SR);
    const wave = (values: Float32Array) => normalise(values, quantile(values, 0.995, 0));
    const result = analyseMono(input, SR);
    expect(result.waveLow).toEqual(wave(frameRmsWindow(bands.low, HOP, Math.round(SR * 0.035))));
    expect(result.waveMid).toEqual(wave(frameRms(bands.mid, HOP)));
    expect(result.waveHigh).toEqual(wave(frameRms(bands.high, HOP)));
    expect(result.wavePeak).toEqual(wave(framePeak(original, HOP)));
    expect(input.every((x, i) => x === original[i])).toBe(true);
  });
});

describe('analyseMono', () => {
  it('locks drum and bass at 174 BPM with the right bar phase and drop', () => {
    const { a, spec } = analyse({ style: 'dnb', bpm: 174, bars: 48, introBars: 8 });
    expect(a.bpm).not.toBeNull();
    expect(Math.abs((a.bpm ?? 0) - 174)).toBeLessThan(0.05);
    expect(barGridError(a, 174)).toBeLessThan(0.03);
    expect(a.drops.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(a.drops[0] - dropTime(spec))).toBeLessThan(0.5);
    const expectedKicks = (spec.bars - spec.introBars) * 2;
    expect(Math.abs(a.kicks.length - expectedKicks)).toBeLessThanOrEqual(expectedKicks * 0.1);
    const expectedSnares = spec.bars * 2;
    expect(Math.abs(a.snares.length - expectedSnares)).toBeLessThanOrEqual(expectedSnares * 0.15);
  });

  it('places kick hits within 25 ms of the true kick onsets', () => {
    const { a, spec } = analyse({ style: 'dnb', bpm: 174, bars: 24, introBars: 8 });
    const beat = 60 / spec.bpm;
    const truth: number[] = [];
    for (let bar = spec.introBars; bar < spec.bars; bar++) for (const k of [0, 2.5]) truth.push((bar * 4 + k) * beat);
    const errors = Array.from(a.kicks).map((t) => Math.min(...truth.map((x) => Math.abs(x - t))));
    errors.sort((x, y) => x - y);
    expect(errors[Math.floor(errors.length * 0.9)]).toBeLessThan(0.025);
  });

  it('reads half-time dubstep as 140 BPM, not 70', () => {
    const { a, spec } = analyse({ style: 'dubstep', bpm: 140, bars: 40, introBars: 8 });
    expect(Math.abs((a.bpm ?? 0) - 140)).toBeLessThan(0.05);
    expect(barGridError(a, 140)).toBeLessThan(0.03);
    expect(Math.abs(a.drops[0] - dropTime(spec))).toBeLessThan(0.5);
  });

  it('locks four-on-the-floor bass house at 128 BPM', () => {
    const { a } = analyse({ style: 'house', bpm: 128, bars: 40, introBars: 8 });
    expect(Math.abs((a.bpm ?? 0) - 128)).toBeLessThan(0.05);
  });

  it('respects a tag BPM hint for octave choice', () => {
    const { a } = analyse({ style: 'dnb', bpm: 174, bars: 32, introBars: 4 }, 87);
    expect(Math.abs((a.bpm ?? 0) - 87)).toBeLessThan(0.05);
  });

  it('returns no tempo and no hits for silence', () => {
    const a = analyseMono(new Float32Array(SR * 20), SR);
    expect(a.bpm).toBeNull();
    expect(a.kicks.length).toBe(0);
    expect(a.drops.length).toBe(0);
  });

  it('produces waveform and intensity data covering the whole track', () => {
    const { a } = analyse({ style: 'dnb', bpm: 174, bars: 24, introBars: 8 });
    expect(a.wavePeak.length).toBe(a.waveLow.length);
    expect(a.wavePeak.length).toBeGreaterThan(0);
    expect(Math.max(...a.wavePeak)).toBeLessThanOrEqual(1);
    expect(a.intensity.length).toBeGreaterThan(a.duration * 9);
    const introLevel = a.intensity[Math.round(2 * 10)];
    const dropLevel = a.intensity[Math.round(20 * 10)];
    expect(dropLevel).toBeGreaterThan(introLevel);
  });
});
