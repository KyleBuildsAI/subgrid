import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createScene } from '../src/viz/scene-list';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createPose } from '../src/viz/scene-types';
import { WaterfallScene } from '../src/viz/scenes/waterfall';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  clock: { value: THREE.Vector4 };
  flood: { value: THREE.Vector4 };
  sound: { value: THREE.Vector4 };
  fade: { value: number };
  rows: Uint8Array;
  record: THREE.DataTexture;
}

function bench(hz = 60) {
  const scene = new WaterfallScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.playing = true;
  frame.dt = 1 / hz;
  const draw = (time: number) => scene.update(frame, time, colors, 1);
  const row = (age: number, band: number, channel = 0) => {
    const { width, height } = state.record.image;
    const n = (state.clock.value.y + height - Math.round(age * 60)) % height;
    return state.rows[(n * width + band) * 2 + channel];
  };
  return { frame, state, scene, draw, row };
}

describe('WATERFALL', () => {
  it('keeps two layers over the full spectrum, with a two-second gravitational descent in 92', () => {
    const scene = createScene(91);
    expect(scene).toBeInstanceOf(WaterfallScene);
    const [, rock, pool, water, spray] = scene.group.children as THREE.Mesh[];
    expect((rock.material as THREE.Material).depthWrite).toBe(true);
    expect((pool.material as THREE.Material).depthWrite).toBe(true);
    expect((spray.material as THREE.Material).depthTest).toBe(true);
    const p = water.geometry.getAttribute('position'), run = water.geometry.getAttribute('run');
    const heights = new Map<number, number>();
    const ranges = [[1, 0, 0], [1, 0, 0]];
    let error = 0;
    for (let i = 0; i < run.count; i++) {
      const u = run.getX(i), age = run.getY(i), layer = ranges[run.getW(i)];
      if (age === 0) heights.set(u, p.getY(i));
      if (age <= 0) continue;
      const h = heights.get(u)! - p.getY(i);
      error = Math.max(error, Math.abs(h - 4.905 * age ** 2));
      layer[0] = Math.min(layer[0], u);
      layer[1] = Math.max(layer[1], u);
      layer[2] = Math.max(layer[2], age);
    }
    expect(error).toBeLessThan(0.00001);
    for (const [lo, hi, last] of ranges) {
      expect([lo, hi]).toEqual([0, 1]);
      expect(last).toBeGreaterThanOrEqual(2);
    }
  });

  it('transports separate spectral bands through the wrap and across pause with no double insert', () => {
    const { frame, state, draw, row } = bench();
    for (let i = 0; i <= 233; i++) {
      frame.spectrum.fill(0);
      if (i === 113) frame.spectrum[1] = 1;
      if (i === 185) frame.spectrum[127] = 0.7;
      if (i === 206) frame.spectrum[56] = 0.4;
      frame.playing = i < 207;
      draw(i / 60);
    }
    expect(row(2, 1)).toBe(255);
    expect(row(2, 0)).toBe(0);
    expect(row(0.8, 127)).toBe(178);
    expect(row(0.45, 56)).toBe(102);
    expect(row(0.4, 56)).toBe(0);
    const version = state.record.version, copy = Uint8Array.from(state.rows);
    draw(233 / 60);
    expect(state.record.version).toBe(version);
    expect(state.rows.every((n, i) => n === copy[i])).toBe(true);
    draw(234 / 60);
    expect(row(2, 1)).toBe(0);
    expect(row(0.45, 56)).toBe(0);
  });

  it('interpolates missed ticks, clears gaps and rewinds, and keeps stage data independent', async () => {
    await WaterfallScene.prepare();
    const { frame, state, draw, row } = bench(30);
    const b = bench();
    draw(0);
    frame.spectrum[73] = 1;
    draw(1 / 30);
    expect(row(1 / 60, 73)).toBe(128);
    expect(row(0, 73)).toBe(255);
    expect(b.state.rows.some(Boolean)).toBe(false);
    frame.spectrum.fill(0);
    frame.kickCount++;
    frame.dropCount++;
    draw(21);
    expect(state.rows.some(Boolean)).toBe(false);
    expect(state.flood.value.y).toBe(0);
    frame.spectrum[8] = 0.8;
    draw(21.05);
    expect(row(0, 8)).toBe(204);
    frame.spectrum.fill(0);
    draw(0.006);
    expect(state.rows.some(Boolean)).toBe(false);
  });

  it('carries the kick separately from the spectrum, with independent spray, ripples and drops', () => {
    const { frame, state, draw, row } = bench();
    draw(0);
    frame.kickCount++;
    for (let i = 1; i <= 60; i++) draw(i / 60);
    expect(row(0.9, 7, 1)).toBe(255);
    expect(row(0.9, 117, 1)).toBe(255);
    expect(row(0.9, 117)).toBe(0);
    expect(row(0, 7, 1)).toBe(0);
    frame.snareCount++;
    frame.bass = 0.46;
    frame.high = 0.71;
    draw(61 / 60);
    expect(state.sound.value.toArray()).toEqual([0, 0.46, 0.71, 1]);
    expect(state.clock.value.w).toBe(0);
    draw(62 / 60);
    expect(state.sound.value.w).toBeLessThan(1);
    expect(state.clock.value.w).toBeGreaterThan(0);
    expect(state.clock.value.w).toBeLessThan(0.25);
    // Keep the shared hit clock on a real 60 Hz cadence through the rise.
    for (let i = 63; i <= 65; i++) draw(i / 60);
    expect(state.clock.value.w).toBeGreaterThan(0.9);
    for (let i = 66; i < 126; i++) draw(i / 60);
    expect(state.clock.value.w).toBeLessThan(0.04);

    // Deliver a 50 ms frame, including the actual delta as the stage does.
    frame.snareCount++;
    draw(126 / 60);
    frame.dt = 0.05;
    draw(129 / 60);
    expect(state.clock.value.w).toBeGreaterThan(0.8);
    // On return to a scene after missed frames, stale foam should clear.
    frame.dt = 1 / 60;
    draw(132 / 60);
    expect(state.clock.value.w).toBeLessThan(0.001);
  });

  it('opens the lip, raises the mist, then ends the whole drop at two seconds despite retriggers', () => {
    const { frame, state, draw } = bench();
    draw(0);
    frame.dropCount++;
    for (let i = 1; i <= 121; i++) {
      if (i === 27) frame.dropCount++;
      draw(i / 60);
      const { x, y, z } = state.flood.value;
      if (i === 1) expect([x, y, z]).toEqual([0, 0, 0]);
      if (i === 7) { expect(y).toBe(1); expect(z).toBeLessThan(0.1); }
      if (i === 49) expect(z).toBe(1);
      if (i === 108) { expect(y).toBe(0); expect(z).toBeGreaterThan(0); }
    }
    expect(state.flood.value.x).toBeCloseTo(2);
    expect(state.flood.value.toArray().slice(1)).toEqual([0, 0, 0]);
  });

  it('continues to fall and move the camera in silence and honours fades', () => {
    const { scene, frame, state } = bench();
    frame.playing = false;
    const p = createPose(), q = createPose();
    scene.cameraPose(frame, 0, p);
    scene.update(frame, 0.062, colors, 0.65);
    scene.cameraPose(frame, 0.062, q);
    expect(q.position.distanceTo(p.position)).toBeGreaterThan(0);
    expect(state.clock.value.x).toBe(0.062);
    expect(state.fade.value).toBe(0.65);
  });

  it('agrees on the two seconds of data and drop at 60 and 240 Hz', () => {
    const a = bench(60), b = bench(240);
    for (const { frame, draw } of [a, b]) {
      for (let i = 0; i <= Math.round(25.6 / frame.dt); i++) {
        const t = i * frame.dt;
        signal(frame, t, frame.dt);
        draw(t);
      }
    }
    const s = a.state, t = b.state;
    expect(s.clock.value.clone().sub(t.clock.value).length()).toBeLessThan(1e-7);
    expect(s.flood.value.clone().sub(t.flood.value).length()).toBeLessThan(1e-7);
    expect(s.sound.value.clone().sub(t.sound.value).length()).toBeLessThan(1e-7);
    expect(Math.max(...s.rows.map((n, i) => Math.abs(n - t.rows[i])))).toBeLessThanOrEqual(1);
  });
});
