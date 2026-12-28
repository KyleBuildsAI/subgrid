/**
 * Offline track analysis tuned for bass music (DnB, dubstep, trap, bass house).
 *
 * Pure functions over Float32Arrays so the same code runs in the analysis worker
 * and in Node tests. Input is a mono signal at a reduced sample rate (22.05 kHz).
 */

export const ANALYSIS_SAMPLE_RATE = 22050;
export const HOP = 256;

/** Final tempo is folded into this range: 70 -> 140 (dubstep), 87 -> 174 (DnB). */
export const FOLD_MIN_BPM = 88;
export const FOLD_MAX_BPM = 185;

export interface TrackAnalysis {
  sampleRate: number;
  hop: number;
  frameRate: number;
  duration: number;
  bpm: number | null;
  /** Time in seconds of a reference beat on the grid (any beat). */
  beatOffset: number;
  /** Which beat index modulo 4 starts a bar, relative to beatOffset. */
  downbeat: number;
  tempoConfidence: number;
  kicks: Float32Array;
  kickStrength: Float32Array;
  snares: Float32Array;
  snareStrength: Float32Array;
  drops: Float32Array;
  /** Section energy 0..1 sampled at INTENSITY_RATE. */
  intensity: Float32Array;
  /** Per-frame waveform data, each normalised to 0..1. */
  wavePeak: Float32Array;
  waveLow: Float32Array;
  waveMid: Float32Array;
  waveHigh: Float32Array;
}

export const INTENSITY_RATE = 10;

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

type FilterType = 'lowpass' | 'highpass' | 'bandpass';

/** RBJ audio-EQ-cookbook biquad coefficients. */
export function biquad(type: FilterType, frequency: number, q: number, sampleRate: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * frequency) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'lowpass') {
    b0 = (1 - cosW) / 2;
    b1 = 1 - cosW;
    b2 = (1 - cosW) / 2;
  } else if (type === 'highpass') {
    b0 = (1 + cosW) / 2;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) / 2;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cosW) / a0, a2: (1 - alpha) / a0 };
}

/** The worker runs to completion. When a worker cannot start, the player
 * can yield between the same operations without changing sample order. */
function finish<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export function applyBiquad(input: Float32Array, c: BiquadCoeffs, output = new Float32Array(input.length)): Float32Array {
  return finish(filterBlocks(input, c, output));
}

function* filterBlocks(input: Float32Array, c: BiquadCoeffs, output = new Float32Array(input.length)): Generator<void, Float32Array> {
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < input.length;) {
    const end = Math.min(input.length, i + 32768);
    for (; i < end; i++) {
      const x = input[i];
      const y = c.b0 * x + z1;
      z1 = c.b1 * x - c.a1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      output[i] = y;
    }
    yield;
  }
  return output;
}

export interface Bands {
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
}

/** Each band has two stages. Read a sample before overwriting it in the
 * second stage, so one array can hold either the intermediate or the result. */
function filters(mono: Float32Array, sampleRate: number) {
  const pass = (a: BiquadCoeffs, b = a) => function* (out = new Float32Array(mono.length)) {
    yield* filterBlocks(mono, a, out);
    return yield* filterBlocks(out, b, out);
  };
  return {
    low: pass(biquad('lowpass', 150, 0.707, sampleRate)),
    mid: pass(biquad('highpass', 1200, 0.707, sampleRate), biquad('lowpass', 5000, 0.707, sampleRate)),
    high: pass(biquad('highpass', 7000, 0.707, sampleRate)),
    sub: pass(biquad('lowpass', 100, 0.707, sampleRate)),
  };
}

/** Kick/sub band, snare/clap crack band, hat/air band. */
export function splitBands(mono: Float32Array, sampleRate: number): Bands {
  const band = filters(mono, sampleRate);
  return { low: finish(band.low()), mid: finish(band.mid()), high: finish(band.high()) };
}

export function frameRms(signal: Float32Array, hop: number): Float32Array {
  return finish(rmsBlocks(signal, hop));
}

function* rmsBlocks(signal: Float32Array, hop: number): Generator<void, Float32Array> {
  const frames = Math.floor(signal.length / hop);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    if (f % 128 === 0) yield;
    let sum = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i++) sum += signal[i] * signal[i];
    out[f] = Math.sqrt(sum / hop);
  }
  return out;
}

