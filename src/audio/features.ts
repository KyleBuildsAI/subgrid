import { INTENSITY_RATE, type TrackAnalysis } from './analysis-core';
import type { AudioEngine } from './engine';
import { createFrame, SPECTRUM_BANDS, WAVE_POINTS, type VizFrame } from '../viz/frame';

interface BinRange {
  lo: number;
  hi: number;
  centre: number;
  tilt: number;
}

interface NamedBand {
  key: 'sub' | 'bass' | 'lowMid' | 'mid' | 'high' | 'air';
  lo: number;
  hi: number;
}

const NAMED_BANDS: NamedBand[] = [
  { key: 'sub', lo: 25, hi: 60 },
  { key: 'bass', lo: 60, hi: 160 },
  { key: 'lowMid', lo: 160, hi: 500 },
  { key: 'mid', lo: 500, hi: 2000 },
  { key: 'high', lo: 2000, hi: 6000 },
  { key: 'air', lo: 6000, hi: 16000 },
];

/** Per-band automatic gain: tracks a slowly decaying peak so quiet and loud masters both move the visuals. */
class AutoGain {
  private peak = -60;
  constructor(
    private readonly range: number,
    private readonly decayPerSecond: number,
    private readonly floor: number,
  ) {}
  apply(db: number, dt: number): number {
    this.peak = Math.max(db, this.peak - this.decayPerSecond * dt, this.floor);
    return Math.max(0, Math.min(1, (db - (this.peak - this.range)) / this.range));
  }
  reset(): void {
    this.peak = -60;
  }
}

/**
 * The smoothing rates below were tuned as "share of the gap closed per 60 Hz frame" (rate / 60).
 * This returns the continuous rate that closes the same share in 1/60 s, so the response is
 * unchanged at 60 Hz and identical at every other frame rate.
 */
function tunedRate(perSecondAt60: number): number {
  return -60 * Math.log(1 - Math.min(0.98, perSecondAt60 / 60));
}

/** Share of the remaining gap an exponential approach closes in dt seconds. */
function blend(dt: number, ratePerSecond: number): number {
  return 1 - Math.exp(-dt * ratePerSecond);
}

function approach(current: number, target: number, up: number, down: number): number {
  return current + (target - current) * (target > current ? up : down);
}

const SPECTRUM_ATTACK = tunedRate(45);
const SPECTRUM_RELEASE = tunedRate(9);
const BAND_ATTACK = tunedRate(40);
const BAND_RELEASE_LOW = tunedRate(7);
const BAND_RELEASE = tunedRate(10);
const LEVEL_ATTACK = tunedRate(30);
const LEVEL_RELEASE = tunedRate(6);
const LOUDNESS_ATTACK = tunedRate(40);
const LOUDNESS_RELEASE = tunedRate(5);
const LIVE_INTENSITY_ATTACK = tunedRate(1.2);
const LIVE_INTENSITY_RELEASE = tunedRate(0.6);
const INTENSITY_ATTACK = tunedRate(3);
const INTENSITY_RELEASE = tunedRate(1.5);

/** Flux is the rise of the low-band level per this many seconds, whatever the frame rate. */
const LIVE_HOP = 1 / 60;
/** Seconds of flux history behind the adaptive threshold. */
const LIVE_WINDOW = 1.5;
const LIVE_MIN_FLUX = 0.06;
const LIVE_REFRACTORY = 0.13;
/** Enough slots for LIVE_WINDOW at the shortest hop the detector takes. */
const LIVE_SLOTS = 128;

/**
 * Spectral-flux kick detection for tracks without offline analysis (long mixes).
 * Works in seconds: it measures the rise per LIVE_HOP and keeps LIVE_WINDOW of history, so a
 * 240 Hz display finds the same kicks as a 60 Hz one.
 */
export class LiveKickDetector {
  private readonly flux = new Float64Array(LIVE_SLOTS);
  private readonly span = new Float64Array(LIVE_SLOTS);
  private readonly stamp = new Float64Array(LIVE_SLOTS).fill(Number.NEGATIVE_INFINITY);
  private cursor = 0;
  private clock = 0;
  private pending = 0;
  private prevLow = 0;
  private primed = false;
  private lastKick = Number.NEGATIVE_INFINITY;

