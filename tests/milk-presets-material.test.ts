import { describe, expect, it } from 'vitest';
import { VisualList } from '../src/app/visual-list';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import { MILK_MESH_SIZES, MILK_TICK_RATE, type MilkPresetJson } from '../src/milk/milk-types';

type Pool = Record<string, WebAssembly.Global<'f64'>>;

interface Equations {
  globalPools: { perFrame: Pool; perVertex: Pool };
  init_eqs(): void;
  frame_eqs(): void;
  save_qs(): void;
  restore_qs(): void;
  pixel_eqs?: () => void;
  pixel_eqs_initialize_array(width: number, height: number): void;
  pixel_eqs_get_array(): Float32Array;
  pixel_eqs_wasm(enabled: boolean, width: number, height: number, time: number, speed: number, scale: number, aspectX: number, aspectY: number): void;
}

// The engine itself needs WebGL. Its compiler and mesh loop run anywhere.
type Compiler = new (rng: { random(): number }) => { compile(preset: MilkPresetJson): Promise<Equations> };
const [PresetCompiler] = Object.values(import.meta.glob<Compiler>('../vendor/butterchurn/src/equations/presetCompiler.js', { eager: true, import: 'default' }));
const compiler = new PresetCompiler({ random: () => 0.5 });
const names = ['Ember Rain', 'Honey Hive', 'Julia Feather', 'Moire Pulse', 'Stained Voronoi', 'Toxic Smoke'];
const presets = names.map((name) => {
  const found = BUILTIN_PRESETS.find(({ entry }) => entry.name === name);
  if (!found) throw new Error(`Missing preset ${name}`);
  return found;
});

const START = 37; // Seconds on the clock of a deck that has been running before the preset loads.
const DURATION = 600; // Seconds. Long enough for every accumulator to wrap and every spring to settle.
const QUIET = 5; // Seconds without sound at the end, for the envelopes to die away.
/** Farthest a point may travel in one tick, as a share of the picture. Smooth motion stops following at 0.2. */
const FARTHEST_STEP = 0.05;

async function run(preset: MilkPresetJson, fps: number, seconds: number, check: (frame: Pool, tick: number) => void): Promise<Equations> {
  const equations = await compiler.compile(preset);
  const frame = equations.globalPools.perFrame;
  const inputs = { frame: START * fps, time: START, fps, meshx: 96, meshy: 54, aspectx: 1, aspecty: 16 / 9, pixelsx: 1920, pixelsy: 1080 };
  for (const [name, value] of Object.entries(inputs)) frame[name].value = value;
  equations.init_eqs();
  equations.save_qs();
  const motion = ['zoom', 'rot', 'dx', 'dy', 'warp', 'cx', 'cy', 'sx', 'sy', 'zoomexp'].map((name) => frame[name]);
  const defaults = motion.map((input) => input.value);
  for (let tick = 1; tick <= seconds * fps; tick++) {
    const now = tick / fps;
    const silent = now > seconds - QUIET;
    frame.frame.value = inputs.frame + tick;
    frame.time.value = START + now;
    frame.bass.value = silent ? 0 : now % 1 < 0.1 ? 2.5 : 0.7;
    frame.mid.value = silent ? 0 : Math.abs(now % 1 - 0.5) < 0.05 ? 2.5 : 0.8;
    frame.treb.value = silent ? 0 : now % 0.25 < 0.05 ? 2 : 0.7;
    frame.bass_att.value = silent ? 0 : 1.2;
    frame.mid_att.value = frame.treb_att.value = silent ? 0 : 1;
    equations.restore_qs();
    motion.forEach((input, i) => { input.value = defaults[i]; });
    equations.frame_eqs();
    check(frame, tick);
  }
  return equations;
}