/**
 * RMS over a trailing window longer than the hop. Low-frequency bands need a
 * window of at least one cycle (35 ms covers ~30 Hz) or the envelope ripples
 * with the waveform's phase.
 */
export function frameRmsWindow(signal: Float32Array, hop: number, window: number): Float32Array {
  return finish(windowBlocks(signal, hop, window));
}

function* windowBlocks(signal: Float32Array, hop: number, window: number): Generator<void, Float32Array> {
  const frames = Math.floor(signal.length / hop);
  // Accumulate the same two prefixes in input order without storing an
  // eight-byte prefix for every sample of a potentially 30-minute mix.
  let leading = 0, trailing = 0, head = 0, tail = 0;
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    if (f % 128 === 0) yield;
    const end = (f + 1) * hop;
    const start = Math.max(0, end - window);
    for (; head < end; head++) leading += signal[head] * signal[head];
    for (; tail < start; tail++) trailing += signal[tail] * signal[tail];
    out[f] = Math.sqrt(Math.max(0, leading - trailing) / (end - start));
  }
  return out;
}

export function framePeak(signal: Float32Array, hop: number): Float32Array {
  return finish(peakBlocks(signal, hop));
}

function* peakBlocks(signal: Float32Array, hop: number): Generator<void, Float32Array> {
  const frames = Math.floor(signal.length / hop);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    if (f % 128 === 0) yield;
    let peak = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i++) {
      const v = Math.abs(signal[i]);
      if (v > peak) peak = v;
    }
    out[f] = peak;
  }
  return out;
}

/** Value at quantile q (0..1) of the array, ignoring values <= floor. */
export function quantile(values: Float32Array, q: number, floor = -Infinity): number {
  const kept: number[] = [];
  const stride = Math.max(1, Math.floor(values.length / 20000));
  for (let i = 0; i < values.length; i += stride) if (values[i] > floor) kept.push(values[i]);
  if (kept.length === 0) return 0;
  kept.sort((a, b) => a - b);
  return kept[Math.min(kept.length - 1, Math.max(0, Math.round(q * (kept.length - 1))))];
}

export function normalise(values: Float32Array, reference: number): Float32Array {
  const out = new Float32Array(values.length);
  if (reference <= 0) return out;
  for (let i = 0; i < values.length; i++) out[i] = Math.min(1, values[i] / reference);
  return out;
}

/**
 * Half-wave rectified difference of linear energy, scaled by the loud level.
 * Used for hit picking: quiet events leaking into a band stay small, unlike in
 * the log domain where any rise from silence looks like a strong onset.
 */
export function linearOnset(envelope: Float32Array): Float32Array {
  const ref = quantile(envelope, 0.99, 0) || 1;
  const out = new Float32Array(envelope.length);
  for (let i = 1; i < envelope.length; i++) out[i] = Math.max(0, envelope[i] - envelope[i - 1]) / ref;
  return out;
}

/** Half-wave rectified difference of log-compressed energy. */
export function onsetEnvelope(envelope: Float32Array): Float32Array {
  const ref = quantile(envelope, 0.99, 0) || 1;
  const n = envelope.length;
  const out = new Float32Array(n);
  let prev = Math.log1p((100 * envelope[0]) / ref);
  for (let i = 1; i < n; i++) {
    const cur = Math.log1p((100 * envelope[i]) / ref);
    out[i] = Math.max(0, cur - prev);
    prev = cur;
  }
  return out;
}

function prefixSums(values: Float32Array): { sum: Float64Array; sq: Float64Array } {
  const sum = new Float64Array(values.length + 1);
  const sq = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) {
    sum[i + 1] = sum[i] + values[i];
    sq[i + 1] = sq[i] + values[i] * values[i];
  }
  return { sum, sq };
}

/** Removes slow trends from an onset function so sustained bass does not mask transients. */
export function localContrast(odf: Float32Array, radius: number): Float32Array {
  const { sum } = prefixSums(odf);
  const out = new Float32Array(odf.length);
  for (let i = 0; i < odf.length; i++) {
    const a = Math.max(0, i - radius);
    const b = Math.min(odf.length, i + radius + 1);
    out[i] = Math.max(0, odf[i] - (sum[b] - sum[a]) / (b - a));
  }
  return out;
}

