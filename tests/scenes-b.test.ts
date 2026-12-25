import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { PALETTES } from '../src/viz/palette';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { MOMENTS, signal } from '../src/viz/scene-lab';
import { createPose, type VizScene } from '../src/viz/scene-types';
import { FractalScene } from '../src/viz/scenes/fractal';
import { MonolithScene } from '../src/viz/scenes/monolith';
import { ReactorScene } from '../src/viz/scenes/reactor';
import { StacksScene } from '../src/viz/scenes/stacks';
import { shadeAccent } from '../src/viz/scenes/tint';

const colors = {
  main: new THREE.Color(PALETTES[0].main),
  hot: new THREE.Color(PALETTES[0].hot),
  deep: new THREE.Color(PALETTES[0].deep),
  background: new THREE.Color('#030402'),
};
const beat = 60 / 174;
const drop = 72 * beat;
const scenes = [StacksScene, MonolithScene, FractalScene, ReactorScene];

/** Every number a scene keeps on the CPU, with its camera. */
function state(scene: VizScene, time: number): number[] {
  const pose = createPose();
  scene.cameraPose(createFrame(), time, pose);
  const numbers = [...pose.position.toArray(), ...pose.target.toArray(), pose.roll, pose.fov];
  for (const value of Object.values(scene)) {
    if (!(value instanceof THREE.UniformNode)) continue;
    const v = value.value;
    if (typeof v === 'number') numbers.push(v);
    else if (v instanceof THREE.Vector2 || v instanceof THREE.Vector3 || v instanceof THREE.Vector4 || v instanceof THREE.Color) numbers.push(...v.toArray());
  }
  return numbers;
}

function play(scene: VizScene, hz: number, from: number, until: number): void {
  const frame = createFrame();
  for (let i = 0; ; i++) {
    const time = Math.min(until, from + i / hz);
    signal(frame, time, 1 / hz);
    scene.update(frame, time, colors, 0.73);
    if (time === until) return;
  }
}

/** The value of a private uniform. */
function read<T>(scene: VizScene, name: string): T {
  return (scene as unknown as Record<string, { value: T }>)[name].value;
}

describe('STACKS, MONOLITH, FRACTAL and REACTOR', () => {
  it('are registered under stable slugs with their energy', () => {
    const wanted: Record<string, number> = { stacks: 0.95, monolith: 0.6, fractal: 0.4, reactor: 0.9 };
    for (const [slug, energy] of Object.entries(wanted)) {
      expect(NATIVE_SCENES.find((info) => info.slug === slug)?.energy).toBe(energy);
    }
  });

  for (const Scene of scenes) {
    it(`${Scene.name} reaches the same state at 60 and 240 Hz`, () => {
      for (const { time } of MOMENTS) {
        const slow = new Scene();
        const fast = new Scene();
        const from = Math.max(0, time - 1.6);
        play(slow, 60, from, time);
        play(fast, 240, from, time);
        const a = state(slow, time);
        const b = state(fast, time);
        expect(a.length).toBeGreaterThan(20);
        expect(a).toContain(0.73);
        expect(a.every(Number.isFinite)).toBe(true);
        expect(Math.max(...a.map((n, i) => Math.abs(n - b[i])))).toBeLessThan(0.002);
      }
    }, 120_000); // Builds every scene many times, which takes long on a busy machine.

    it(`${Scene.name} does not play hits that happened while it was away`, () => {
      const away = new Scene();
      const frame = createFrame();
      signal(frame, 1, 1 / 60);
      away.update(frame, 1, colors, 1);
      signal(frame, drop + 0.1, 1 / 60);
      away.update(frame, drop + 0.1, colors, 1);
      const there = new Scene();
      play(there, 60, drop - 0.2, drop + 0.1);
      expect(state(away, drop + 0.1)).not.toEqual(state(there, drop + 0.1));
      const reaction = (away as unknown as { reaction: { dropCount: number; dropAge: number } }).reaction;
      expect(reaction.dropCount).toBe(0);
      expect(reaction.dropAge).toBeGreaterThan(3);
    });
  }

  it('moves the subs with the sub band and keeps thrown dust in place when the wall steps back', () => {
    const scene = new StacksScene();
    const frame = createFrame();
    scene.update(frame, 0, colors, 1);
    const rest = read<THREE.Vector3>(scene, 'excursion').x;
    frame.sub = 1;
    scene.update(frame, 1 / 60, colors, 1);
    expect(read<THREE.Vector3>(scene, 'excursion').x - rest).toBeGreaterThan(0.15);
    // The wall repeats after 7.6 m at 0.34 m/s. Throw dust just before that and look just after.
    const step = 7.6 / 0.34;
    frame.playing = true;
    frame.dropCount = 0;
    scene.update(frame, step - 0.05, colors, 1);
    frame.dropCount = 1;
    scene.update(frame, step - 0.03, colors, 1);
    const before = read<number>(scene, 'dustShift');
    scene.update(frame, step + 0.0001, colors, 1);
    expect(read<number>(scene, 'shift')).toBeLessThan(0.01);
    expect(read<number>(scene, 'dustShift') - before).toBeCloseTo(0.0301 * 0.34, 5);
  });

  it('opens the staircase and winds the helix on a drop, and closes both', () => {
    const field = new MonolithScene();
    const ring = new ReactorScene();
    play(field, 60, drop - 0.1, drop + 0.8);
    play(ring, 60, drop - 0.1, drop + 0.8);
    expect(read<number>(field, 'stair')).toBe(1);
    expect(read<number>(ring, 'helix')).toBe(1);
    play(field, 60, drop + 0.8, drop + 2.5);
    play(ring, 60, drop + 0.8, drop + 2.5);
    expect(read<number>(field, 'stair')).toBe(0);
    expect(read<number>(ring, 'helix')).toBe(0);
  });

  it('keeps the rings of earlier kicks travelling when the next one lands', () => {
    const field = new MonolithScene();
    play(field, 60, 40 * beat - 0.2, 42.5 * beat + 0.05);
    const rings = read<THREE.Vector3>(field, 'rings').toArray().sort((a, b) => a - b);
    expect(rings[0]).toBeCloseTo(0.05 * 21, 1);
    expect(rings[1]).toBeCloseTo((2.5 * beat + 0.05) * 21, 1);
  });

  it('keeps the eye inside the hall that is cut free', () => {
    const scene = new FractalScene();
    const pose = createPose();
    for (let time = 0; time < 400; time += 0.37) {
      scene.cameraPose(createFrame(), time, pose);
      // The arch is 0.31 wide to each side and the floor lies 0.25 below. The drop shakes the camera by up to 0.17.
      expect(Math.abs(pose.position.x)).toBeLessThan(0.31 - 0.17);
      expect(pose.position.y).toBeGreaterThan(-0.25 + 0.17);
    }
  });

  it('turns the accent away from olive', () => {
    const hue = (color: THREE.Color) => color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h * 360;
    for (const { main } of PALETTES) {
      const turned = hue(shadeAccent(new THREE.Color(), new THREE.Color(main), 34));
      expect(turned > 100 || turned < 0).toBe(true);
    }
  });
});