function farthestStep(equations: Equations, width: number, height: number): number {
  const { perFrame: frame, perVertex: vertex } = equations.globalPools;
  for (const [name, input] of Object.entries(frame)) if (vertex[name]) vertex[name].value = input.value;
  vertex.meshx.value = width;
  vertex.meshy.value = height;
  equations.pixel_eqs_initialize_array(width, height);
  equations.pixel_eqs_wasm(!!equations.pixel_eqs, width, height, frame.time.value, frame.warpanimspeed.value, frame.warpscale.value, 1, 9 / 16);
  const uv = equations.pixel_eqs_get_array();
  let farthest = 0;
  for (let row = 0, i = 0; row <= height; row++) {
    for (let column = 0; column <= width; column++) farthest = Math.max(farthest, Math.abs(uv[i++] - column / width), Math.abs(uv[i++] - (1 - row / height)));
  }
  return farthest;
}

describe('the material presets', () => {
  it.each(presets)('$entry.name stays on the mesh and inside the texture budget', ({ entry, flags, preset }) => {
    expect(flags).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: false });
    for (const [stage, limit] of [['warp', 12], ['comp', 24]] as const) {
      const shader = String(preset[stage as keyof MilkPresetJson]);
      // The final picture may use the feedback image directly or through its blurred copies.
      expect(shader, `${entry.name} ${stage}`).toMatch(stage === 'warp' ? /texture\(sampler_main,/ : /texture\(sampler_(main|blur\d),/);
      expect(shader.match(/\btexture\s*\(/g)?.length, `${entry.name} ${stage}`).toBeLessThanOrEqual(limit);
    }
  });

  it.each(presets)('$entry.name has an energy for the automatic show', ({ entry }) => {
    const library = { entries: BUILTIN_PRESETS.map((item) => item.entry), isFailed: () => false, markFailed: (id: string, message: string) => ({ id, message }), clearFailure: () => undefined };
    expect(new VisualList(library).entry(entry.id)?.energy).toBeGreaterThan(0);
  });

  for (const fps of [MILK_TICK_RATE, 240]) {
    it.each(presets)(`$entry.name runs its equations for ten minutes at ${fps} Hz`, async ({ preset }) => {
      let largest = 0;
      const equations = await run(preset, fps, DURATION, (frame, tick) => {
        for (let i = 1; i <= 4; i++) largest = Math.max(largest, frame[`q${i}`].value);
        if (tick % fps !== 0) return;
        for (const [name, input] of Object.entries(frame)) if (!Number.isFinite(input.value)) throw new Error(`${name} is ${input.value} after ${tick / fps} s`);
      });
      const frame = equations.globalPools.perFrame;
      expect(largest).toBeGreaterThan(0.5);
      expect(largest).toBeLessThanOrEqual(1);
      for (let i = 1; i <= 4; i++) expect(frame[`q${i}`].value).toBeLessThan(0.01);
      expect(frame.q5.value).toBeCloseTo(DURATION, 1);
      expect(frame.q7.value).toBe(1);
      for (const [width, height] of Object.values(MILK_MESH_SIZES)) {
        const step = farthestStep(equations, width, height);
        expect(step).toBeGreaterThan(1e-6);
        expect(step).toBeLessThan(FARTHEST_STEP);
      }
    });
  }

  it('Julia Feather keeps its multiplier in the range where the spirals are open', async () => {
    const julia = presets[names.indexOf('Julia Feather')];
    await run(julia.preset, MILK_TICK_RATE, DURATION, (frame) => {
      const real = frame.q8.value;
      const imaginary = frame.q9.value;
      const pull = Math.hypot(real, imaginary);
      const bend = Math.atan2(imaginary, real);
      if (pull < 1.03 || pull > 1.11 || bend < 2.85 || bend > 3.01) throw new Error(`multiplier ${pull} at ${bend}`);
    });
  });

  it('Honey Hive never swings its honey out of the cells', async () => {
    const hive = presets[names.indexOf('Honey Hive')];
    let farthest = 0;
    await run(hive.preset, MILK_TICK_RATE, 60, (frame) => {
      farthest = Math.max(farthest, Math.abs(frame.q10.value), Math.abs(frame.q11.value));
    });
    expect(farthest).toBeGreaterThan(0.03);
    expect(farthest).toBeLessThan(0.52);
  });
});