export function gaussianSmooth(values: Float32Array, sigma: number): Float32Array {
  const radius = Math.ceil(sigma * 3);
  const kernel: number[] = [];
  let total = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel.push(w);
    total += w;
  }
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j >= 0 && j < values.length) acc += values[j] * kernel[k + radius];
    }
    out[i] = acc / total;
  }
  return out;
}

export function foldBpm(bpm: number, min = FOLD_MIN_BPM, max = FOLD_MAX_BPM): number {
  let b = bpm;
  if (!(b > 0) || !Number.isFinite(b)) return b;
  while (b < min) b *= 2;
  while (b >= max) b /= 2;
  return b;
}

/** Linear-interpolated sample of an array at a fractional index. */
function sampleAt(values: Float32Array, index: number): number {
  const i = Math.floor(index);
  if (i < 0 || i >= values.length - 1) return 0;
  const t = index - i;
  return values[i] * (1 - t) + values[i + 1] * t;
}

export interface TempoEstimate {
  /** Best autocorrelation tempo, folded into the bass-music range. */
  bpm: number;
  /** Folded tempo candidates worth fitting: ACF peaks plus metrical relatives. */
  candidates: number[];
  confidence: number;
}

function uniqueTempos(values: number[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    if (!(v > 0) || !Number.isFinite(v)) continue;
    if (!out.some((o) => Math.abs(o - v) / o < 0.015)) out.push(v);
  }
  return out;
}

/**
 * Autocorrelation tempo estimate with harmonic reinforcement, folded into the
 * bass-music range. Returns null when the onset function is flat (ambient, silence).
 */
export function estimateTempo(odf: Float32Array, frameRate: number): TempoEstimate | null {
  return finish(estimateSteps(odf, frameRate));
}

function* estimateSteps(odf: Float32Array, frameRate: number): Generator<void, TempoEstimate | null> {
  const minBpm = 55;
  const maxBpm = 200;
  const lagMin = Math.floor((60 * frameRate) / maxBpm);
  const lagMax = Math.ceil((60 * frameRate) / minBpm);
  const maxLag = lagMax * 4 + 2;
  const n = odf.length;
  if (n < maxLag * 2) return null;

  let mean = 0;
  for (let i = 0; i < n; i++) mean += odf[i];
  mean /= n;
  const centred = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    centred[i] = odf[i] - mean;
    energy += centred[i] * centred[i];
  }
  if (energy <= 1e-9) return null;

  const acf = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    if (lag % 4 === 0) yield;
    let acc = 0;
    for (let i = 0; i + lag < n; i++) acc += centred[i] * centred[i + lag];
    acf[lag] = acc / (n - lag) / (energy / n);
  }

  const score = (lag: number): number =>
    sampleAt(acf, lag) + 0.5 * sampleAt(acf, lag * 2) + 0.33 * sampleAt(acf, lag * 3) + 0.25 * sampleAt(acf, lag * 4);

  const refine = (lag: number): number => {
    const mid = score(lag);
    const left = score(lag - 1);
    const right = score(lag + 1);
    const denom = left - 2 * mid + right;
    const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denom)) : 0;
    return lag + shift;
  };

  const peaks: { lag: number; s: number }[] = [];
  for (let lag = lagMin + 1; lag < lagMax; lag++) {
    const s = score(lag);
    if (s > score(lag - 1) && s >= score(lag + 1)) peaks.push({ lag, s });
  }
  if (peaks.length === 0) return null;
  peaks.sort((a, b) => b.s - a.s);

  const best = foldBpm((60 * frameRate) / refine(peaks[0].lag));
  const metrical = [1, 1.5, 2 / 3, 4 / 3, 3 / 4].map((m) => foldBpm(best * m));
  const fromPeaks = peaks.slice(0, 3).map((p) => foldBpm((60 * frameRate) / refine(p.lag)));
  return {
    bpm: best,
    candidates: uniqueTempos([best, ...metrical, ...fromPeaks]),
    confidence: Math.max(0, Math.min(1, peaks[0].s / 2)),
  };
}

