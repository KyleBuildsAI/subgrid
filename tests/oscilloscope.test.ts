import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createScene } from '../src/viz/scene-list';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { OscilloscopeScene } from '../src/viz/scenes/oscilloscope';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  trace: Float32Array;
  points: THREE.BufferAttribute;
  ends: THREE.BufferAttribute;
  light: { value: THREE.Vector4 };
  stamps: Float64Array;
  spot: { value: THREE.Vector3 };
  captureAge: { value: number };
  drive: { value: THREE.Vector4 };
}

function scope(hz = 60) {
  const scene = new OscilloscopeScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.playing = true;
  frame.dt = 1 / hz;
  const tick = (t: number) => scene.update(frame, t, colors, 1);
  tick(0);
  return { scene, frame, state, tick };
}

describe('OSCILLOSCOPE', () => {
  it('uses this scene in slot 87 and covers every sample through a sharp reversal', () => {
    expect(createScene(86)).toBeInstanceOf(OscilloscopeScene);
    const { frame, state, tick } = scope();
    for (let i = 0; i < frame.wave.length; i++) frame.wave[i] = (i % 2) * 2 - 1;
    tick(1 / 60);
    let i = 1;
    for (; state.ends.getZ(i); i++) {
      expect(state.ends.getX(i - 1)).toBe(state.points.getX(i));
      expect(state.ends.getY(i - 1)).toBe(state.points.getY(i));
    }
    expect(i).toBe(state.trace.length / 2 - 1);
  });

  it('writes the live voltage, including polarity, without feeding it back into the analyser', () => {
    const { frame, state, tick } = scope();
    frame.wave.fill(0.31);
    tick(1 / 60);
    const center = state.trace.length / 2;
    expect(state.trace[center]).toBeGreaterThan(0.15);
    frame.wave.fill(-0.31);
    tick(2 / 60);
    expect(state.trace[center]).toBeLessThan(-0.15);
    expect(frame.wave.every(v => Math.abs(v + 0.31) < 1e-6)).toBe(true);
  });

  it('keeps old deflections on the glass between sweeps and clears them after a gap', () => {
    const { state, frame, tick } = scope();
    frame.wave.fill(0.25);
    for (let i = 1; i <= 12; i++) tick(i / 60);
    expect(Array.from(state.stamps).filter(Number.isFinite)).toHaveLength(4);
    const prior = state.points.array.slice();
    tick(0.2);
    expect(state.points.array.every((v, i) => v === prior[i])).toBe(true);
    frame.dropCount++;
    tick(7);
    expect(state.stamps.every(v => v === -Infinity)).toBe(true);
    expect(state.light.value.w).toBe(0);
    expect(state.points.array.every(Number.isFinite)).toBe(true);
  });

  it('overshoots, responds to snare and holds an orbit before opening back into a line', () => {
    const { state, frame, tick } = scope();
    frame.wave.fill(0.24);
    frame.kickCount++;
    tick(1 / 60);
    tick(2 / 60);
    tick(3 / 60);
    expect(state.light.value.y).toBeGreaterThan(0.6);
    frame.snareCount++;
    frame.dropCount++;
    frame.wave[frame.wave.length - 1] = -0.59;
    for (let i = 4; i <= 6; i++) tick(i / 60);
    expect(state.light.value.z).toBeGreaterThan(0.55);
    for (let i = 7; i <= 64; i++) tick(i / 60);
    expect(state.light.value.w).toBeCloseTo(1, 5);
    const wave = state.trace;
    expect(wave[0]).toBeCloseTo(wave[wave.length - 2], 5);
    for (let i = 65; i <= 125; i++) tick(i / 60);
    expect(state.light.value.w).toBe(0);
    expect(wave[wave.length - 2] - wave[0]).toBeGreaterThan(1.8);
    expect(state.ends.array.every(Number.isFinite)).toBe(true);
  });

  it('uploads only changed sweeps, including every pending row after skipped presentations', () => {
    const { state, tick } = scope(240);
    const attributes = [state.points, state.ends];
    const shadow = attributes.map(a => a.array.slice());
    const flush = () => {
      attributes.forEach((a, i) => {
        for (const range of a.updateRanges) {
          const { start, count } = range;
          shadow[i].set(a.array.subarray(start, start + count), start);
        }
        expect(a.array.every((v, j) => v === shadow[i][j])).toBe(true);
        a.clearUpdateRanges();
      });
    };
    flush();
    tick(1 / 240);
    for (const a of attributes) {
      expect(a.updateRanges).toEqual([{ start: 0, count: (state.trace.length / 2 - 1) * a.itemSize }]);
    }
    flush();
    for (let i = 2; i <= 30; i++) tick(i / 240);
    for (const a of attributes) expect(a.updateRanges).toHaveLength(3);
    flush();
    for (let i = 31; i <= 540; i++) tick(i / 240);
    for (const a of attributes) expect(a.updateRanges).toHaveLength(1 + state.stamps.length);
    flush();
    tick(5);
    flush();
  });

  it('reconstructs the same phosphor memory at 60 and 240 Hz', () => {
    function run(hz: number) {
      const { state, tick, frame } = scope(hz);
      for (let i = 0; i <= hz * 2; i++) {
        signal(frame, 24 + i / hz, 1 / hz, 16, true);
        tick(i / hz);
      }
      return state;
    }
    const a = run(60), b = run(240);
    expect(a.stamps).toEqual(b.stamps);
    let max = 0;
    for (let i = 0; i < a.points.array.length; i++) max = Math.max(max, Math.abs(a.points.array[i] - b.points.array[i]));
    expect(max).toBeLessThan(0.0001);
  });

  it('does not resurrect stale sweeps or hold through a repeated trigger', () => {
    const { frame, state, tick } = scope();
    for (let i = 1; i <= 130; i++) {
      if (i === 2 || i === 50) frame.dropCount++;
      tick(i / 60);
      if (i === 8) expect(state.light.value.w).toBeCloseTo(1);
      if (i === 53) expect(state.captureAge.value).toBeCloseTo(51 / 60);
      if (i > 122) expect(state.light.value.w).toBe(0);
      expect(state.spot.value.toArray().every(Number.isFinite)).toBe(true);
    }
  });

  it('prepares once while two stages retain independent traces', async () => {
    await OscilloscopeScene.prepare();
    const a = scope(), b = scope();
    a.frame.wave.fill(0.52);
    a.tick(1 / 60);
    expect(a.state.trace).not.toEqual(b.state.trace);
    expect(a.state.points).not.toBe(b.state.points);
    expect(a.scene.rgbShiftFactor).toBeLessThan(0.1);
  });
});
