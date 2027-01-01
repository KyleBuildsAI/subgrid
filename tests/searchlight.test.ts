import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene, onDemand } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { SearchlightScene } from '../src/viz/scenes/searchlight';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  time: { value: THREE.Vector4 };
  aim: { value: THREE.Vector4 };
  front: { value: THREE.Vector4 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new SearchlightScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { scene, state, frame, draw };
}

describe('SEARCHLIGHT', () => {
  it('loads only on demand in slot 74 and shares no live controls between screens', async () => {
    const prepare = onDemand(73);
    expect(prepare).toBe(SearchlightScene.prepare);
    await prepare!();
    expect(createScene(73)).toBeInstanceOf(SearchlightScene);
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

  it('keeps the compiled sky, dock and water pipelines on the first visible draw', () => {
    const scene = new SearchlightScene();
    const [sky, harbour, sea] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    const modes = () => [sky, harbour, sea].map(mesh => mesh.material.blending);
    const prepared = modes();
    expect(prepared).toEqual(Array(3).fill(THREE.NoBlending));
    const frame = createFrame();
    scene.update(frame, 0, colors, 1);
    expect(modes()).toEqual(prepared);
    scene.update(frame, 0.1, colors, 0.5);
    expect(modes()).toEqual(Array(3).fill(THREE.NormalBlending));
    scene.update(frame, 0.2, colors, 1);
    expect(modes()).toEqual(prepared);
  });

  it('writes dock and water depth before the port light halos', () => {
    const { scene } = bench();
    const [sky, quay, water, lamps] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    expect(sky.renderOrder).toBeLessThan(quay.renderOrder);
    expect(quay.material.depthWrite && water.material.depthWrite && lamps.material.depthTest).toBe(true);
    expect(water.renderOrder).toBeLessThan(lamps.renderOrder);
    const wave = water.geometry.getAttribute('position');
    let closest = -Infinity, farthest = Infinity;
    for (let i = 0; i < wave.count; i++) {
      closest = Math.max(closest, wave.getZ(i));
      farthest = Math.min(farthest, wave.getZ(i));
    }
    expect(wave.count).toBeGreaterThan(10000);
    expect(closest).toBeGreaterThan(101);
    expect(farthest).toBeLessThan(0);
    const g = quay.geometry, p = g.getAttribute('position'), b = lamps.geometry.getAttribute('bulb');
    expect(p.count).toBe(g.getAttribute('finish').count);
    expect(g.index!.count % 3).toBe(0);
    expect(Math.max(...g.index!.array)).toBe(p.count - 1);
    expect(b.count).toBeGreaterThan(100);
    let far = 0, near = 0, height = 0;
    for (let i = 0; i < p.count; i++) {
      far = Math.min(far, p.getZ(i));
      near = Math.max(near, p.getZ(i));
      height = Math.max(height, p.getY(i));
    }
    expect(far).toBeLessThan(-60);
    expect(near).toBeGreaterThan(30);
    expect(height).toBeGreaterThan(34);
  });

  it('carries a kick to the cloud with a refractory interval while bass and glitter stay independent', () => {
    const { frame, draw, state } = bench();
    frame.kickCount++;
    frame.bass = 0.67;
    frame.high = 0.71;
    draw(1 / 60);
    expect(state.front.value.x).toBeCloseTo(0);
    expect(state.time.value.toArray().slice(1, 3)).toEqual([0.67, 0.71]);
    for (let i = 2; i <= 25; i++) {
      if (i === 7) frame.kickCount++;
      draw(i / 60);
      if (i === 7) expect(state.front.value.x).toBeCloseTo(0.497);
      if (i === 13) {
        expect(state.front.value.x).toBeCloseTo(0.994);
        expect(state.aim.value.w).toBeGreaterThan(0.99);
      }
    }
    expect(state.front.value.y).toBe(0);
  });

  it('slews the middle light alone and holds the new bearing until the next snare', () => {
    const control = bench(), b = bench();
    for (let i = 1; i <= 41; i++) {
      if (i === 2 || i === 31) b.frame.snareCount++;
      control.draw(i / 60);
      b.draw(i / 60);
      const a = b.state.aim.value, c = control.state.aim.value;
      expect(a.x).toBe(c.x);
      expect(a.z).toBe(c.z);
      if (i === 2) expect(a.y).toBeCloseTo(c.y);
      if (i === 6) expect(a.y - c.y).toBeGreaterThan(6);
      if (i === 30) expect(a.y - c.y).toBeCloseTo(13.7);
      if (i === 41) expect(a.y - c.y).toBeCloseTo(-13.7);
    }
  });

  it('converges first, tears the cloud, closes and releases in two seconds, forgetting a gap', () => {
    const { frame, state, draw } = bench();
    const v = state.front.value, a = state.aim.value;
    for (let i = 1; i <= 121; i++) {
      if (i === 1 || i === 41) frame.dropCount++;
      draw(i / 60);
      if (i === 7) {
        expect(v.w).toBeGreaterThan(0.5);
        expect(v.z).toBe(0);
      }
      if (i === 49) {
        expect(a.toArray().slice(0, 3)).toEqual([10, 10, 10]);
        expect(v.z).toBe(1);
      }
      if (i === 114) {
        expect(v.z).toBe(0);
        expect(v.w).toBeGreaterThan(0);
      }
    }
    expect(v.w).toBe(0);
    expect(a.z - a.x).toBeGreaterThan(47);
    frame.dropCount++;
    draw(5);
    draw(5.016);
    expect(v.w).toBe(0);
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
            ...state.aim.value.toArray(),
            ...state.front.value.toArray(),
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
