import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { DaybreakScene } from '../src/viz/scenes/daybreak';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};
interface Forest {
  haze: { value: number };
  glint: { value: number };
  opening: number;
  rays: { value: THREE.Vector3 };
  flare: { value: THREE.Vector2 };
  distance: { value: THREE.Vector3 };
  power: { value: THREE.Vector3 };
  lastFlare: number;
  landscape: { shadow: THREE.DataTexture; forest: THREE.BufferGeometry };
}
function setup() {
  const scene = new DaybreakScene(), state = scene as unknown as Forest;
  const frame = createFrame();
  frame.dt = 1 / 60;
  frame.playing = true;
  const tick = (step: number) => scene.update(frame, step * frame.dt, colors, 1);
  tick(0);
  return { scene, state, frame, tick };
}

describe('DAYBREAK', () => {
  it('occupies slot 78 and projects trunk obstructions into the solar depth field', () => {
    expect(createScene(77)).toBeInstanceOf(DaybreakScene);
    const { state } = setup();
    const { shadow, forest } = state.landscape;
    const { data, width, height } = shadow.image;
    if (!(data instanceof Uint8Array)) throw Error('Expected a byte depth texture');
    const blocked = (x: number, y: number, d: number) => {
      const a = Math.floor(width * (0.59 + 0.5 * (x - 6.6) / (45 - d)));
      const b = Math.floor(height * (0.51 + 0.75 * (y - 8.1) / (45 - d)));
      return (data[b * width + a] / 255) * 52;
    };
    const layers = [[-3.56, 4.23], [-2.69, 6.37], [-1.61, 9.74], [3.8, 10.26], [-4.64, 14.6], [8.95, 16.26], [-4.39, 23.85]];
    for (const [x, d] of layers) expect(blocked(x, 0.63, d)).toBeLessThan(45 - d + 0.41);
    expect(data.includes(255)).toBe(true);
    expect(forest.getAttribute('position').count).toBe(forest.getAttribute('bark').count);
  });

  it('moves the eye in silence and carries simultaneous pulses towards it without jumping on re-entry', () => {
    const { scene, state, frame, tick } = setup();
    const a = createPose(), b = createPose();
    frame.playing = false;
    scene.cameraPose(frame, 0, a);
    scene.cameraPose(frame, 3, b);
    expect(a.position.distanceTo(b.position)).toBeGreaterThan(0.1);
    frame.playing = true;
    frame.kickCount++;
    tick(1);
    for (let i = 2; i <= 11; i++) tick(i);
    const far = state.distance.value.y;
    frame.kickCount++;
    for (let i = 12; i <= 21; i++) tick(i);
    expect(state.distance.value.y).toBeLessThan(far);
    expect(state.distance.value.y).toBeLessThan(state.distance.value.z);
    expect(state.power.value.y * state.power.value.z).toBeGreaterThan(0.1);
    tick(66);
    expect(state.power.value.lengthSq()).toBe(0);
    tick(0);
    expect(state.opening).toBe(0);
    expect(state.flare.value.y).toBe(0);
  });

  it('changes haze on bass and mote flux on highs, and accepts at most three shaft strikes per second', () => {
    const { state, frame, tick } = setup();
    const quiet = [state.haze.value, state.glint.value];
    frame.bass = 1;
    tick(1);
    expect(state.haze.value).toBeGreaterThan(quiet[0]);
    expect(state.glint.value).toBe(quiet[1]);
    frame.high = 1;
    const onsets = new Set<number>();
    for (let n = 2; n <= 61; n++) {
      frame.snareCount++;
      tick(n);
      onsets.add(state.lastFlare);
    }
    expect(onsets.size).toBe(3);
    expect(state.glint.value).toBeGreaterThan(quiet[1]);
    expect(state.opening).toBe(0);
  });

  it('honours a fractional fade and only skips destination reads at unity', () => {
    const { scene, frame } = setup();
    const surfaces: THREE.Material[] = [];
    scene.group.traverse(child => {
      if (child instanceof THREE.Mesh && child.renderOrder < 12) surfaces.push(child.material);
    });
    expect(surfaces).toHaveLength(2);
    for (const gain of [1, 0.49, 0, 1]) {
      scene.update(frame, 0, colors, gain);
      for (const material of surfaces) expect(material.blending).toBe(gain < 1 ? THREE.NormalBlending : THREE.NoBlending);
    }
  });

  it('sweeps the aperture for two seconds with the same trajectory at 60 and 240 Hz', () => {
    function sample(hz: number) {
      const { scene, state, frame } = setup();
      const drop = 72 * 60 / 174;
      const snapshots = [];
      for (let i = -hz; i <= 2 * hz; i++) {
        const t = drop + i / hz;
        signal(frame, t, 1 / hz);
        scene.update(frame, t, colors, 1);
        if (i >= 0 && i % (hz / 4) === 0) snapshots.push([state.opening, ...state.rays.value.toArray(), ...state.distance.value.toArray()]);
      }
      return snapshots;
    }
    const slow = sample(60), fast = sample(240);
    expect(slow[0][0]).toBe(0);
    expect(slow[1][0]).toBe(1);
    expect(slow[4][1]).toBeGreaterThan(slow[1][1] + 0.16);
    expect(slow[8][0]).toBe(0);
    slow.flat().forEach((x, i) => expect(x).toBeCloseTo(fast.flat()[i], 5));
  });
});