export interface BeatGrid {
  bpm: number;
  /** Phase of the first beat in frames. */
  phase: number;
  score: number;
}

/** Comb score of a beat grid: mean onset strength sampled on every beat. */
function combScore(odf: Float32Array, period: number, phase: number): number {
  let acc = 0;
  let count = 0;
  for (let pos = phase; pos < odf.length - 1; pos += period) {
    acc += sampleAt(odf, pos);
    count++;
  }
  return count > 0 ? acc / count : 0;
}

function bestPhase(odf: Float32Array, period: number, step: number): { phase: number; score: number } {
  let phase = 0;
  let score = -Infinity;
  for (let p = 0; p < period; p += step) {
    const s = combScore(odf, period, p);
    if (s > score) {
      score = s;
      phase = p;
    }
  }
  return { phase, score };
}

/**
 * Refines tempo and phase by maximising the comb score over the whole track.
 * Produced electronic music has a constant, usually whole-number tempo, so the
 * grid can be fitted globally.
 */
export function fitBeatGrid(odf: Float32Array, frameRate: number, bpmGuess: number): BeatGrid {
  return finish(fitSteps(odf, frameRate, bpmGuess));
}

function* fitSteps(odf: Float32Array, frameRate: number, bpmGuess: number): Generator<void, BeatGrid> {
  const smooth = gaussianSmooth(odf, 1.5);
  const evaluate = (bpm: number, phaseStep: number) => {
    const period = (60 * frameRate) / bpm;
    return { bpm, ...bestPhase(smooth, period, phaseStep) };
  };

  let best = evaluate(bpmGuess, 0.5);
  const coarseSpan = bpmGuess * 0.012;
  for (let b = bpmGuess - coarseSpan; b <= bpmGuess + coarseSpan; b += 0.02) {
    yield;
    const r = evaluate(b, 0.5);
    if (r.score > best.score) best = r;
  }
  const fineCentre = best.bpm;
  for (let b = fineCentre - 0.03; b <= fineCentre + 0.03; b += 0.003) {
    yield;
    const r = evaluate(b, 0.25);
    if (r.score > best.score) best = r;
  }

  const rounded = Math.round(best.bpm);
  if (Math.abs(best.bpm - rounded) < 0.06) {
    const r = evaluate(rounded, 0.25);
    if (r.score >= best.score * 0.97) best = r;
  }
  return { bpm: Math.round(best.bpm * 1000) / 1000, phase: best.phase, score: best.score };
}

/**
 * Metrical fit of a fitted grid: the stronger of the beat level and the
 * half-time level. Rejects 3:2 confusions (116 vs 174) that a beat-level comb
 * alone can prefer, while 2:1 relatives fold to the same tempo anyway.
 */
export function metricalScore(odf: Float32Array, frameRate: number, grid: BeatGrid): number {
  const smooth = gaussianSmooth(odf, 1.5);
  const period = (60 * frameRate) / grid.bpm;
  const beatLevel = combScore(smooth, period, grid.phase);
  const halfA = combScore(smooth, period * 2, grid.phase);
  const halfB = combScore(smooth, period * 2, grid.phase + period);
  return Math.max(beatLevel, halfA, halfB);
}

/** Fits every candidate tempo and keeps the one with the best metrical score. */
export function chooseBeatGrid(odf: Float32Array, frameRate: number, candidates: number[]): BeatGrid {
  return finish(chooseSteps(odf, frameRate, candidates));
}

function* chooseSteps(odf: Float32Array, frameRate: number, candidates: number[]): Generator<void, BeatGrid> {
  let best: BeatGrid | null = null;
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const grid = yield* fitSteps(odf, frameRate, candidate);
    const s = metricalScore(odf, frameRate, grid);
    if (s > bestScore * 1.0001) {
      bestScore = s;
      best = grid;
    }
  }
  return best ?? (yield* fitSteps(odf, frameRate, candidates[0]));
}

/**
 * Picks which beat (mod 4) starts a bar: kicks land on the downbeat, snares and
 * claps on the backbeat, and bass re-enters (drops) on bar starts.
 */
