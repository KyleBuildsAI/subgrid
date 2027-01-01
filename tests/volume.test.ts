import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene, onDemand } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { VolumeScene } from '../src/viz/scenes/volume';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  time: { value: THREE.Vector4 };
  scan: { value: THREE.Vector4 };
  ring: { value: THREE.Vector4 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new VolumeScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { scene, state, frame, draw };
}

describe('VOLUME', () => {
  it('loads only on demand in slot 75 and shares no live controls between screens', async () => {
    const prepare = onDemand(74);
    expect(prepare).toBe(VolumeScene.prepare);
    await prepare!();
    expect(createScene(74)).toBeInstanceOf(VolumeScene);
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

  it('cues the room and projector in their opaque playback state', () => {
    const scene = new VolumeScene();
    const [room, projector] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    const modes = () => [room, projector].map(mesh => mesh.material.blending);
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

  it('keeps the optical train in front of the light and stores a seamless density tile', () => {
    const { scene } = bench();
    const [room, head, slice, grains] = scene.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[];
    expect([room, head, slice, grains].map(m => m.renderOrder)).toEqual([10, 11, 12, 13]);
    expect(head.material.depthWrite && slice.material.depthTest && grains.material.depthTest).toBe(true);
    expect(slice.material.depthWrite).toBe(false);
    const g = head.geometry;
    expect(g.getAttribute('coat').count).toBe(g.getAttribute('normal').count);
    expect(g.getAttribute('position').count).toBeGreaterThan(8000);
    const input = slice.geometry.getAttribute('position');
    expect([input.getX(0), input.getY(0)]).toEqual([0, 0]);
    expect(input.getY(1) * input.getY(2)).toBeLessThan(0);
    const { gas } = (scene as unknown as {model: {gas: THREE.Data3DTexture}}).model;
    const { width, height, depth, data } = gas.image;
    expect(width * height * depth).toBeGreaterThanOrEqual(64 ** 3);
    expect(data?.length).toBe(width * height * depth * 4);
    expect([gas.wrapS, gas.wrapT, gas.wrapR]).toEqual(Array(3).fill(THREE.RepeatWrapping));
    expect(grains.geometry.getAttribute('drift').count).toBeGreaterThan(1000);
  });

  it('winds up, lifts, and releases the ring without retriggering during its travel', () => {
    const { state, frame, draw } = bench();
    const r = state.ring.value;
    frame.kickCount++;
    draw(1 / 60);
    const y0 = r.w;
    expect(r.y).toBe(0);
    for (let j = 2; j <= 31; j++) {
      if (j === 7) frame.kickCount++;
      draw(j / 60);
      if (j === 8) {
        expect(r.x).toBeCloseTo(7 / 60);
        expect(r.y).toBe(1);
      }
      if (j === 21) {
        expect(r.w).toBeGreaterThan(y0 + 0.45);
        expect(r.y).toBeLessThan(0.6);
      }
    }
    expect(r.y).toBe(0);
    frame.kickCount++;
    draw(32 / 60);
    expect(r.x).toBe(0);
  });

  it('slews the sheet between two depths while bass and highs remain independent', () => {
    const { frame, state, draw } = bench();
    const s = state.scan.value;
    for (let i = 1; i <= 29; i++) {
      if (i === 1 || i === 16) frame.snareCount++;
      frame.bass = i / 40;
      frame.high = 1 - frame.bass;
      draw(i / 60);
      if (i === 4) {
        expect(s.z).toBeGreaterThan(0);
        expect(s.z).toBeLessThan(1);
      }
      if (i === 14) expect(s.x).toBeGreaterThan(0.22);
      if (i === 29) expect(s.x).toBeLessThan(0.1);
      expect(state.time.value.y).toBe(frame.bass);
      expect(state.time.value.z).toBe(frame.high);
      expect(s.y + s.w + state.ring.value.y).toBe(0);
    }
  });

  it('sweeps from back to front, holds the volume, settles by two seconds and resets on seeking', () => {
    const { frame, state, draw } = bench();
    const s = state.scan.value;
    for (let i = 1; i <= 121; i++) {
      if (i === 1 || i === 30) frame.dropCount++;
      draw(i / 60);
      if (i === 19) expect(s.w).toBeLessThan(-0.22);
      if (i === 49) expect(s.y).toBe(1);
      if (i === 69) expect(s.w).toBeGreaterThan(0.27);
      if (i === 93) expect(s.y).toBeLessThan(0.5);
    }
    expect(s.y).toBe(0);
    expect(s.w).toBeCloseTo(0, 6);
    frame.dropCount++;
    frame.snareCount++;
    frame.kickCount++;
    draw(122 / 60);
    draw(123 / 60);
    expect(s.y).toBeGreaterThan(0);
    draw(14);
    expect(s.y + s.z + state.ring.value.y).toBe(0);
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
            ...state.scan.value.toArray(),
            ...state.ring.value.toArray(),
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
