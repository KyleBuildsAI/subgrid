import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createScene } from '../src/viz/scene-list';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createPose } from '../src/viz/scene-types';
import { BasslineScene } from '../src/viz/scenes/bassline';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  energy: Float64Array;
  position: THREE.BufferAttribute;
  motion: THREE.BufferAttribute;
  centres: Uint8Array;
  impact: number;
  dive: number;
  along: number;
}

function rig(hz = 60) {
  const scene = new BasslineScene(), state = scene as unknown as State;
  const frame = createFrame(), pose = createPose();
  frame.playing = true;
  frame.dt = 1 / hz;
  const tick = (t: number) => {
    scene.update(frame, t, colors, 1);
    scene.cameraPose(frame, t, pose);
  };
  tick(0);
  return { scene, state, frame, tick, pose };
}

const count = 433;
const at = (wire: number, j: number) => 2 * (wire * count + j);

describe('BASSLINE', () => {
  it('retains slot 89, prepares once and keeps moving state local to each renderer', async () => {
    await BasslineScene.prepare();
    expect(createScene(88)).toBeInstanceOf(BasslineScene);
    const a = rig(), b = rig();
    a.frame.spectrum.fill(0.71);
    a.tick(1 / 60);
    expect(a.state.centres).not.toEqual(b.state.centres);
    expect(a.scene.rgbShiftFactor).toBeLessThan(0.2);
    expect(a.state.motion).not.toBe(b.state.motion);
  });

  it('drives each standing mode only with its own spectrum window', () => {
    for (const [k, peak] of [18, 42, 86, 115].entries()) {
      const { state, tick, frame } = rig();
      frame.spectrum[peak] = 1;
      tick(1 / 60);
      for (let i = 0; i < 4; i++) {
        expect(state.energy[i] > 0).toBe(i === k);
        expect(state.motion.getX(at(i, 216)) > 0).toBe(i === k);
        for (const j of [0, 432]) expect(state.motion.getX(at(i, j))).toBeCloseTo(0, 7);
      }
      expect(frame.spectrum[peak]).toBe(1);
    }
  });

  it('carries a local travelling attack up the E string', () => {
    const { frame, tick, state } = rig();
    frame.kickCount++;
    const peaks: number[] = [];
    for (let i = 1; i <= 12; i++) {
      tick(i / 60);
      let best = 0, j = 0;
      for (let s = 0; s < count; s++) {
        const value = state.motion.getY(at(0, s));
        if (value > best) { best = value; j = s; }
        expect(state.motion.getY(at(1, s))).toBe(0);
      }
      if (i === 3 || i === 11) peaks.push(j * 2);
    }
    expect(peaks[1] - peaks[0]).toBeGreaterThan(79);
    expect(peaks[1] - peaks[0]).toBeLessThan(112);
  });

  it('touches the D string down on a semitone fret then releases it', () => {
    const { frame, tick, state } = rig();
    frame.snareCount++;
    for (let i = 1; i <= 5; i++) tick(i / 60);
    const fret = 12 * Math.log2(864 / state.impact);
    expect(fret).toBeCloseTo(Math.round(fret), 8);
    const centre = at(2, Math.round(state.impact / 2));
    expect(state.position.getY(centre) - 0.92).toBeCloseTo(1.19, 2);
    for (let i = 6; i <= 18; i++) tick(i / 60);
    expect(state.position.getY(centre) - 0.92).toBeGreaterThan(2.4);
  });

  it('dives through the gap, travels to the other end and can run back without a jump', () => {
    const { frame, tick, state, pose } = rig();
    let last = state.along;
    for (let i = 1; i <= 247; i++) {
      if (i === 1 || i === 48 || i === 125) frame.dropCount++;
      tick(i / 60);
      if (i === 55) {
        expect(pose.position.y).toBeLessThan(2.4);
        expect(pose.position.y).toBeGreaterThan(1.19);
        expect(Math.abs(pose.position.x)).toBeLessThan(2.5);
      }
      expect(Math.abs(state.along - last)).toBeLessThan(4.2);
      last = state.along;
      if (i === 121) expect(last).toBeCloseTo(526, 7);
    }
    expect(state.dive).toBe(0);
    expect(state.along).toBeCloseTo(202, 7);
    frame.dropCount++;
    tick(11);
    tick(11 + 1 / 60);
    expect(state.dive).toBe(0);
  });

  it('reconstructs the pluck and camera at the same instant at 60 and 240 Hz', () => {
    function replay(hz: number) {
      const r = rig(hz);
      for (let i = 0; i <= 2 * hz; i++) {
        signal(r.frame, 23.81 + i / hz, 1 / hz);
        r.tick(i / hz);
      }
      return r;
    }
    const a = replay(60), b = replay(240);
    expect(a.state.centres).toEqual(b.state.centres);
    expect(a.pose.position.distanceTo(b.pose.position)).toBeLessThan(1e-6);
    expect(a.state.position.array.every((v, i) => Math.abs(v - b.state.position.array[i]) < 1e-5)).toBe(true);
  });
});