export function findDownbeat(lowOdf: Float32Array, midOdf: Float32Array, lowEnv: Float32Array, period: number, phase: number): number {
  const kick = [0, 0, 0, 0];
  const snare = [0, 0, 0, 0];
  const entry = [0, 0, 0, 0];
  const halfBeat = Math.max(1, Math.round(period / 2));
  let k = 0;
  for (let pos = phase; pos < lowOdf.length - halfBeat - 1; pos += period, k++) {
    const slot = k % 4;
    const i = Math.round(pos);
    let kickHere = 0;
    let snareHere = 0;
    for (let d = -2; d <= 2; d++) {
      kickHere = Math.max(kickHere, lowOdf[i + d] ?? 0);
      snareHere = Math.max(snareHere, midOdf[i + d] ?? 0);
    }
    kick[slot] += kickHere;
    snare[slot] += snareHere;
    if (i - halfBeat >= 0) entry[slot] += Math.max(0, (lowEnv[i + halfBeat] ?? 0) - (lowEnv[i - halfBeat] ?? 0));
  }
  const norm = (arr: number[]) => {
    const m = Math.max(...arr);
    return m > 0 ? arr.map((v) => v / m) : arr;
  };
  const kn = norm(kick);
  const sn = norm(snare);
  const en = norm(entry);
  let bestSlot = 0;
  let best = -Infinity;
  for (let s = 0; s < 4; s++) {
    const score = kn[s] - 0.6 * sn[s] + 0.5 * en[s];
    if (score > best) {
      best = score;
      bestSlot = s;
    }
  }
  return bestSlot;
}

export interface PeakOptions {
  windowSeconds: number;
  sensitivity: number;
  minRelative: number;
  refractorySeconds: number;
  /**
   * Attack gate: the band envelope must grow by this factor within 3 frames of
   * the onset start. Separates kick attacks from sub-bass swells and pump-back.
   */
  minJump?: { envelope: Float32Array; ratio: number };
}

/** Typical height of the strongest onsets: the 90th percentile of local maxima. */
function peakReference(odf: Float32Array): number {
  const peaks: number[] = [];
  for (let i = 1; i < odf.length - 1; i++) if (odf[i] > 1e-6 && odf[i] >= odf[i - 1] && odf[i] > odf[i + 1]) peaks.push(odf[i]);
  if (peaks.length === 0) return 1;
  peaks.sort((a, b) => a - b);
  return peaks[Math.floor((peaks.length - 1) * 0.9)];
}

/** Adaptive-threshold peak picking on an onset function. Returns times and strengths. */
export function pickOnsets(odf: Float32Array, frameRate: number, opts: PeakOptions): { times: Float32Array; strengths: Float32Array } {
  const ref = peakReference(odf);
  const jumpFloor = opts.minJump ? 0.15 * quantile(opts.minJump.envelope, 0.95, 0) : 0;
  const { sum, sq } = prefixSums(odf);
  const radius = Math.round(opts.windowSeconds * frameRate);
  const refractory = Math.round(opts.refractorySeconds * frameRate);
  const times: number[] = [];
  const strengths: number[] = [];
  let lastIndex = -Infinity;
  for (let i = 2; i < odf.length - 2; i++) {
    const v = odf[i];
    if (v < ref * opts.minRelative) continue;
    if (v < odf[i - 1] || v < odf[i - 2] || v <= odf[i + 1] || v <= odf[i + 2]) continue;
    const a = Math.max(0, i - radius);
    const b = Math.min(odf.length, i + radius + 1);
    const count = b - a;
    const mean = (sum[b] - sum[a]) / count;
    const variance = Math.max(0, (sq[b] - sq[a]) / count - mean * mean);
    if (v < mean + opts.sensitivity * Math.sqrt(variance)) continue;
    const strength = Math.min(1, v / ref);
    // Backtrack to the start of the rise so the hit lands on the attack, not the steepest point.
    let start = i;
    const maxBack = Math.round(0.06 * frameRate);
    while (start > i - maxBack && start > 1 && odf[start - 1] > v * 0.25) start--;
    if (opts.minJump) {
      const env = opts.minJump.envelope;
      const before = Math.max(jumpFloor, 1e-4, env[start - 1] ?? 0);
      let after = 0;
      const span = Math.round(0.07 * frameRate);
      for (let j = start; j <= Math.min(env.length - 1, start + span); j++) after = Math.max(after, env[j]);
      if (after < before * opts.minJump.ratio) continue;
    }
    if (i - lastIndex < refractory) {
      if (strength > strengths[strengths.length - 1]) {
        times[times.length - 1] = start / frameRate;
        strengths[strengths.length - 1] = strength;
        lastIndex = i;
      }
      continue;
    }
    times.push(start / frameRate);
    strengths.push(strength);
    lastIndex = i;
  }
  return { times: Float32Array.from(times), strengths: Float32Array.from(strengths) };
}

