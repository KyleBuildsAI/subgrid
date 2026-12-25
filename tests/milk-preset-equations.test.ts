import { expect, it } from 'vitest';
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
const names = ['Aurora Veil', 'Coral Growth', 'Ink Storm', 'Liquid Chrome', 'Neon Mandala', 'Star Drive'];
const presets = BUILTIN_PRESETS.filter(({ entry }) => names.includes(entry.name));

const START = 37; // Seconds. A reused deck has a running clock when the new preset loads.
const DURATION = 600; // Seconds. Exercise ten minutes of accumulated state at both rates.
const QUIET = 4; // Seconds for the last beat to decay before checking the idle state.
const BANDS = ['q1', 'q2', 'q3', 'q4']; // Kick, sustained bass, snare and treble envelopes.

function checkMesh(equations: Equations, width: number, height: number): void {
  const { perFrame: frame, perVertex: vertex } = equations.globalPools;
  for (const [name, input] of Object.entries(frame)) {
    if (vertex[name]) vertex[name].value = input.value;
  }
  vertex.meshx.value = width;
  vertex.meshy.value = height;
  equations.pixel_eqs_initialize_array(width, height);
  equations.pixel_eqs_wasm(!!equations.pixel_eqs, width, height, frame.time.value, frame.warpanimspeed.value, frame.warpscale.value, 1, 9 / 16);
  const uv = equations.pixel_eqs_get_array();
  let furthest = 0;
  for (let row = 0, i = 0; row <= height; row++) {
    for (let column = 0; column <= width; column++) {
      const dx = uv[i++] - column / width;
      const dy = uv[i++] - (1 - row / height);
      furthest = Math.max(furthest, Math.abs(dx), Math.abs(dy));
    }
  }
  // Stationary meshes defeat smooth motion. A non-finite coordinate anywhere poisons the maximum.
  expect(furthest).toBeGreaterThan(1e-6);
  expect(furthest).toBeLessThan(1);
}

for (const fps of [MILK_TICK_RATE, 240]) {
  it.each(presets)(`$entry.name runs its equations for ten minutes at ${fps} Hz`, async ({ preset }) => {
    const equations = await compiler.compile(preset);
    const frame = equations.globalPools.perFrame;
    const inputs = { frame: START * fps, time: START, fps, meshx: 96, meshy: 54, aspectx: 1, aspecty: 16 / 9, pixelsx: 1920, pixelsy: 1080 };
    for (const [name, value] of Object.entries(inputs)) frame[name].value = value;
    equations.init_eqs();
    equations.save_qs();
    const motion = ['zoom', 'rot', 'dx', 'dy', 'warp', 'cx', 'cy', 'sx', 'sy', 'zoomexp'].map((name) => frame[name]);
    const defaults = motion.map((input) => input.value);
    // The engine calls frame equations once on load, then restores init registers and mesh defaults each tick.
    equations.frame_eqs();
    expect(frame.q7.value).toBe(0);
    expect(frame.q6.value).toBeCloseTo(MILK_TICK_RATE / fps);
    const bands = BANDS.map((name) => frame[name]);
    const peaks = bands.map(() => 0);
    let minimum = 1;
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
      for (let i = 0; i < bands.length; i++) {
        const level = bands[i].value;
        peaks[i] = Math.max(peaks[i], level);
        minimum = Math.min(minimum, level);
      }
      if (tick % fps === 0) {
        expect(frame.q5.value).toBeCloseTo(seconds, 1);
        expect(frame.q7.value).toBe(1);
        expect(Object.values(frame).every((input) => Number.isFinite(input.value))).toBe(true);
      }
      if (seconds === 2 || seconds === DURATION) {
        for (const [width, height] of Object.values(MILK_MESH_SIZES)) checkMesh(equations, width, height);
      }
    }
    expect(minimum).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < bands.length; i++) {
      expect(peaks[i], BANDS[i]).toBeGreaterThan(0.1);
      expect(peaks[i], BANDS[i]).toBeLessThanOrEqual(1);
      expect(bands[i].value, BANDS[i]).toBeLessThan(0.01);
    }
  });
}

async function loadFrame(slug: string, fps: number) {
  const data = BUILTIN_PRESETS.find(({ entry }) => entry.id === `builtin:${slug}`);
  if (!data) throw new Error(`Missing preset ${slug}`);
  const equations = await compiler.compile(data.preset);
  const frame = equations.globalPools.perFrame;
  frame.fps.value = fps;
  equations.init_eqs();
  equations.save_qs();
  function tick(bass = 1, sustained = 1, mid = 1): void {
    equations.restore_qs();
    frame.bass.value = bass;
    frame.bass_att.value = sustained;
    frame.mid.value = mid;
    equations.frame_eqs();
  }
  return { frame, tick };
}

it.each([60, 240])('Ice Tunnel retains its original decay over one second at %i Hz', async (fps) => {
  const { frame, tick } = await loadFrame('ice-tunnel', fps);
  tick();
  expect(frame.q1.value).toBeCloseTo(0.955);
  expect((frame.q1.value ** frame.q2.value) ** fps).toBeCloseTo(0.955 ** MILK_TICK_RATE, 8);
});

it.each([60, 240])('Coral Growth keeps waves alive across kicks and crosses the diagonal radius in one drop beat at %i Hz', async (fps) => {
  const { frame, tick } = await loadFrame('coral-growth', fps);
  for (let i = 0; i < fps / 2; i++) tick();
  const first = frame.q9.value;
  expect(first).toBeGreaterThan(0.45);
  tick(2.5, 1.2);
  expect(frame.q9.value).toBe(0);
  expect(frame.q11.value).toBeCloseTo(first);
  for (let i = 0; i < fps / 4; i++) tick();
  expect(frame.q11.value).toBeGreaterThan(first);
  expect(frame.q9.value).toBeGreaterThan(0.3);

  // A snare and sustained bass in the breakdown must not restart the front.
  tick(1.7, 1.2, 6);
  expect(frame.q9.value).toBeGreaterThan(0.3);
  for (let i = 0; i < fps * 2; i++) tick(1.65, 1.6);
  expect(frame.q13.value).toBeLessThan(1);
  tick(3.1, 1.4, 2.3);
  expect(frame.q9.value).toBe(0);
  const beatSeconds = 60 / 174;
  let furthest = 0;
  for (let i = 0; i < Math.floor(beatSeconds * fps); i++) {
    tick();
    furthest = Math.max(furthest, frame.q9.value);
  }
  expect(furthest).toBeGreaterThanOrEqual(1);
});
