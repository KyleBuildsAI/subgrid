/** One frame of audio features that drives every visual. Plain data so it can cross a MessagePort. */
export interface VizFrame {
  time: number;
  dt: number;
  playing: boolean;
  /** 128 log-spaced bands, 25 Hz to 16 kHz, 0..1. */
  spectrum: Float32Array;
  /** 256-point oscilloscope trace, -1..1. */
  wave: Float32Array;
  sub: number;
  bass: number;
  lowMid: number;
  mid: number;
  high: number;
  air: number;
  /** Auto-gained level 0..1 (for visuals). */
  level: number;
  /** Absolute output level 0..1 over -48..0 dBFS (for meters). */
  loudness: number;
  /** Decaying hit envelopes 0..1 and monotonic counters (receivers detect new hits by count). */
  kick: number;
  kickCount: number;
  snare: number;
  snareCount: number;
  drop: number;
  dropCount: number;
  bpm: number;
  hasGrid: boolean;
  beat: number;
  beatPhase: number;
  /** 0..3 position within the bar. */
  barBeat: number;
  bar: number;
  /** Section energy 0..1 (breakdown low, drop high). */
  intensity: number;
}

export const SPECTRUM_BANDS = 128;
export const WAVE_POINTS = 256;

export function createFrame(): VizFrame {
  return {
    time: 0,
    dt: 1 / 60,
    playing: false,
    spectrum: new Float32Array(SPECTRUM_BANDS),
    wave: new Float32Array(WAVE_POINTS),
    sub: 0,
    bass: 0,
    lowMid: 0,
    mid: 0,
    high: 0,
    air: 0,
    level: 0,
    loudness: 0,
    kick: 0,
    kickCount: 0,
    snare: 0,
    snareCount: 0,
    drop: 0,
    dropCount: 0,
    bpm: 0,
    hasGrid: false,
    beat: 0,
    beatPhase: 0,
    barBeat: 0,
    bar: 0,
    intensity: 0,
  };
}

/** Mirrored spectrum lookup: u in 0..1, bass at 0. Linear interpolation between bands. */
export function spectrumAt(spectrum: Float32Array, u: number): number {
  const x = Math.max(0, Math.min(1, u)) * (spectrum.length - 1);
  const i = Math.floor(x);
  const t = x - i;
  const a = spectrum[i];
  const b = spectrum[Math.min(spectrum.length - 1, i + 1)];
  return a + (b - a) * t;
}