/** Section energy curve 0..1 at INTENSITY_RATE, robust to mastering loudness. */
export function intensityCurve(mono: Float32Array, sampleRate: number): Float32Array {
  return finish(intensitySteps(mono, sampleRate));
}

function* intensitySteps(mono: Float32Array, sampleRate: number): Generator<void, Float32Array> {
  const block = Math.round(sampleRate / INTENSITY_RATE);
  const rms = yield* rmsBlocks(mono, block);
  const db = new Float32Array(rms.length);
  for (let i = 0; i < rms.length; i++) db[i] = 20 * Math.log10(rms[i] + 1e-6);
  const lo = quantile(db, 0.05, -119);
  const hi = quantile(db, 0.98, -119);
  const range = Math.max(6, hi - lo);
  const norm = new Float32Array(db.length);
  for (let i = 0; i < db.length; i++) norm[i] = Math.max(0, Math.min(1, (db[i] - lo) / range));
  return gaussianSmooth(gaussianSmooth(norm, 4), 4);
}

/**
 * Drops: bars where the low band comes back hard after a quieter stretch.
 * Works on bars when a grid exists, otherwise on 2-second windows.
 */
export function findDrops(lowEnv: Float32Array, frameRate: number, grid: { period: number; firstBar: number } | null): Float32Array {
  const unit = grid ? grid.period * 4 : frameRate * 2;
  const start = grid ? grid.firstBar : 0;
  const unitEnergy: number[] = [];
  const unitTime: number[] = [];
  for (let pos = start; pos + unit <= lowEnv.length; pos += unit) {
    let acc = 0;
    const a = Math.max(0, Math.round(pos));
    const b = Math.round(pos + unit);
    for (let i = a; i < b; i++) acc += lowEnv[i];
    unitEnergy.push(acc / Math.max(1, b - a));
    unitTime.push(Math.max(0, pos) / frameRate);
  }
  if (unitEnergy.length < 6) return new Float32Array(0);
  const sorted = [...unitEnergy].sort((x, y) => x - y);
  const loud = sorted[Math.floor(sorted.length * 0.9)] * 0.5;
  const minGap = grid ? 16 : 24;
  const drops: number[] = [];
  let last = -Infinity;
  for (let u = 2; u < unitEnergy.length - 1; u++) {
    const before = (unitEnergy[u - 1] + unitEnergy[u - 2]) / 2;
    const after = (unitEnergy[u] + unitEnergy[u + 1]) / 2;
    if (unitEnergy[u] < loud) continue;
    if (after < before * 1.8 + 1e-6) continue;
    if (u - last < minGap) continue;
    drops.push(unitTime[u]);
    last = u;
  }
  return Float32Array.from(drops);
}

export interface AnalyseOptions {
  bpmHint?: number | null;
}

/** Full pipeline: mono signal in, everything the player and visuals need out. */
export function analyseMono(mono: Float32Array, sampleRate: number, options: AnalyseOptions = {}): TrackAnalysis {
  return finish(analysisSteps(mono, sampleRate, options));
}

