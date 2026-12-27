import { expect, it } from 'vitest';
import { Director } from '../src/app/director';
import { Show } from '../src/app/show';
import { DEFAULT_SHOW_SETTINGS, SHOW_PACES, type ShowPace, type StageVisual, type Transition, type VisualFamily, type VisualStage } from '../src/app/visual';
import { VisualList } from '../src/app/visual-list';
import { INTENSITY_RATE, type TrackAnalysis } from '../src/audio/analysis-core';
import { MILK_BUILTIN_GROUP } from '../src/milk/milk-types';

// Five minutes of music, with the occasional extra bar of build before a drop.
const DURATION = 300;
const TRACKS = [
  { bpm: 60, drops: [16, 33, 49, 66], bars: { calm: 8, flow: 4, wild: 2 } },
  { bpm: 126, drops: [32, 65, 97, 130], bars: { calm: 16, flow: 8, wild: 4 } },
  { bpm: 174, drops: [33, 81, 129, 178], bars: { calm: 16, flow: 8, wild: 4 } },
  { bpm: 200, drops: [48, 113, 161, 227], bars: { calm: 16, flow: 8, wild: 4 } },
];
type Track = (typeof TRACKS)[number];

// Bar counts for each tempo at low, medium and high section energy.
const SECTION_BARS: Record<number, Record<ShowPace, [number, number, number]>> = {
  60: { calm: [8, 6, 4], flow: [4, 3, 2], wild: [2, 2, 2] },
  126: { calm: [18, 13, 9], flow: [8, 6, 4], wild: [4, 3, 3] },
  174: { calm: [24, 18, 12], flow: [12, 9, 6], wild: [6, 4, 3] },
  200: { calm: [28, 21, 14], flow: [13, 10, 7], wild: [7, 5, 4] },
};

// These count changes only. The initial cut is outside the measured intervals.
const MEASUREMENTS: Record<number, Record<ShowPace, [number, number]>> = {
  126: { calm: [9, 30.95], flow: [19, 15.45], wild: [38, 7.72] },
  174: { calm: [13, 22.30], flow: [26, 11.14], wild: [53, 5.57] },
};

const ADAPTIVE_MEASUREMENTS: typeof MEASUREMENTS = {
  126: { calm: [13, 20.63], flow: [27, 10.70], wild: [46, 6.39] },
  174: { calm: [13, 21.15], flow: [22, 13.07], wild: [47, 6.30] },
};

function music({ bpm, drops }: Track): TrackAnalysis {
  const bar = 240 / bpm;
  const intensity = new Float32Array(DURATION * INTENSITY_RATE);
  for (let i = 0; i < intensity.length; i++) {
    const position = i / INTENSITY_RATE / bar;
    const last = drops.filter((drop) => drop <= position).at(-1) ?? -Infinity;
    const next = drops.find((drop) => drop > position) ?? Infinity;
    // Loud on the drop, then the groove, a breakdown and an eight-bar build.
    intensity[i] = position - last < 10.5 ? 0.9 : position - last < 18.5 ? 0.5 : 0.15 + 0.75 * Math.max(0, 1 - (next - position) / 8);
  }
  const empty = new Float32Array();
  return {
    bpm, beatOffset: 0, downbeat: 0, duration: DURATION, intensity,
    drops: Float32Array.from(drops, (drop) => drop * bar),
    sampleRate: 22050, hop: 256, frameRate: 22050 / 256, tempoConfidence: 1,
    kicks: empty, kickStrength: empty, snares: empty, snareStrength: empty,
    wavePeak: empty, waveLow: empty, waveMid: empty, waveHigh: empty,
  };
}

