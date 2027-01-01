import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene, onDemand } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { PrismScene } from '../src/viz/scenes/prism';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  time: { value: THREE.Vector4 };
  turn: { value: THREE.Vector4 };
  spark: { value: THREE.Vector4 };
  start: { value: THREE.Vector3 };
  enter: { value: THREE.Vector3 };
  leave: { value: THREE.Vector3 };
  outgoing: { value: THREE.Vector3 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new PrismScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { scene, state, frame, draw };
}

describe('PRISM', () => {
  it('loads only on demand in slot 76 and shares no live controls between screens', async () => {
    const prepare = onDemand(75);
    expect(prepare).toBe(PrismScene.prepare);
    await prepare!();
    expect(createScene(75)).toBeInstanceOf(PrismScene);
    const a = bench(), b = bench();
    expect(a.scene.rgbShiftFactor).toBeLessThan(0.17);
    const p = createPose(), q = createPose();
    a.frame.playing = false;
    a.scene.cameraPose(a.frame, 0, p);
    a.scene.update(a.frame, 0.016, colors, 0.65);
    a.scene.cameraPose(a.frame, 0.016, q);
    expect(p.position.distanceTo(q.position)).toBeGreaterThan(0);
    expect(a.state.fade.value).toBe(0.65);
    expect(b.state.fade.value).toBe(1);
  });

  it('cues the slate and refracting glass with their playback blend state', () => {
    const scene = new PrismScene();
    const [stone, glass] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    const modes = () => [stone, glass].map(mesh => mesh.material.blending);
    const prepared = modes();
    expect(prepared).toEqual(Array(2).fill(THREE.NoBlending));
    const frame = createFrame();
    scene.update(frame, 0, colors, 1);
    expect(modes()).toEqual(prepared);
    scene.update(frame, 0.1, colors, 0.5);
    expect(modes()).toEqual(Array(2).fill(THREE.NormalBlending));
    scene.update(frame, 0.2, colors, 1);
    expect(modes()).toEqual(prepared);
  });

  it('cuts both ends into chipped bevels and keeps the motes behind the front glass', () => {
    const { scene } = bench();
    const [room, glass, dust] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    expect([room, glass, dust].map(m => m.renderOrder)).toEqual([10, 11, 12]);
    expect(glass.material.depthWrite && dust.material.depthTest).toBe(true);
    expect(dust.material.depthWrite).toBe(false);
    const g = glass.geometry;
    const p = g.getAttribute('position'), cut = g.getAttribute('cut'), n = g.getAttribute('normal');
    expect(p.count).toBe(cut.count);
    expect(n.count).toBe(cut.count);
    const broken = [0, 0];
    let shortest = Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      shortest = Math.min(shortest, v.fromBufferAttribute(n, i).length());
      if (cut.getX(i) > 0.71) broken[Number(p.getZ(i) > 0)]++;
    }
    expect(shortest).toBeCloseTo(1, 5);
    expect(Math.min(...broken)).toBeGreaterThan(100);
    expect(dust.geometry.getAttribute('speck').count).toBeGreaterThan(1000);
  });

  it('follows both glass interfaces and the law of refraction for the entire turn, including snare deflections', () => {
    const { frame, scene, state, draw } = bench(240);
    const left = new THREE.Vector3(-Math.sqrt(0.75), 0.5, 0), right = left.clone().setX(-left.x);
    const source = new THREE.Vector3(-3.67, 0.213, 0.16);
    const normal = new THREE.Vector3(0, 1, 0);
    const sine = (v: THREE.Vector3, n: THREE.Vector3) => v.clone().cross(n).length();
    frame.dropCount++;
    for (let i = 1; i <= 481; i++) {
      if (i % 67 === 4) frame.snareCount++;
      draw(i / 240);
      const a = state.enter.value, b = state.leave.value, out = state.outgoing.value;
      const incident = a.clone().sub(state.start.value).normalize(), inner = b.clone().sub(a).normalize();
      const yaw = scene.group.children[1].rotation.y;
      expect(state.start.value.clone().applyAxisAngle(normal, yaw).distanceTo(source)).toBeLessThan(1e-6);
      expect(a.dot(left)).toBeCloseTo(right.x * 1.23, 6);
      expect(b.dot(right)).toBeCloseTo(right.x * 1.23, 6);
      expect(Math.max(Math.abs(a.z), Math.abs(b.z))).toBeLessThan(1.03);
      expect(Math.min(a.y, b.y)).toBeGreaterThan(0.5);
      expect(sine(incident, left)).toBeCloseTo(1.49 * sine(inner, left), 6);
      expect(sine(out, right)).toBeCloseTo(1.49 * sine(inner, right), 6);
      expect(out.length()).toBeCloseTo(1, 6);
      expect(out.x).toBeGreaterThan(0.66);
      expect(out.y).toBeLessThan(-0.2);
    }
  });

  it('moves the kick from source to exit, rejects rapid retriggers and widens with bass alone', () => {
    const { frame, state, draw } = bench();
    const k = state.spark.value;
    const narrow = k.z;
    frame.high = 0.86;
    frame.kickCount++;
    draw(1 / 60);
    expect(k.x).toBeLessThan(0);
    expect(k.z).toBe(narrow);
    expect(state.time.value.z).toBe(0.86);
    for (let i = 2; i <= 27; i++) {
      if (i === 5) frame.kickCount++;
      frame.bass = i / 27;
      draw(i / 60);
      if (i === 4) expect(k.x).toBeGreaterThan(0);
      if (i === 7) {
        expect(k.x).toBeGreaterThan(1.2);
        expect(k.y).toBe(1);
      }
    }
    expect(k.y).toBe(0);
    expect(k.z).toBeGreaterThan(narrow * 1.7);
  });

  it('redirects the ray on snare, holds at the apex and returns at two seconds or immediately on seek', () => {
    const { frame, state, draw } = bench();
    const spin = state.turn.value;
    const normal = state.leave.value.y;
    for (let i = 1; i <= 121; i++) {
      if (i === 1 || i === 42) frame.dropCount++;
      if (i === 1) frame.snareCount++;
      draw(i / 60);
      if (i === 6) {
        expect(spin.w).toBe(1);
        expect(state.leave.value.y).toBeLessThan(normal - 0.17);
      }
      if (i === 46 || i === 56) {
        expect(spin.z).toBe(1);
        expect(spin.y).toBeLessThan(-0.43);
      }
      if (i === 96) expect(spin.z).toBeLessThan(0.5);
    }
    expect(spin.z + spin.w).toBe(0);
    expect(spin.y).toBeGreaterThan(0);
    frame.dropCount++;
    frame.snareCount++;
    draw(122 / 60);
    draw(123 / 60);
    expect(spin.z).toBeGreaterThan(0);
    draw(13);
    expect(spin.z + spin.w).toBe(0);
  });

  it('responds to signal level between percussion events and restores the original fill', () => {
    const { scene, frame, draw } = bench();
    const fill = (scene.group.children[0] as THREE.Mesh).geometry.getAttribute('color');
    const idle = fill.array.slice();
    frame.level = 0.81;
    draw(0);
    expect(fill.count).toBe(4);
    for (let i = 0; i < fill.count; i++) {
      const j = i * 3;
      expect(fill.getX(i) + fill.getY(i) + fill.getZ(i)).toBeGreaterThan(idle[j] + idle[j + 1] + idle[j + 2]);
    }
    frame.level = 0;
    draw(0);
    expect(fill.array).toEqual(idle);
  });

  it('keeps actuation and camera timing matched at 60 and 240 Hz', () => {
    function track(hz: number) {
      const { scene, state, frame, draw } = bench(hz);
      const pose = createPose();
      const timeline: number[][] = [];
      for (let i = 0; i <= hz * 4; i++) {
        signal(frame, 23 + i / hz, 1 / hz);
        draw(i / hz);
        if (i % (hz / 60) === 0) {
          scene.cameraPose(frame, i / hz, pose);
          timeline.push([
            ...state.time.value.toArray(),
            ...state.turn.value.toArray(),
            ...state.spark.value.toArray(),
            ...pose.position.toArray(), ...pose.target.toArray(), pose.roll, pose.fov,
          ]);
        }
      }
      return timeline;
    }
    const a = track(60), b = track(240);
    expect(a).toHaveLength(b.length);
    let worst = 0;
    for (let j = 0; j < a.length; j++) {
      for (let i = 0; i < a[j].length; i++) worst = Math.max(worst, Math.abs(a[j][i] - b[j][i]));
    }
    expect(worst).toBeLessThan(0.0001);
  });
});
