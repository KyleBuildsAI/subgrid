import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { MOMENTS, signal } from '../src/viz/scene-lab';
import { createPose } from '../src/viz/scene-types';
import { ChromeScene } from '../src/viz/scenes/chrome';

const colors = {
  main: new THREE.Color('#9dff1e'),
  hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'),
  background: new THREE.Color('#030402'),
};
const beat = 60 / 174;
const drop = 72 * beat;

interface Field {
  radius: { value: number };
  bound: { value: number };
  heights: number[];
  fineHeights: number[];
  strand: { value: THREE.Vector2 };
  beads: { value: THREE.Vector4 }[];
}

function sample(time: number, hz = 60): Field {
  const scene = new ChromeScene();
  const frame = createFrame();
  const start = Math.max(0, Math.floor((time - 3) * hz));
  for (let n = start; n <= Math.ceil(time * hz); n++) {
    const t = Math.min(time, n / hz);
    signal(frame, t, 1 / hz);
    scene.update(frame, t, colors, 1);
  }
  return scene as unknown as Field;
}

describe('CHROME', () => {
  it('holds a heavy, smooth drop at rest and raises tapered peaks on the lab kick and build', () => {
    const scene = new ChromeScene();
    const pose = createPose();
    scene.cameraPose(createFrame(), 1.2, pose);
    const rest = sample(1.2);
    const radius = rest.radius.value;
    const diameter = radius / Math.sqrt(pose.position.lengthSq() - radius ** 2) / Math.tan(pose.fov * Math.PI / 360);
    expect(diameter).toBeGreaterThan(0.6);
    expect(diameter).toBeLessThan(0.68);
    expect(Math.max(...rest.heights, ...rest.fineHeights)).toBe(0);
    for (const id of ['kick', 'build']) {
      const shot = sample(MOMENTS.find((moment) => moment.id === id)!.time);
      expect(Math.min(...shot.heights)).toBeGreaterThan(0.25 * shot.radius.value);
      expect(Math.max(...shot.heights)).toBeLessThan(0.45 * shot.radius.value);
      expect(Math.max(...shot.fineHeights)).toBeGreaterThan(0);
      expect(shot.bound.value).toBeGreaterThan(shot.radius.value + Math.max(...shot.heights));
    }
  });

  it('releases in one beat and addresses the fine peaks independently of the main ones', () => {
    const scene = new ChromeScene();
    const field = scene as unknown as Field;
    const frame = createFrame();
    frame.bpm = 174;
    frame.playing = frame.hasGrid = true;
    frame.intensity = 0.7;
    frame.dt = beat / 40;
    scene.update(frame, 0, colors, 1);
    frame.kickCount++;
    frame.spectrum[86] = 1;
    for (let n = 0; n <= 40; n++) {
      frame.beatPhase = n / 40;
      scene.update(frame, (n + 1) * frame.dt, colors, 1);
      if (n === 8) {
        expect(field.fineHeights[3]).toBeGreaterThan(0.15);
        expect(field.fineHeights.filter((h) => h > 0)).toHaveLength(1);
        expect(Math.min(...field.heights)).toBeGreaterThan(0.25);
      }
    }
    expect(Math.max(...field.heights, ...field.fineHeights)).toBe(0);
  });

  it('pinches the threads and pulls all six beads back inside the drop within two bars', () => {
    const joined = sample(drop + 0.1);
    const apart = sample(drop + 0.8);
    const gathered = sample(drop + beat * 8);
    expect(joined.strand.value.x).toBeGreaterThan(apart.strand.value.x);
    expect(joined.strand.value.y).toBeLessThan(0);
    expect(apart.strand.value.y).toBeGreaterThan(2);
    for (const { value: p } of apart.beads) expect(Math.hypot(p.x, p.y, p.z) - p.w).toBeGreaterThan(apart.radius.value);
    for (const { value: p } of gathered.beads) expect(Math.hypot(p.x, p.y, p.z) + p.w).toBeLessThan(gathered.radius.value);
  });

  it('reaches the same pressure and pinch at 60 and 240 Hz', () => {
    for (const { time } of MOMENTS) {
      const slow = sample(time);
      const fast = sample(time, 240);
      const values = (f: Field) => [...f.heights, ...f.fineHeights, ...f.strand.value.toArray(), f.radius.value];
      const a = values(slow);
      const b = values(fast);
      expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThan(1e-6);
    }
  });
});
