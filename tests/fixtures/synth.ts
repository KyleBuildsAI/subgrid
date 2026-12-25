/**
 * Deterministic synthetic bass-music patterns for tests and dev demos.
 * Plain TypeScript with no TS-only runtime syntax so Node can run it directly.
 */

export type Style = 'dnb' | 'dubstep' | 'house';

export interface SynthSpec {
  style: Style;
  bpm: number;
  bars: number;
  introBars: number;
  sampleRate: number;
  seed?: number;
}

interface Pattern {
  kicks: number[];
  snares: number[];
  hatStep: number;
  hatOffset: number;
  bassFreq: number;
  bassWobble: number;
}

const PATTERNS: Record<Style, Pattern> = {
  dnb: { kicks: [0, 2.5], snares: [1, 3], hatStep: 0.5, hatOffset: 0, bassFreq: 46, bassWobble: 0 },
  dubstep: { kicks: [0], snares: [2], hatStep: 0.5, hatOffset: 0, bassFreq: 55, bassWobble: 4 },
  house: { kicks: [0, 1, 2, 3], snares: [1, 3], hatStep: 1, hatOffset: 0.5, bassFreq: 49, bassWobble: 0 },
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pitch-swept kick whose tail lands on the sub note, as producers tune it. */
function addKick(out: Float32Array, start: number, sr: number, tailFreq: number): void {
  const length = Math.floor(0.35 * sr);
  let phase = 0;
  for (let i = 0; i < length && start + i < out.length; i++) {
    const t = i / sr;
    const freq = tailFreq + 110 * Math.exp(-t / 0.03);
    phase += (2 * Math.PI * freq) / sr;
    out[start + i] += 0.9 * Math.exp(-t / 0.12) * Math.sin(phase);
  }
}

function addSnare(out: Float32Array, start: number, sr: number, rand: () => number): void {
  const length = Math.floor(0.2 * sr);
  for (let i = 0; i < length && start + i < out.length; i++) {
    const t = i / sr;
    const noise = (rand() * 2 - 1) * Math.exp(-t / 0.09);
    const tone = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.05);
    out[start + i] += 0.45 * noise + 0.25 * tone;
  }
}

function addHat(out: Float32Array, start: number, sr: number, rand: () => number): void {
  const length = Math.floor(0.05 * sr);
  let prev = 0;
  for (let i = 0; i < length && start + i < out.length; i++) {
    const t = i / sr;
    const n = rand() * 2 - 1;
    out[start + i] += 0.12 * (n - prev) * Math.exp(-t / 0.02);
    prev = n;
  }
}

/** Expected time in seconds of the first full (drop) bar. */
export function dropTime(spec: SynthSpec): number {
  return (spec.introBars * 4 * 60) / spec.bpm;
}

export function synthTrack(spec: SynthSpec): Float32Array {
  const { sampleRate: sr, bpm, bars, introBars } = spec;
  const pattern = PATTERNS[spec.style];
  const rand = mulberry32(spec.seed ?? 7);
  const beat = 60 / bpm;
  const total = Math.ceil(bars * 4 * beat * sr) + sr;
  const out = new Float32Array(total);

  for (let bar = 0; bar < bars; bar++) {
    const barStart = bar * 4 * beat;
    const full = bar >= introBars;
    if (full) for (const k of pattern.kicks) addKick(out, Math.round((barStart + k * beat) * sr), sr, pattern.bassFreq);
    for (const s of pattern.snares) addSnare(out, Math.round((barStart + s * beat) * sr), sr, rand);
    for (let h = pattern.hatOffset; h < 4; h += pattern.hatStep) addHat(out, Math.round((barStart + h * beat) * sr), sr, rand);
  }

  const bassStart = Math.round(dropTime(spec) * sr);
  const bassEnd = Math.round(bars * 4 * beat * sr);
  const kickTimes: number[] = [];
  for (let bar = introBars; bar < bars; bar++) for (const k of pattern.kicks) kickTimes.push((bar * 4 + k) * beat);
  let nextKick = 0;
  let lastKick = -Infinity;
  let phase = 0;
  for (let i = bassStart; i < bassEnd; i++) {
    const t = i / sr;
    while (nextKick < kickTimes.length && kickTimes[nextKick] <= t) lastKick = kickTimes[nextKick++];
    // Sidechain: the sub ducks under each kick, as it does in real bass-music mixes.
    const duck = 1 - 0.9 * Math.exp(-(t - lastKick) / 0.12);
    phase += (2 * Math.PI * pattern.bassFreq) / sr;
    const wobble = pattern.bassWobble > 0 ? 0.5 + 0.5 * Math.sin(2 * Math.PI * (pattern.bassWobble / beat / 4) * t) : 1;
    const offbeatGate = spec.style === 'house' ? (((t / beat) % 1) >= 0.5 ? 1 : 0.15) : 1;
    out[i] += 0.32 * duck * wobble * offbeatGate * Math.sin(phase);
  }

  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const gain = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < out.length; i++) out[i] *= gain;
  return out;
}

/** 16-bit PCM WAV encoder for mono or interleaved stereo float data. */
export function encodeWav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const frames = channels[0].length;
  const numCh = channels.length;
  const dataBytes = frames * numCh * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * 2, true);
  view.setUint16(32, numCh * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}
