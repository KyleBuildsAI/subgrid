import { describe, expect, it } from 'vitest';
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

// The public engine requires WebGL. Load just its JS compiler and AssemblyScript mesh loop.
type Compiler = new (rng: { random(): number }) => { compile(preset: MilkPresetJson): Promise<Equations> };
const [PresetCompiler] = Object.values(import.meta.glob<Compiler>('../vendor/butterchurn/src/equations/presetCompiler.js', { eager: true, import: 'default' }));
const compiler = new PresetCompiler({ random: () => 0.5 });
const names = ['Circuit Rush', 'Glitch Mosh', 'Jelly Bloom', 'Magnet Goo', 'Silk Ribbons', 'Thunder Web'];
const presets = BUILTIN_PRESETS.filter(({ entry }) => names.includes(entry.name));

const START = 37; // Seconds. A reused deck has a running clock when the new preset loads.
const DURATION = 600; // Seconds. Exercise ten minutes of accumulated state at both rates.
const QUIET = 4; // Seconds for the last beat to decay before checking the idle state.
const BANDS = ['q1', 'q2', 'q3', 'q4']; // Kick, sustained bass, snare and treble envelopes.
const MOTION = ['zoom', 'rot', 'dx', 'dy', 'warp', 'cx', 'cy', 'sx', 'sy', 'zoomexp'];

/** Furthest a mesh point moves in one tick, as a share of the picture. */
function meshTravel(equations: Equations, width: number, height: number, aspectX: number, aspectY: number): number {
  const { perFrame: frame, perVertex: vertex } = equations.globalPools;
  for (const [name, input] of Object.entries(frame)) {
    if (vertex[name]) vertex[name].value = input.value;
  }
  // Equations see the inverse of the aspect the mesh loop gets.
  if (vertex.aspectx) vertex.aspectx.value = 1 / aspectX;
  if (vertex.aspecty) vertex.aspecty.value = 1 / aspectY;
  vertex.meshx.value = width;
  vertex.meshy.value = height;
  equations.pixel_eqs_initialize_array(width, height);
  equations.pixel_eqs_wasm(!!equations.pixel_eqs, width, height, frame.time.value, frame.warpanimspeed.value, frame.warpscale.value, aspectX, aspectY);
  const uv = equations.pixel_eqs_get_array();
  let furthest = 0;
  for (let row = 0, i = 0; row <= height; row++) {
    for (let column = 0; column <= width; column++) {
      const dx = uv[i++] - column / width;
      const dy = uv[i++] - (1 - row / height);
      furthest = Math.max(furthest, Math.abs(dx), Math.abs(dy));
    }
  }
  return furthest;
}

it('ships all six presets', () => {
  expect(presets.map(({ entry }) => entry.name)).toEqual(names);
});

it.each(presets)('$entry.name follows the mesh and stays within the texture budget', ({ flags, preset, textures }) => {
  expect(flags).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: false });
  expect(textures).toEqual([]);
  for (const [shader, limit] of [[preset.warp, 12], [preset.comp, 24]] as const) {
    expect((String(shader).match(/\btexture(?:2D|3D)?\s*\(/g) ?? []).length).toBeLessThanOrEqual(limit);
  }
});

describe.each([MILK_TICK_RATE, 240])('at %i Hz', (fps) => {
  it.each(presets)('$entry.name runs its equations for ten minutes', async ({ preset }) => {
    const equations = await compiler.compile(preset);
    const frame = equations.globalPools.perFrame;
    const inputs = { frame: START * fps, time: START, fps, meshx: 96, meshy: 54, aspectx: 1, aspecty: 16 / 9, pixelsx: 1920, pixelsy: 1080 };
    for (const [name, value] of Object.entries(inputs)) frame[name].value = value;
    equations.init_eqs();
    equations.save_qs();
    const motion = MOTION.map((name) => frame[name]);
    const defaults = motion.map((input) => input.value);
    equations.frame_eqs();
    expect(frame.q7.value).toBe(0);
    expect(frame.q6.value).toBeCloseTo(MILK_TICK_RATE / fps);
    const bands = BANDS.map((name) => frame[name]);
    const peaks = bands.map(() => 0);
    for (let tick = 1; tick <= DURATION * fps; tick++) {
      const seconds = tick / fps;
      const silent = seconds > DURATION - QUIET;
      frame.frame.value = inputs.frame + tick;
      frame.time.value = START + seconds;
      frame.bass.value = silent ? 0 : seconds % 1 < 0.1 ? 2.5 : 0.7;
      frame.mid.value = silent ? 0 : Math.abs(seconds % 1 - 0.5) < 0.05 ? 2.5 : 0.8;
      frame.treb.value = silent ? 0 : seconds % 0.25 < 0.05 ? 2 : 0.7;
      frame.bass_att.value = silent ? 0 : 1.2;
      frame.mid_att.value = frame.treb_att.value = silent ? 0 : 1;
      equations.restore_qs();
      for (let i = 0; i < motion.length; i++) motion[i].value = defaults[i];
      equations.frame_eqs();
      for (let i = 0; i < bands.length; i++) peaks[i] = Math.max(peaks[i], bands[i].value);
      if (tick % fps === 0) {
        expect(frame.q7.value).toBe(1);
        expect(Object.values(frame).every((input) => Number.isFinite(input.value))).toBe(true);
      }
      if (seconds === 2 || seconds === DURATION) {
        for (const [width, height] of Object.values(MILK_MESH_SIZES)) {
          for (const [aspectX, aspectY] of [[1, 9 / 16], [9 / 16, 1]]) {
            const travel = meshTravel(equations, width, height, aspectX, aspectY);
            // A mesh at rest defeats smooth motion, a wild one tears the picture. NaN fails both.
            expect(travel).toBeGreaterThan(1e-6);
            expect(travel).toBeLessThan(0.1);
          }
        }
      }
    }
    for (let i = 0; i < bands.length; i++) {
      expect(peaks[i], BANDS[i]).toBeGreaterThan(0.1);
      expect(peaks[i], BANDS[i]).toBeLessThanOrEqual(1);
      expect(bands[i].value, BANDS[i]).toBeLessThan(0.01);
    }
  });
});