function random(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

interface Hit {
  id: string;
  ready: boolean;
  moment: number;
  previous: number;
  start: number;
  transition: Transition;
}

const list = new VisualList({
  entries: [
    ...['acid-lattice', 'ice-tunnel', 'magma-corona', 'prism-gate', 'violet-halo'].map((name) => ({ id: 'builtin:' + name, name, group: MILK_BUILTIN_GROUP })),
    ...Array.from({ length: 7 }, (_, i) => ({ id: 'lib:' + i, name: 'Preset ' + i, group: '' })),
  ],
  isFailed: () => false,
  markFailed: (id, message) => ({ id, message }),
  clearFailure: () => undefined,
});

function visual(id: string): StageVisual {
  const { name, family } = list.entry(id)!;
  if (family === 'scene') return { kind: 'scene', id, name, scene: list.positionOf(id) - 1 };
  const flags = { hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false };
  return { kind: 'preset', id, name, preset: { id, name, body: { flags, preset: { version: 2 }, textures: [] }, textures: [] } };
}

async function play(track: TrackAnalysis, pace: ShowPace, hz: number, seed: number): Promise<Hit[]> {
  const director = new Director(random(seed));
  director.setTrack(track);
  const latency = random(seed + 1);
  const hits: Hit[] = [];
  const failures: string[] = [];
  let previous = 0;
  let time = 0;
  let moment = 0;
  let ready: StageVisual | null = null;
  const pending: { at: number; finish: () => void }[] = [];
  const delay = (seconds: number) => new Promise<void>((finish) => pending.push({ at: time + seconds, finish }));
  const stage: VisualStage = {
    async cue(value) {
      // Seconds of compile or warm-up. Even the shortest phrases have time for these cues.
      await delay(value.kind === 'scene' ? 0.1 * latency() : 1 + 1.1 * latency());
      ready = value;
      return value.kind === 'scene' ? null : { lit: 0.6, white: 0, motion: 0.2 };
    },
    async show(value, transition) {
      if (transition.style !== 'cut' || time > 0) hits.push({ id: value.id, ready: value === ready, moment, previous, start: time, transition });
      ready = null;
      return true;
    },
  };
  const show = new Show({
    stage, list, director, random: random(seed + 2), settings: { ...DEFAULT_SHOW_SETTINGS, pace },
    async load(id) {
      if (time > 0) await delay(0.02 + 0.1 * latency());
      return visual(id);
    },
    onFailure: (message) => failures.push(message),
  });
  // Finish the async load, cue and show continuations before advancing the virtual clock.
  async function settle(): Promise<void> {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  }
  show.start(list.entries[0].id);
  await settle();
  for (let frame = 0; frame < DURATION * hz; frame++) {
    previous = time;
    time = (frame + 0.1 * Math.sin(frame * 2.7)) / hz;
    while (pending.length && pending[0].at <= time) {
      pending.shift()!.finish();
      await settle();
    }
    const before = hits.length;
    moment = director.plan?.time ?? NaN;
    show.frame(time, 1000 + time, true);
    if (hits.length !== before) await settle();
  }
  expect(failures).toEqual([]);
  return hits;
}

function checkTiming(track: Track, analysis: TrackAnalysis, pace: ShowPace, hits: Hit[]): void {
  const beat = 60 / track.bpm;
  const bar = beat * 4;
  const adaptive = analysis.intensity.length > 0;
  // Enumerate the legal bars independently of the frame loop, including omissions before drops.
  const expected: number[] = [];
  let origin = 0;
  for (const drop of [...track.drops, Infinity]) {
    while (origin * bar < DURATION) {
      let spacing = track.bars[pace];
      if (adaptive) {
        const samples = analysis.intensity.subarray(Math.round(origin * bar * INTENSITY_RATE), Math.round((origin + 1) * bar * INTENSITY_RATE));
        const level = samples.reduce((sum, value) => sum + value, 0) / samples.length;
        spacing = SECTION_BARS[track.bpm][pace][level < 1 / 3 ? 0 : level < 2 / 3 ? 1 : 2];
      }
      const line = origin + spacing;
      const guard = Math.min(4, spacing / 2);
      if (line >= drop - guard || line * bar >= DURATION) break;
      expected.push(line);
      origin = line;
    }
    if (Number.isFinite(drop)) expected.push(drop);
    origin = drop;
  }
  expect(hits.map((hit) => Math.round(hit.moment / bar)), track.bpm + ' ' + pace).toEqual(expected);
  for (const [index, hit] of hits.entries()) {
    const { style, seconds, landing } = hit.transition;
    const line = expected[index];
    const drop = track.drops.indexOf(line);
    const target = drop < 0 ? line * bar : analysis.drops[drop];
    const energy = analysis.intensity[Math.round(target * INTENSITY_RATE)] ?? 0.5;
    const high = energy >= 2 / 3;
    const low = energy < 1 / 3;
    const styles = high ? ['shock', 'zoom', 'slice', 'swirl'] : low ? ['melt', 'luma'] : ['zoom', 'luma', 'swirl', 'melt'];
    const length = high ? 2 * beat : low ? Math.min(4, 2 * bar) : bar;
    const lead = drop >= 0 ? Math.min(0.7, beat) : style === 'shock' ? 0 : style === 'slice' ? length : length / 2;
    expect(hit.ready).toBe(true);
    expect(style).not.toBe(hits[index - 1]?.transition.style);
    expect(drop < 0 ? styles : ['slam']).toContain(style);
    expect(hit.moment).toBeCloseTo(target, 6);
    expect(hit.previous).toBeLessThan(target - lead + 1e-9);
    expect(hit.start).toBeGreaterThanOrEqual(target - lead - 1e-9);
    expect(seconds * (1 - landing)).toBeCloseTo(drop >= 0 ? Math.min(1.2, 2 * beat) : length - lead, 6);
    expect(hit.start + seconds * landing).toBeCloseTo(Math.max(hit.start, target), 6);
    expect(Math.abs(hit.start + seconds * landing - target)).toBeLessThanOrEqual(hit.start - hit.previous + 1e-9);
  }
  const measurement = (adaptive ? ADAPTIVE_MEASUREMENTS : MEASUREMENTS)[track.bpm]?.[pace];
  if (measurement) {
    expect(hits.length).toBe(measurement[0]);
    expect((hits.at(-1)!.moment - hits[0].moment) / (hits.length - 1)).toBeCloseTo(measurement[1], 2);
  }
}

it.each([false, true])('lands the same show at 60 and 240 Hz with a separate shuffle for each family (energy curve %s)', async (adaptive) => {
  const counts: Record<VisualFamily, number> = { scene: 0, builtin: 0, library: 0 };
  const sizes: Record<VisualFamily, number> = { scene: 0, builtin: 0, library: 0 };
  for (const entry of list.entries) sizes[entry.family]++;
  let changes = 0;
  for (const track of TRACKS) {
    const analysis = music(track);
    if (!adaptive) analysis.intensity = new Float32Array();
    for (const pace of SHOW_PACES) {
      const seed = track.bpm * 1000 + track.bars[pace];
      const slow = await play(analysis, pace, 60, seed);
      const fast = await play(analysis, pace, 240, seed);
      checkTiming(track, analysis, pace, slow);
      checkTiming(track, analysis, pace, fast);
      expect(fast.map((hit) => hit.moment)).toEqual(slow.map((hit) => hit.moment));
      const rounds = { scene: new Set([list.entries[0].id]), builtin: new Set<string>(), library: new Set<string>() };
      for (const hit of slow) {
        const family = list.entry(hit.id)!.family;
        const round = rounds[family];
        if (round.size === sizes[family]) round.clear();
        expect(round.has(hit.id)).toBe(false);
        round.add(hit.id);
        counts[family]++;
        changes++;
      }
    }
  }
  // Count one run per seed. A tolerance of ten percentage points covers sampling variation.
  expect(changes).toBe(adaptive ? 329 : 327);
  expect(Math.abs(counts.scene / changes - 0.3)).toBeLessThan(0.1);
  expect(Math.abs(counts.builtin / changes - 0.3)).toBeLessThan(0.1);
  expect(Math.abs(counts.library / changes - 0.4)).toBeLessThan(0.1);
});