  reset(): void {
    this.flux.fill(0);
    this.span.fill(0);
    this.stamp.fill(Number.NEGATIVE_INFINITY);
    this.cursor = 0;
    this.clock = 0;
    this.pending = 0;
    this.prevLow = 0;
    this.primed = false;
    this.lastKick = Number.NEGATIVE_INFINITY;
  }

  /**
   * Feed the low-band level (0..1) once per frame while the track plays.
   * Returns the strength (0..1) of a kick that starts in this frame, or 0.
   */
  step(low: number, dt: number, trackTime: number): number {
    if (!this.primed) {
      // The first level is the reference: whatever was sounding before the reset is not a kick.
      this.primed = true;
      this.prevLow = low;
      return 0;
    }
    this.clock += dt;
    this.pending += dt;
    // Just under one hop, so display rates that do not divide into 60 Hz still step on a steady frame count.
    if (this.pending < LIVE_HOP * 0.875) return 0;
    const flux = (Math.max(0, low - this.prevLow) * LIVE_HOP) / this.pending;
    this.prevLow = low;
    this.flux[this.cursor] = flux;
    this.span[this.cursor] = this.pending;
    this.stamp[this.cursor] = this.clock;
    this.cursor = (this.cursor + 1) % LIVE_SLOTS;
    this.pending = 0;

    // Time-weighted mean and deviation over the window; time not covered yet counts as silence.
    let sum = 0;
    let sumSquares = 0;
    const oldest = this.clock - (LIVE_WINDOW - LIVE_HOP * 0.5);
    for (let i = 0; i < LIVE_SLOTS; i++) {
      if (this.stamp[i] <= oldest) continue;
      sum += this.flux[i] * this.span[i];
      sumSquares += this.flux[i] * this.flux[i] * this.span[i];
    }
    const mean = sum / LIVE_WINDOW;
    const deviation = Math.sqrt(Math.max(0, sumSquares / LIVE_WINDOW - mean * mean));
    if (flux <= LIVE_MIN_FLUX || flux <= mean + 1.8 * deviation) return 0;
    // Distance, not difference: a seek backwards must not mute detection until the old position is reached again.
    if (Math.abs(trackTime - this.lastKick) <= LIVE_REFRACTORY) return 0;
    this.lastKick = trackTime;
    return Math.min(1, 0.4 + flux * 3);
  }
}

