import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createScene } from '../src/viz/scene-list';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createPose } from '../src/viz/scene-types';
import { TwinsScene } from '../src/viz/scenes/twins';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  air: { value: THREE.Vector4 };
  stroke: { value: THREE.Vector4 };
  energy: { value: THREE.Vector4 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new TwinsScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { frame, state, scene, draw };
}

describe('TWINS', () => {
  it('puts two opposing pistons in 91 with a fixed basket and a depth-tested powder cloud', () => {
    const scene = createScene(90);
    expect(scene).toBeInstanceOf(TwinsScene);
    const [, body, powder] = scene.group.children as THREE.Mesh[];
    const pos = body.geometry.getAttribute('position');
    const joints = body.geometry.getAttribute('lathe');
    const normal = body.geometry.getAttribute('normal');
    expect(joints.count).toBe(pos.count);
    const moving = [0, 0], fixed = [0, 0];
    let overlap = false, invalid = false;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), v = joints.getZ(i);
      const side = x > 0 ? 1 : 0;
      if (v === 0) fixed[side]++;
      if (v * x < 0) moving[side]++;
      if (v * x > 0 || Math.abs(x + v * 0.13) < 0.25) overlap = true;
      if (Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) > 1e-5) invalid = true;
    }
    expect(overlap || invalid).toBe(false);
    expect(Math.min(...moving, ...fixed)).toBeGreaterThan(1000);
    expect((body.material as THREE.Material).depthWrite).toBe(true);
    expect((powder.material as THREE.Material).depthTest).toBe(true);
    expect((powder.material as THREE.Material).depthWrite).toBe(false);
    const cloud = powder.geometry as THREE.InstancedBufferGeometry;
    expect(cloud.instanceCount).toBe(cloud.getAttribute('site').count);
    expect(cloud.instanceCount).toBe(cloud.getAttribute('flow').count);
    expect(cloud.instanceCount).toBeGreaterThan(25000);
  });

  it('anchors the braids behind the paper and inside both cast arms', () => {
    const [, body] = new TwinsScene().group.children as THREE.Mesh[];
    const geometry = body.geometry;
    const pos = geometry.getAttribute('position'), coat = geometry.getAttribute('finish');
    const joint = geometry.getAttribute('lathe');
    const sockets = new Set<string>();
    let nearest = Infinity, offset = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), side = Math.sign(x);
      const r = Math.hypot(y, z);
      if (coat.getW(i) < 0.95 || r < 0.2) continue;
      nearest = Math.min(nearest, Math.abs(x));
      if (joint.getZ(i) !== 0) continue;
      const centre = ((side > 0 ? 1 : 3) + 0.2) * Math.PI / 4 + side * 0.24;
      const angle = Math.atan2(z, y) - centre;
      sockets.add(side + '/' + Math.sign(angle));
      offset = Math.max(offset, Math.abs(angle) * r, Math.abs(Math.abs(x) - 0.704), Math.abs(r - 0.459));
    }
    expect(nearest).toBeGreaterThan(0.546);
    expect(sockets.size).toBe(4);
    expect(offset).toBeLessThan(0.022);
  });

  it('pushes, overshoots, then returns to rest without moving the cone frame', () => {
    const { frame, state, draw } = bench();
    frame.kickCount++;
    for (let i = 1; i <= 75; i++) {
      draw(i / 60);
      if (i === 4) expect(state.stroke.value.x).toBeGreaterThan(0.055);
      if (i === 12) expect(state.stroke.value.x).toBeLessThan(-0.015);
    }
    expect(Math.abs(state.stroke.value.x)).toBeLessThan(0.0002);
  });

  it('slides pressure nodes with bass, sweeps on the snare and lifts the fines with highs', () => {
    const { frame, state, draw } = bench();
    const start = state.stroke.value.y;
    frame.bass = 1;
    draw(1 / 60);
    expect(state.stroke.value.y - start).toBeLessThan(0.4);
    for (let i = 2; i <= 60; i++) draw(i / 60);
    expect(state.stroke.value.y - start).toBeGreaterThan(3);
    frame.snareCount++;
    draw(61 / 60);
    expect(state.stroke.value.z).toBe(1);
    frame.high = 0.8;
    draw(62 / 60);
    expect(state.air.value.w).toBe(0.8);
    expect(state.stroke.value.w).toBeCloseTo(1 / 60);
    expect(state.stroke.value.x).toBe(0);
  });

  it('gives a burst two seconds and ignores a second trigger or a trigger when away', () => {
    const { frame, state, draw } = bench();
    frame.dropCount++;
    for (let i = 1; i <= 122; i++) {
      if (i === 42) frame.dropCount++;
      draw(i / 60);
      if (i === 1) expect(state.air.value.z).toBe(0);
      if (i === 9) expect(state.air.value.z).toBeCloseTo(1);
      if (i === 45) expect(state.air.value.y).toBeCloseTo(44 / 60);
      if (i === 96) expect(state.air.value.z).toBeLessThan(0.3);
    }
    expect(state.air.value.y).toBe(2);
    expect(state.air.value.z).toBe(0);
    frame.dropCount++;
    frame.kickCount++;
    draw(20);
    expect(state.stroke.value.x).toBe(0);
    expect(state.air.value.z).toBe(0);
  });

  it('keeps convection and camera motion in silence and independent state across stages', async () => {
    await TwinsScene.prepare();
    const a = bench(), b = bench();
    const p = createPose(), q = createPose();
    a.frame.playing = false;
    a.scene.cameraPose(a.frame, 0, p);
    a.scene.update(a.frame, 0.016, colors, 0.63);
    a.scene.cameraPose(a.frame, 0.016, q);
    expect(p.position.distanceTo(q.position)).toBeGreaterThan(0);
    expect(a.state.air.value.x).toBeGreaterThan(b.state.air.value.x);
    expect(a.state.fade.value).toBe(0.63);
    expect(b.state.fade.value).toBe(1);
    expect(a.scene.rgbShiftFactor).toBeLessThan(0.15);
  });

  it('keeps the throw, ripple and density close at 60 and 240 Hz', () => {
    function run(hz: number) {
      const { frame, state, draw } = bench(hz);
      const timeline = [];
      for (let i = 0; i <= 4 * hz; i++) {
        signal(frame, 23 + i / hz, 1 / hz);
        draw(i / hz);
        if (i % (hz / 60) === 0) timeline.push([...state.air.value.toArray(), ...state.stroke.value.toArray()]);
      }
      return timeline;
    }
    const a = run(60), b = run(240);
    expect(a).toHaveLength(b.length);
    let error = 0, layers = 0;
    for (let j = 0; j < a.length; j++) {
      for (let i = 0; i < a[j].length; i++) {
        const d = Math.abs(a[j][i] - b[j][i]);
        if (i === 5) layers = Math.max(layers, d);
        else error = Math.max(error, d);
      }
    }
    expect(error).toBeLessThan(0.0001);
    expect(layers).toBeLessThan(0.05);
  });
});