export function* analysisSteps(mono: Float32Array, sampleRate: number, options: AnalyseOptions = {}): Generator<void, TrackAnalysis> {
  const frameRate = sampleRate / HOP;
  // A band is no longer needed once its envelope is measured. Reuse the
  // same scratch space for every pass, keeping the input for clock alignment.
  const band = filters(mono, sampleRate);
  const scratch = new Float32Array(mono.length);
  const window = Math.round(sampleRate * 0.035);
  const lowEnv = yield* windowBlocks(yield* band.low(scratch), HOP, window);
  const midEnv = yield* rmsBlocks(yield* band.mid(scratch), HOP);
  const highEnv = yield* rmsBlocks(yield* band.high(scratch), HOP);
  const peak = yield* peakBlocks(mono, HOP);
  yield;

  const lowOdf = onsetEnvelope(lowEnv);
  const midOdf = onsetEnvelope(midEnv);
  const highOdf = onsetEnvelope(highEnv);

  const contrastRadius = Math.round(frameRate * 0.1);
  const tempoOdf = new Float32Array(lowOdf.length);
  const lowC = localContrast(lowOdf, contrastRadius);
  const midC = localContrast(midOdf, contrastRadius);
  const highC = localContrast(highOdf, contrastRadius);
  for (let i = 0; i < tempoOdf.length; i++) tempoOdf[i] = lowC[i] + 0.8 * midC[i] + 0.25 * highC[i];

  // Sub-100 Hz envelope: kicks jump here, snare bodies and hats do not.
  const subEnv = yield* windowBlocks(yield* band.sub(scratch), HOP, window);
  const subOdf = linearOnset(subEnv);
  const midLinOdf = linearOnset(midEnv);

  let bpm: number | null = null;
  let beatOffset = 0;
  let downbeat = 0;
  let tempoConfidence = 0;
  let gridForDrops: { period: number; firstBar: number } | null = null;

  yield;
  const estimate = yield* estimateSteps(tempoOdf, frameRate);
  if (estimate) {
    const hint = options.bpmHint;
    let grid: BeatGrid;
    if (hint && hint > 40 && hint < 300) {
      const related = [estimate.bpm, estimate.bpm * 2, estimate.bpm / 2, (estimate.bpm * 3) / 2, (estimate.bpm * 2) / 3];
      const closest = related.reduce((a, b) => (Math.abs(b - hint) < Math.abs(a - hint) ? b : a));
      grid = yield* fitSteps(tempoOdf, frameRate, Math.abs(closest - hint) / hint < 0.03 ? closest : hint);
    } else {
      grid = yield* chooseSteps(tempoOdf, frameRate, estimate.candidates);
    }
    const period = (60 * frameRate) / grid.bpm;
    bpm = grid.bpm;
    beatOffset = grid.phase / frameRate;
    tempoConfidence = estimate.confidence;
    downbeat = findDownbeat(subOdf, midLinOdf, subEnv, period, grid.phase);
    gridForDrops = { period, firstBar: grid.phase + downbeat * period };
  }

  yield;
  const hitOptions = { windowSeconds: 0.75, sensitivity: 1.5, minRelative: 0.45 };
  // Timing comes from the 150 Hz band (catches the attack); the gate uses the sub band.
  const kicks = pickOnsets(linearOnset(lowEnv), frameRate, {
    ...hitOptions,
    refractorySeconds: 0.15,
    minJump: { envelope: subEnv, ratio: 1.5 },
  });
  yield;
  const snares = pickOnsets(midLinOdf, frameRate, { ...hitOptions, refractorySeconds: 0.1 });

  yield;
  return {
    sampleRate,
    hop: HOP,
    frameRate,
    duration: mono.length / sampleRate,
    bpm,
    beatOffset,
    downbeat,
    tempoConfidence,
    kicks: kicks.times,
    kickStrength: kicks.strengths,
    snares: snares.times,
    snareStrength: snares.strengths,
    drops: findDrops(lowEnv, frameRate, gridForDrops),
    intensity: yield* intensitySteps(mono, sampleRate),
    wavePeak: normalise(peak, quantile(peak, 0.995, 0)),
    waveLow: normalise(lowEnv, quantile(lowEnv, 0.995, 0)),
    waveMid: normalise(midEnv, quantile(midEnv, 0.995, 0)),
    waveHigh: normalise(highEnv, quantile(highEnv, 0.995, 0)),
  };
}

/** Arrays to transfer between the worker and the page. */
export function transferablesOf(a: TrackAnalysis): ArrayBuffer[] {
  return [a.kicks, a.kickStrength, a.snares, a.snareStrength, a.drops, a.intensity, a.wavePeak, a.waveLow, a.waveMid, a.waveHigh].map(
    (arr) => arr.buffer as ArrayBuffer,
  );
}