/** Index of the first event strictly after time t. */
function firstAfter(times: Float32Array, t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface GridOverride {
  bpm: number;
  offset: number;
  downbeat: number;
}

export class FeatureExtractor {
  readonly frame: VizFrame = createFrame();
  private readonly freq: Float32Array<ArrayBuffer>;
  private readonly time: Float32Array<ArrayBuffer>;
  private readonly ranges: BinRange[] = [];
  private readonly namedBins: { key: NamedBand['key']; lo: number; hi: number }[] = [];
  private readonly rawBands = new Float32Array(SPECTRUM_BANDS);
  private spectrumPeak = -60;
  private readonly bandGains = NAMED_BANDS.map(() => new AutoGain(30, 3, -75));
  private readonly levelGain = new AutoGain(30, 3, -70);

  private analysis: TrackAnalysis | null = null;
  private grid: GridOverride | null = null;
  private lastTime = 0;
  private lastStamp = performance.now();
  private kickIndex = 0;
  private snareIndex = 0;
  private dropIndex = 0;

  private readonly liveKicks = new LiveKickDetector();
  private liveIntensity = 0;

  constructor(private readonly engine: AudioEngine) {
    const analyser = engine.analyser;
    this.freq = new Float32Array(analyser.frequencyBinCount);
    this.time = new Float32Array(analyser.fftSize);
    const binHz = engine.ctx.sampleRate / analyser.fftSize;
    const minHz = 25;
    const maxHz = 16000;
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      const loHz = minHz * Math.pow(maxHz / minHz, b / SPECTRUM_BANDS);
      const hiHz = minHz * Math.pow(maxHz / minHz, (b + 1) / SPECTRUM_BANDS);
      const centreHz = Math.sqrt(loHz * hiHz);
      this.ranges.push({
        lo: Math.max(1, Math.floor(loHz / binHz)),
        hi: Math.min(this.freq.length - 1, Math.ceil(hiHz / binHz)),
        centre: centreHz / binHz,
        // Music falls off roughly 3 dB per octave; tilt it back so highs are visible.
        tilt: 2.5 * Math.log2(centreHz / 120),
      });
    }
    for (const band of NAMED_BANDS) {
      this.namedBins.push({
        key: band.key,
        lo: Math.max(1, Math.floor(band.lo / binHz)),
        hi: Math.min(this.freq.length - 1, Math.ceil(band.hi / binHz)),
      });
    }
  }

  setAnalysis(analysis: TrackAnalysis | null): void {
    this.analysis = analysis;
    this.grid = analysis && analysis.bpm ? { bpm: analysis.bpm, offset: analysis.beatOffset, downbeat: analysis.downbeat } : null;
    this.reposition(this.engine.audiblePosition);
  }

  setGrid(grid: GridOverride | null): void {
    this.grid = grid;
  }

  getGrid(): GridOverride | null {
    return this.grid;
  }

  /** Clears hit state for a new track. */
  reset(): void {
    this.analysis = null;
    this.grid = null;
    this.kickIndex = this.snareIndex = this.dropIndex = 0;
    this.lastTime = 0;
    this.liveKicks.reset();
    this.spectrumPeak = -60;
    for (const g of this.bandGains) g.reset();
    this.levelGain.reset();
    const f = this.frame;
    f.kick = f.snare = f.drop = 0;
    f.spectrum.fill(0);
  }

  private reposition(t: number): void {
    const a = this.analysis;
    if (!a) return;
    this.kickIndex = firstAfter(a.kicks, t);
    this.snareIndex = firstAfter(a.snares, t);
    this.dropIndex = firstAfter(a.drops, t);
    this.lastTime = t;
  }

  /**
   * Call once per presented frame. Pass the animation-frame timestamp (milliseconds) when there
   * is one, so dt follows the display's cadence instead of the moment the callback started.
   */
  compute(now: number = performance.now()): VizFrame {
    const f = this.frame;
    const dt = Math.max(0.001, Math.min(0.1, (now - this.lastStamp) / 1000));
    this.lastStamp = now;
    const t = this.engine.audiblePosition;
    const playing = this.engine.playing;
    f.dt = dt;
    f.time = t;
    f.playing = playing;

    this.computeSpectrum(dt);
    this.computeBands(dt);
    this.computeWave();

    f.kick *= Math.exp(-dt / 0.16);
    f.snare *= Math.exp(-dt / 0.11);
    f.drop *= Math.exp(-dt / 1.4);

    if (this.analysis) this.analysedHits(t);
    else this.liveHits(t);
    this.lastTime = t;

    this.computeBeat(t);
    this.computeIntensity(t, dt);
    return f;
  }

  private computeSpectrum(dt: number): void {
    const f = this.frame;
    this.engine.analyser.getFloatFrequencyData(this.freq);
    const raw = this.rawBands;
    let frameMax = -140;
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      const r = this.ranges[b];
      let db: number;
      if (r.hi - r.lo < 1) {
        const i = Math.floor(r.centre);
        const frac = r.centre - i;
        const a = this.freq[i] ?? -140;
        const c = this.freq[i + 1] ?? a;
        db = a + (c - a) * frac;
      } else {
        db = -140;
        for (let i = r.lo; i <= r.hi; i++) if (this.freq[i] > db) db = this.freq[i];
      }
      if (!Number.isFinite(db)) db = -140;
      db += r.tilt;
      raw[b] = db;
      if (db > frameMax) frameMax = db;
    }
    // One gain for the whole spectrum (tracks the loudest band) so its shape is preserved.
    this.spectrumPeak = Math.max(frameMax, this.spectrumPeak - 3 * dt, -70);
    const range = 38;
    const up = blend(dt, SPECTRUM_ATTACK);
    const down = blend(dt, SPECTRUM_RELEASE);
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      const norm = Math.max(0, Math.min(1, (raw[b] - (this.spectrumPeak - range)) / range));
      f.spectrum[b] = approach(f.spectrum[b], Math.pow(norm, 1.35), up, down);
    }
  }

  private computeBands(dt: number): void {
    const f = this.frame;
    const up = blend(dt, BAND_ATTACK);
    const downLow = blend(dt, BAND_RELEASE_LOW);
    const down = blend(dt, BAND_RELEASE);
    for (let n = 0; n < this.namedBins.length; n++) {
      const { key, lo, hi } = this.namedBins[n];
      let power = 0;
      for (let i = lo; i <= hi; i++) power += Math.pow(10, (this.freq[i] ?? -140) / 10);
      const db = 10 * Math.log10(power + 1e-14);
      const v = this.bandGains[n].apply(db, dt);
      f[key] = approach(f[key], v, up, key === 'sub' || key === 'bass' ? downLow : down);
    }
  }

  private computeWave(): void {
    const f = this.frame;
    this.engine.analyser.getFloatTimeDomainData(this.time);
    const step = Math.floor(this.time.length / WAVE_POINTS);
    let sum = 0;
    for (let i = 0; i < WAVE_POINTS; i++) {
      const v = this.time[i * step];
      f.wave[i] = v;
    }
    for (let i = 0; i < this.time.length; i++) sum += this.time[i] * this.time[i];
    const rmsDb = 10 * Math.log10(sum / this.time.length + 1e-12);
    f.level = approach(f.level, this.levelGain.apply(rmsDb, f.dt), blend(f.dt, LEVEL_ATTACK), blend(f.dt, LEVEL_RELEASE));
    const absolute = Math.max(0, Math.min(1, (rmsDb + 48) / 48));
    f.loudness = approach(f.loudness, absolute, blend(f.dt, LOUDNESS_ATTACK), blend(f.dt, LOUDNESS_RELEASE));
  }

  private analysedHits(t: number): void {
    const a = this.analysis;
    const f = this.frame;
    if (!a) return;
    if (t < this.lastTime - 0.03 || t > this.lastTime + 0.5) {
      this.reposition(t);
      return;
    }
    while (this.kickIndex < a.kicks.length && a.kicks[this.kickIndex] <= t) {
      f.kick = Math.max(f.kick, 0.35 + 0.65 * a.kickStrength[this.kickIndex]);
      f.kickCount++;
      this.kickIndex++;
    }
    while (this.snareIndex < a.snares.length && a.snares[this.snareIndex] <= t) {
      f.snare = Math.max(f.snare, 0.35 + 0.65 * a.snareStrength[this.snareIndex]);
      f.snareCount++;
      this.snareIndex++;
    }
    while (this.dropIndex < a.drops.length && a.drops[this.dropIndex] <= t) {
      f.drop = 1;
      f.dropCount++;
      this.dropIndex++;
    }
  }

  private liveHits(t: number): void {
    const f = this.frame;
    if (!f.playing) return;
    const strength = this.liveKicks.step((f.sub + f.bass) / 2, f.dt, t);
    if (strength <= 0) return;
    f.kick = Math.max(f.kick, strength);
    f.kickCount++;
  }

  private computeBeat(t: number): void {
    const f = this.frame;
    const g = this.grid;
    if (g && g.bpm > 0) {
      const period = 60 / g.bpm;
      const position = (t - g.offset) / period;
      const beat = Math.floor(position);
      f.bpm = g.bpm;
      f.hasGrid = true;
      f.beat = beat;
      f.beatPhase = position - beat;
      const fromBar = beat - g.downbeat;
      f.barBeat = ((fromBar % 4) + 4) % 4;
      f.bar = Math.floor(fromBar / 4);
    } else {
      f.bpm = 0;
      f.hasGrid = false;
      f.beat = f.kickCount;
      f.beatPhase = 1 - Math.min(1, f.kick);
      f.barBeat = f.kickCount % 4;
      f.bar = Math.floor(f.kickCount / 4);
    }
  }

  private computeIntensity(t: number, dt: number): void {
    const f = this.frame;
    const a = this.analysis;
    this.liveIntensity = approach(this.liveIntensity, f.playing ? f.level : 0, blend(dt, LIVE_INTENSITY_ATTACK), blend(dt, LIVE_INTENSITY_RELEASE));
    let target = this.liveIntensity;
    if (a && a.intensity.length > 1) {
      const x = Math.max(0, Math.min(a.intensity.length - 1.001, t * INTENSITY_RATE));
      const i = Math.floor(x);
      const offline = a.intensity[i] + (a.intensity[i + 1] - a.intensity[i]) * (x - i);
      target = f.playing ? 0.75 * offline + 0.25 * this.liveIntensity : 0;
    }
    f.intensity = approach(f.intensity, target, blend(dt, INTENSITY_ATTACK), blend(dt, INTENSITY_RELEASE));
  }
}
