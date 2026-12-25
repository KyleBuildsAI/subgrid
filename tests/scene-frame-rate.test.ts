import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame, type VizFrame } from '../src/viz/frame';
import type { SceneColors } from '../src/viz/scene-types';
import { GridScene } from '../src/viz/scenes/grid';
import { MagneticScene } from '../src/viz/scenes/magnetic';
import { OrbitScene } from '../src/viz/scenes/orbit';
import { PulseScene } from '../src/viz/scenes/pulse';

/**
 * The native scenes must look the same on a 60 Hz and a 240 Hz display. Each test plays the same
 * audio features into a scene at different frame rates and compares what the scene has built.
 */

const colors: SceneColors = {
  main: new THREE.Color('#9dff1e'),
  hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'),
  background: new THREE.Color('#030402'),
};

/** 21 frames at 60 Hz, so every kick falls on a frame of each tested display rate that divides 240. */
const KICK_EVERY = 21 / 60;
/** A moment that is a whole number of frames at 60, 120, 144 and 240 Hz and at which no echo layer is replaying a kick onset. */
const COMPARE_AT = 37 / 12;

interface RibbonState {
  points: Float32Array;
  mesh: { visible: boolean };
}

/**
 * Feeds `seconds` of features to `step`, one call per frame. Kicks are handled the way the
 * feature extractor does it: the envelope decays by the frame time, then a kick whose time has
 * come sets it to full and counts up.
 */
function play(hz: number, seconds: number, step: (frame: VizFrame, time: number) => void, firstKick = 0): void {
  const f = createFrame();
  const dt = 1 / hz;
  f.playing = true;
  f.hasGrid = true;
  f.bpm = 60 / KICK_EVERY;
  f.intensity = 0.7;
  let nextKick = firstKick;
  const frames = Math.round(hz * seconds);
  for (let i = 1; i <= frames; i++) {
    const t = i * dt;
    f.dt = dt;
    f.time = t;
    f.kick *= Math.exp(-dt / 0.16);
    while (nextKick <= t + 1e-9) {
      f.kick = 1;
      f.kickCount++;
      nextKick += KICK_EVERY;
    }
    const position = t / KICK_EVERY + 1e-9;
    f.beat = Math.floor(position);
    f.beatPhase = position - f.beat;
    f.barBeat = f.beat % 4;
    f.bar = Math.floor(f.beat / 4);
    f.sub = 0.5 + 0.4 * Math.sin(t * 2.1);
    f.bass = 0.5 + 0.4 * Math.sin(t * 1.7 + 1);
    f.mid = 0.5 + 0.3 * Math.sin(t * 1.3 + 2);
    for (let band = 0; band < f.spectrum.length; band++) f.spectrum[band] = 0.5 + 0.45 * Math.sin(band * 0.21 + t * 0.9);
    step(f, t);
  }
}

function largestDifference(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
}

