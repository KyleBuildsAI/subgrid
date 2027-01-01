import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { createFrame } from '../src/viz/frame';
import { createScene } from '../src/viz/scene-list';
import { NATIVE_SCENES } from '../src/viz/scene-info';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

describe('travelling scenery', () => {
  it.each([
    ['ridgeline', 24], ['lava-flow', 15], ['canyon', 32], ['floodgates', 22],
  ] as const)('%s moves its surface towards the camera at the same speed as its details', (slug, speed) => {
    const scene = createScene(NATIVE_SCENES.findIndex(s => s.slug === slug));
    const f = createFrame();
    function measure(now: number) {
      scene.update(f, now, colors, 1);
      const mesh = scene.group.children.find(child => child instanceof THREE.Mesh && !(child instanceof THREE.InstancedMesh)
        && child.geometry.getAttribute('color')) as THREE.Mesh;
      return mesh.geometry.getAttribute('position').getZ(0);
    }
    expect(measure(0.012) - measure(0.01)).toBeCloseTo(speed * 0.002, 4);
  });
});

describe('travelling surface equations', () => {
  function sheet(slug: string) {
    const scene = createScene(NATIVE_SCENES.findIndex(s => s.slug === slug));
    const frame = createFrame();
    frame.bass = 0.45;
    for (let i = 0; i < frame.spectrum.length; i++) frame.spectrum[i] = (i % 11) / 12;
    return (time: number) => {
      scene.update(frame, time, colors, 1);
      const mesh = scene.group.children.find(child => child instanceof THREE.Mesh && !(child instanceof THREE.InstancedMesh)
        && child.geometry.getAttribute('color')) as THREE.Mesh;
      return mesh.geometry.getAttribute('position');
    };
  }

  it('agrees with the analytic ocean height, including the separate spray calculation', () => {
    const sample = sheet('tidal');
    for (const t of [0.013, 0.82, 11.19, 297.5]) {
      const water = sample(t);
      expect(water.count).toBe(141 * 107);
      for (const i of [0, 49, 70, 84, 140]) for (const j of [0, 7, 63, 106]) {
        const x = (i - 70) * 0.45, z = 10 - j * 0.58;
        const { sin, cos } = Math;
        const swell = 0.5 + 0.5 * cos(0.28 * x + 0.68 * z - t * 2.2 + 0.39 * sin(x * 0.67));
        const height = (1.42 + 0.69 * 0.45) * swell ** 3 - 0.72 + 0.41 * cos(x * 0.31 - 0.46 * z + t * 1.8)
          + 0.17 * sin(x * 1.18 + z * 1.62 - 2.46 * t) + 0.06 * sin(x * 3.1 - z * 1.41 + t * 3.19);
        expect(water.getY(j * 141 + i)).toBeCloseTo(height, 5);
        expect(water.getX(j * 141 + i)).toBeCloseTo(x + 0.28 * sin(1.72 * z + x - t), 5);
      }
    }
  });

  it('keeps mountain rows continuous over a wrap and a seek that evicts every cached row', () => {
    const sample = sheet('ridgeline');
    const before = sample(0.999).array.slice();
    expect(before.length).toBe(109 * 152 * 3);
    const after = sample(1.001);
    for (let j = 1; j < 152; j += 5) for (let i = 0; i < 109; i += 11) {
      const p = 109 * j + i;
      expect(after.getY(p - 109)).toBeCloseTo(before[3 * p + 1], 5);
      expect(after.getZ(p - 109) - before[3 * p + 2]).toBeCloseTo(0.048, 4);
    }
    sample(1546.675);
    expect(sample(0.999).array.every((v, i) => v === before[i])).toBe(true);
  });
});
