import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene, onDemand } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { MainstageScene } from '../src/viz/scenes/mainstage';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  time: { value: THREE.Vector4 };
  light: { value: THREE.Vector4 };
  vapour: { value: THREE.Vector4 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new MainstageScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { scene, state, frame, draw };
}

describe('MAINSTAGE', () => {
  it('loads only on demand in slot 73 and shares no live controls between screens', async () => {
    const prepare = onDemand(72);
    expect(prepare).toBe(MainstageScene.prepare);
    await prepare!();
    expect(createScene(72)).toBeInstanceOf(MainstageScene);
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

  it('prepares the haze and crowd with the same blend state as the first live frame', () => {
    const scene = new MainstageScene();
    const [haze, audience] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    const modes = () => [haze, audience].map(mesh => mesh.material.blending);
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

  it('separates the audience from the DJ and keeps the valves ahead of the footlights', () => {
    const [air, people, lamps, jets] = bench().scene.group.children as THREE.Mesh[];
    expect(air.renderOrder).toBeLessThan(people.renderOrder);
    expect((people.material as THREE.Material).depthWrite).toBe(true);
    expect((lamps.material as THREE.Material).depthTest).toBe(true);
    const gait = people.geometry.getAttribute('gait'), p = people.geometry.getAttribute('position');
    expect(gait.count).toBe(p.count);
    const bounds = people.geometry.boundingSphere!;
    expect(bounds).toBeInstanceOf(THREE.Sphere);
    let farthest = 0;
    const v = new THREE.Vector3();
    const ranks = new Set<number>();
    let frontOfArray = -Infinity;
    let djMax = 0, crowdMin = Infinity, crowdMax = 0;
    for (let i = 0; i < p.count; i++) {
      farthest = Math.max(farthest, v.fromBufferAttribute(p, i).distanceTo(bounds.center));
      if (gait.getY(i) === 0 && Math.abs(p.getX(i)) > 7 && p.getY(i) > 5.1) {
        frontOfArray = Math.max(frontOfArray, p.getZ(i));
      }
      if (gait.getY(i) === 2) djMax = Math.max(djMax, p.getY(i));
      if (gait.getY(i) === 1) {
        ranks.add(gait.getX(i));
        crowdMin = Math.min(crowdMin, p.getZ(i));
        crowdMax = Math.max(crowdMax, p.getY(i));
      }
    }
    expect(farthest + 0.9).toBeLessThan(bounds.radius);
    expect(ranks.size).toBeGreaterThan(200);
    expect(djMax).toBeGreaterThan(5.4);
    expect(crowdMin).toBeGreaterThan(4);
    expect(crowdMax).toBeLessThan(2.6);
    const valves = jets.geometry.getAttribute('valve');
    expect(frontOfArray).toBeGreaterThan(2);
    expect(valves.count).toBe(4);
    for (let i = 0; i < valves.count; i++) {
      expect(valves.getZ(i)).toBeGreaterThan(frontOfArray);
      expect(valves.getW(i) * valves.getX(i)).toBeGreaterThan(0);
    }
  });

  it('caps backlight strikes at three a second and decouples the overhead row and crowd', () => {
    const { frame, state, draw } = bench();
    let strikes = 0;
    for (let i = 1; i <= 60; i++) {
      frame.kickCount++;
      if (i === 8) frame.snareCount++;
      frame.high = 0.61;
      frame.bass = 0.71;
      draw(i / 60);
      if (state.light.value.z === 1) strikes++;
      if (i === 8) {
        expect(state.light.value.y).toBe(1);
        expect(state.light.value.z).toBeLessThan(0.8);
        expect(state.time.value.z).toBe(0.71);
        expect(state.time.value.w).toBe(0.61);
      }
    }
    expect(strikes).toBe(3);
    expect(state.light.value.y).toBe(0);
    draw(4);
    expect(state.light.value.z).toBe(0);
  });

  it('launches from the apron, cuts off the feed and lets a single plume disperse over two seconds', () => {
    const { frame, draw, state } = bench();
    const v = state.vapour.value;
    for (let i = 1; i <= 121; i++) {
      if (i === 1 || i === 56) frame.dropCount++;
      draw(i / 60);
      if (i === 1) expect(v.toArray()).toEqual([0, 0, 0, 0]);
      if (i === 7) {
        expect(v.x).toBeGreaterThan(2);
        expect(v.y).toBe(0);
        expect(v.w).toBe(1);
      }
      if (i === 68) {
        expect(v.x).toBeGreaterThan(7);
        expect(v.y).toBeGreaterThan(1);
        expect(v.z).toBeGreaterThan(0.5);
        expect(v.w).toBeLessThan(1);
      }
    }
    expect(v.w).toBe(0);
    frame.dropCount++;
    draw(10);
    expect(v.w).toBe(0);
    expect(state.time.value.y).toBe(2);
  });

  it('keeps the rig and audience geometry static across drops and renews a valve after a gap', () => {
    const { scene, frame, draw, state } = bench();
    const crowd = (scene.group.children[1] as THREE.Mesh).geometry;
    const layout = crowd.getAttribute('position');
    const initial = layout.array.slice();
    frame.dropCount++;
    draw(1 / 60);
    draw(2 / 60);
    expect(state.vapour.value.w).toBeGreaterThan(0);
    draw(9);
    expect(state.vapour.value.w).toBe(0);
    frame.dropCount++;
    draw(9.01);
    draw(9.022);
    expect(state.time.value.y).toBeCloseTo(0.012);
    expect(state.vapour.value.w).toBeGreaterThan(0);
    expect(layout).toBe(crowd.getAttribute('position'));
    expect(initial.every((v, i) => Number.isFinite(v) && v === layout.array[i])).toBe(true);
  });

  it('lights the reflected fill from the current signal even between drum triggers', () => {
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
            ...state.light.value.toArray(),
            ...state.vapour.value.toArray(),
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