describe('MagneticScene', () => {
  const layersAfter = (hz: number, seconds: number): Float32Array[] => {
    const scene = new MagneticScene();
    play(hz, seconds, (f, t) => scene.update(f, t, colors, 1));
    return (scene as unknown as { ribbons: RibbonState[] }).ribbons.map((ribbon) => Float32Array.from(ribbon.points));
  };

  it.each([120, 240])('builds the same echo stack at 60 and %i frames per second', (hz) => {
    const reference = layersAfter(60, COMPARE_AT);
    const layers = layersAfter(hz, COMPARE_AT);
    expect(layers).toHaveLength(reference.length);
    for (let i = 0; i < layers.length; i++) expect(largestDifference(layers[i], reference[i])).toBeLessThan(1e-3);
  });

  it('stays close at a display rate that does not divide into the kick times', () => {
    const reference = layersAfter(60, COMPARE_AT);
    const layers = layersAfter(144, COMPARE_AT);
    // A kick is noticed up to one 144 Hz frame late, which shifts its envelope a little.
    for (let i = 0; i < layers.length; i++) expect(largestDifference(layers[i], reference[i])).toBeLessThan(0.05);
  });

  it.each([60, 144, 240])('lets a kick reach layer 6 after 0.3 s at %i frames per second', (hz) => {
    const scene = new MagneticScene();
    const ribbons = (scene as unknown as { ribbons: RibbonState[] }).ribbons;
    const kickAt = 1.05;
    let previous = Number.NaN;
    let arrival = Number.NaN;
    play(
      hz,
      2,
      (f, t) => {
        scene.update(f, t, colors, 1);
        // Point 0 of a layer sits straight above the centre, so its height follows the layer's radius.
        const height = ribbons[6].points[1];
        if (Number.isNaN(arrival) && height - previous > 0.1) arrival = t;
        previous = height;
      },
      kickAt,
    );
    // The first frame at or after the kick starts it and it shows on layer 6 six times 50 ms later,
    // give or take the frame the echo is blended across. Counting frames instead would give 1.125 s at 240 Hz.
    const noticed = Math.ceil(kickAt * hz - 1e-6) / hz;
    expect(Math.abs(arrival - (noticed + 0.3))).toBeLessThanOrEqual(1 / hz + 1e-6);
  });
});

describe('GridScene', () => {
  const stateAfter = (hz: number) => {
    const scene = new GridScene();
    play(hz, 3, (f, t) => scene.update(f, t, colors, 1));
    const inner = scene as unknown as { lines: RibbonState[]; rows: THREE.Group; head: number };
    return { head: inner.head, scroll: inner.rows.position.z, stretch: inner.rows.scale.y, rows: inner.lines.map((line) => Float32Array.from(line.points)) };
  };

  it.each([120, 240])('has scrolled as far and holds the same rows at 60 and %i frames per second', (hz) => {
    const reference = stateAfter(60);
    const state = stateAfter(hz);
    expect(state.head).toBe(reference.head);
    expect(state.scroll).toBeCloseTo(reference.scroll, 6);
    expect(state.stretch).toBeCloseTo(reference.stretch, 6);
    // A row is captured on the first frame after its time, so its spectrum can be up to one 60 Hz frame older.
    for (let r = 0; r < state.rows.length; r++) expect(largestDifference(state.rows[r], reference.rows[r])).toBeLessThan(0.05);
  });
});

describe('PulseScene', () => {
  const wavesAfter = (hz: number): number[] => {
    const scene = new PulseScene();
    play(hz, 2.95, (f, t) => scene.update(f, t, colors, 1));
    const inner = scene as unknown as { waves: RibbonState[] };
    return inner.waves.filter((wave) => wave.mesh.visible).map((wave) => Math.hypot(wave.points[0], wave.points[1]));
  };

  it.each([120, 240])('puts the shockwave rings in the same place at 60 and %i frames per second', (hz) => {
    const reference = wavesAfter(60);
    const waves = wavesAfter(hz);
    expect(reference.length).toBeGreaterThan(0);
    expect(waves).toHaveLength(reference.length);
    for (let i = 0; i < waves.length; i++) expect(waves[i]).toBeCloseTo(reference[i], 4);
  });
});

describe('OrbitScene', () => {
  const ringsAfter = (hz: number): number[] => {
    const scene = new OrbitScene();
    play(hz, 3, (f, t) => scene.update(f, t, colors, 1));
    const inner = scene as unknown as { rings: { active: boolean; z: number }[] };
    return inner.rings
      .filter((ring) => ring.active)
      .map((ring) => ring.z)
      .sort((a, b) => a - b);
  };

  it.each([120, 240])('has flown its rings as far at 60 and %i frames per second', (hz) => {
    const reference = ringsAfter(60);
    const rings = ringsAfter(hz);
    expect(reference.length).toBeGreaterThan(4);
    expect(rings).toHaveLength(reference.length);
    for (let i = 0; i < rings.length; i++) expect(rings[i]).toBeCloseTo(reference[i], 3);
  });
});
