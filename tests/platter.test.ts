import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { PlatterScene } from '../src/viz/scenes/platter';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};
interface Deck {
  angle: number;
  speed: number;
  glint: number;
  strike: { value: number };
  lamp: { value: THREE.Vector3 };
  wave: { value: THREE.Vector2 };
  table: { value: THREE.Vector4 };
  cutData: Uint8Array;
  sweep: { value: number };
}
function fixture(hz = 60) {
  const scene = new PlatterScene(), deck = scene as unknown as Deck;
  const frame = createFrame();
  frame.playing = true;
  frame.dt = 1 / hz;
  const tick = (step: number) => scene.update(frame, step / hz, colors, 1);
  tick(0);
  return { scene, deck, frame, tick };
}

describe('PLATTER', () => {
  it('projects the cut stone and its mirror to one contact point a third of the way across slot 88', () => {
    const scene = createScene(87);
    expect(scene).toBeInstanceOf(PlatterScene);
    const mount = scene.group.children.find(node => node instanceof THREE.Mesh && node.geometry.hasAttribute('finish')) as THREE.Mesh;
    const { position, finish } = mount.geometry.attributes;
    const tip = new THREE.Vector3(), image = new THREE.Vector3();
    let y = Infinity;
    for (let i = 0; i < position.count; i++) {
      if (finish.getW(i) !== 1 || position.getY(i) <= 0 || position.getY(i) >= y) continue;
      y = position.getY(i);
      tip.fromBufferAttribute(position, i);
      image.fromBufferAttribute(position, i + position.count / 2);
    }
    expect(y).toBeLessThan(0.002);
    expect(tip.clone().add(image).length()).toBeLessThan(1e-6);
    const cam = new THREE.PerspectiveCamera(22, 16 / 9, 0.01, 500), pose = createPose();
    for (const t of [0, 1.2, 12, 25, 47, 101]) {
      scene.cameraPose(createFrame(), t, pose);
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
      cam.position.copy(pose.position);
      cam.lookAt(pose.target);
      cam.rotateZ(pose.roll);
      cam.updateMatrixWorld();
      const a = mount.localToWorld(tip.clone()).project(cam);
      const b = mount.localToWorld(image.clone()).project(cam);
      expect(Math.abs((a.x + 1) / 2 - 1 / 3)).toBeLessThan(0.045);
      expect((1 - a.y) / 2).toBeGreaterThan(0.58);
      expect((a.y - b.y) * 540).toBeGreaterThan(0);
      expect((a.y - b.y) * 540).toBeLessThan(0.6);
    }
  });

  it('brakes once, holds the lacquer still, and relaunches smoothly in two seconds', () => {
    const { deck, frame, tick } = fixture(100);
    const normal = deck.speed;
    frame.dropCount++;
    let angle = 0, last = 0;
    for (let n = 0; n <= 200; n++) {
      if (n === 70) frame.dropCount++;
      tick(1 + n);
      if (n === 64) angle = deck.angle;
      if (n >= 64 && n <= 89) {
        expect(deck.speed).toBeCloseTo(0, 10);
        expect(deck.angle).toBeCloseTo(angle, 10);
        expect(deck.lamp.value.y).toBeLessThan(-0.15);
      }
      expect(deck.angle).toBeGreaterThanOrEqual(last - 1e-12);
      expect(deck.angle - last).toBeLessThanOrEqual(normal / 100 + 1e-12);
      last = deck.angle;
    }
    expect(deck.angle / normal).toBeCloseTo(0.01 + 0.64 / 2 + (2 - 0.89) / 2, 8);
    expect(deck.speed).toBeCloseTo(normal, 10);
    expect(deck.sweep.value).toBe(0);
    expect(Math.abs(deck.lamp.value.y)).toBe(0);
  });

  it('integrates the same angle, ripple and light sweep at 60 and 240 Hz', () => {
    function sample(hz: number) {
      const { scene, frame, deck } = fixture(hz);
      const start = 72 * 60 / 174;
      const output = [];
      for (let n = -hz; n <= 3 * hz; n++) {
        const t = start + n / hz;
        signal(frame, t, 1 / hz);
        scene.update(frame, t, colors, 1);
        if (n % (hz / 20) === 0) output.push(deck.angle, deck.speed, deck.strike.value, ...deck.wave.value, ...deck.lamp.value);
      }
      return output;
    }
    const a = sample(60), b = sample(240);
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThan(1e-6);
  });

  it('separates the kick front, bass aperture, highs and programme bands', () => {
    const { deck, frame, tick } = fixture();
    const narrow = deck.lamp.value.x;
    frame.kickCount++;
    tick(1);
    tick(2);
    const first = deck.wave.value.x;
    for (let i = 3; i <= 10; i++) tick(i);
    expect(deck.wave.value.x).toBeGreaterThan(first + 2);
    expect(deck.wave.value.y).toBeGreaterThan(0.8);
    expect(deck.lamp.value.x).toBe(narrow);
    frame.high = 0.75;
    frame.bass = 1;
    frame.spectrum[61] = 0.5;
    frame.loudness = 0.7;
    tick(11);
    expect(deck.lamp.value.x).toBeGreaterThan(narrow * 1.4);
    expect(deck.cutData[61]).toBe(128);
    expect(deck.cutData.filter(x => x > 0)).toHaveLength(1);
    expect(deck.table.value.z).toBeGreaterThan(0);
    expect(deck.table.value.w).toBeCloseTo(0.7);
    for (let i = 12; i <= 35; i++) tick(i);
    expect(deck.wave.value.y).toBe(0);
  });

  it('limits snare glints, expires stale hits after re-entry, and drifts in silence', () => {
    const { frame, tick, deck } = fixture();
    const rest = deck.strike.value, normal = deck.speed;
    let last = deck.glint, count = 0;
    for (let n = 1; n <= 60; n++) {
      frame.snareCount++;
      tick(n);
      if (n === 4) expect(deck.strike.value).toBeGreaterThan(rest + 1);
      if (deck.glint !== last) {
        expect(deck.glint - last).toBeGreaterThanOrEqual(1 / 3);
        last = deck.glint;
        count++;
      }
    }
    expect(count).toBe(3);
    frame.playing = false;
    frame.dropCount++;
    tick(607);
    const angle = deck.angle;
    tick(608);
    expect(deck.strike.value).toBe(rest);
    expect(deck.sweep.value).toBe(0);
    expect(deck.angle).toBeGreaterThan(angle);
    expect(deck.speed).toBeLessThan(normal);
  });
});
