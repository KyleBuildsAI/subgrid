import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createScene } from '../src/viz/scene-list';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createPose } from '../src/viz/scene-types';
import { VuWallScene } from '../src/viz/scenes/vu-wall';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  movement: { value: THREE.Vector3 };
  lamp: { value: THREE.Vector4 };
  glass: { value: THREE.Vector2 };
  speed: Float64Array;
  drop: number;
}

function meter(hz = 60) {
  const scene = new VuWallScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const tick = (time: number) => scene.update(frame, time, colors, 1);
  tick(0);
  return { scene, frame, tick, state, angles: state.movement.value, lamp: state.lamp.value };
}

describe('VU WALL', () => {
  it('keeps the original slot and isolates the movements across renderers', async () => {
    await Promise.all([VuWallScene.prepare(), VuWallScene.prepare()]);
    expect(createScene(89)).toBeInstanceOf(VuWallScene);
    const a = meter(), b = meter();
    a.frame.loudness = 0.84;
    a.tick(1 / 60);
    expect(a.angles.y).toBeGreaterThan(0);
    expect(b.angles.y).toBe(0);
    expect(a.scene.rgbShiftFactor).toBeLessThan(0.2);
    const p = createPose(), q = createPose();
    b.scene.cameraPose(b.frame, 0, p);
    b.scene.cameraPose(b.frame, 2, q);
    expect(p.position.distanceTo(q.position)).toBeGreaterThan(0.5);
  });

  it('winds up gradually, overshoots and settles back under damping', () => {
    const m = meter();
    m.frame.loudness = 0.75;
    let top = 0;
    for (let i = 1; i <= 80; i++) {
      m.tick(i / 60);
      if (i === 1) expect(m.angles.y).toBeLessThan(0.04);
      top = Math.max(top, m.angles.y);
    }
    expect(top).toBeGreaterThan(0.5);
    expect(m.angles.y).toBeCloseTo(0.48, 5);
    expect(m.angles.x + m.angles.z).toBe(0);
    m.frame.playing = false;
    for (let i = 81; i <= 164; i++) m.tick(i / 60);
    expect(m.angles.length()).toBeLessThan(0.00001);
  });

  it('routes bass and treble to opposite sides and holds still on a duplicate draw', () => {
    const m = meter();
    m.frame.bass = 0.52;
    for (let i = 1; i <= 17; i++) m.tick(i / 60);
    expect(m.angles.x).toBeGreaterThan(0.55);
    expect(m.angles.z).toBe(0);
    const angles = m.angles.clone(), speed = m.state.speed.slice();
    m.tick(17 / 60);
    expect(m.angles).toEqual(angles);
    expect(m.state.speed).toEqual(speed);
    m.frame.high = 0.49;
    m.frame.bass = 0;
    for (let i = 18; i <= 70; i++) m.tick(i / 60);
    expect(m.angles.x).toBeLessThan(0.001);
    expect(m.angles.z).toBeCloseTo(0.5684, 4);
    expect(m.lamp.w).toBe(0.49);
  });

  it('jumps the filament and pointer on a kick and fires the peak jewel on a snare', () => {
    const m = meter(), before = m.lamp.x;
    m.frame.kickCount++;
    for (let i = 1; i <= 5; i++) m.tick(i / 60);
    expect(m.angles.y).toBeGreaterThan(0.22);
    expect(m.lamp.x).toBeGreaterThan(before + 0.17);
    expect(m.lamp.y).toBe(0);
    m.frame.snareCount++;
    for (let i = 6; i <= 9; i++) m.tick(i / 60);
    expect(m.lamp.y).toBe(1);
    for (let i = 10; i <= 29; i++) m.tick(i / 60);
    expect(m.lamp.y).toBe(0);
    expect(m.angles.y).toBeLessThan(0.015);
  });

  it('hits all stops, rings the glass and returns after two seconds', () => {
    const m = meter();
    m.frame.dropCount++;
    for (let i = 1; i <= 121; i++) {
      m.tick(i / 60);
      for (const value of m.angles) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
      if (i === 7) {
        expect(m.angles.toArray()).toEqual([1, 1, 1]);
        expect(m.state.glass.value.length()).toBeGreaterThan(0.1);
      }
      if (i === 10) {
        expect(m.angles.y).toBeLessThan(0.99);
        expect(m.state.glass.value.length()).toBeGreaterThan(0.04);
      }
      if (i === 49) expect(m.state.drop).toBeGreaterThan(0.4);
    }
    expect(m.state.drop).toBeCloseTo(0, 8);
    expect(m.state.glass.value.length()).toBeCloseTo(0, 8);
    expect(m.angles.length()).toBeCloseTo(0, 8);
    m.frame.dropCount++;
    m.tick(9);
    expect(m.state.drop).toBe(0);
    m.tick(0.01);
    expect(m.state.speed.every(v => v === 0)).toBe(true);
  });

  it('conserves the trajectory under finer samples of the same input ramp', () => {
    function ramp(hz: number) {
      const s = meter(hz);
      for (let i = 1; i <= hz; i++) {
        s.frame.loudness = s.frame.bass = s.frame.high = i * 0.63 / hz;
        s.tick(i / hz);
      }
      return s.angles;
    }
    expect(ramp(60).distanceTo(ramp(240))).toBeLessThan(1e-10);
  });

  it('keeps the onset, stop and rebound aligned to a grid at 60 and 240 Hz', () => {
    const replay = (hz: number) => {
      const m = meter(hz);
      const trace = [];
      for (let i = 0; i < 2 * hz; i++) {
        signal(m.frame, 24.23 + i / hz, 1 / hz);
        m.tick(i / hz);
        if (!(i % (hz / 60))) trace.push({ a: m.angles.clone(), g: m.state.glass.value.clone() });
      }
      return trace;
    };
    const a = replay(60), b = replay(240);
    for (let i = 0; i < a.length; i++) {
      expect(a[i].g.distanceTo(b[i].g)).toBeLessThan(0.00001);
      expect(a[i].a.distanceTo(b[i].a)).toBeLessThan(0.046);
    }
  });
});
