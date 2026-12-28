import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { createScene } from '../src/viz/scene-list';
import { createPose, type VizScene } from '../src/viz/scene-types';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { PALETTES } from '../src/viz/palette';

const studio = NATIVE_SCENES.slice(16);
const frame = createFrame();

function render(scene: VizScene, at: number, gain: number, palette: number) {
  const { main, hot, deep } = PALETTES[palette];
  const colors = {
    main: new THREE.Color(main), hot: new THREE.Color(hot), deep: new THREE.Color(deep),
    background: new THREE.Color('#030402'),
  };
  frame.time = at;
  frame.playing = gain > 0;
  for (const key of ['sub', 'bass', 'lowMid', 'mid', 'high', 'air', 'level', 'loudness', 'kick', 'snare', 'drop', 'intensity'] as const) {
    frame[key] = gain;
  }
  for (let i = 0; i < frame.wave.length; i++) frame.wave[i] = gain * Math.sin(i * 0.71);
  for (let i = 0; i < frame.spectrum.length; i++) frame.spectrum[i] = gain * (0.75 + 0.25 * Math.cos(i * 0.49));
  scene.update(frame, at, colors, 1);
  const pose = createPose();
  scene.cameraPose(frame, at, pose);
  const camera = [...pose.position, ...pose.target, pose.fov, pose.roll, scene.fogNear, scene.fogFar];
  expect(camera.every(Number.isFinite)).toBe(true);
  expect(pose.position.distanceTo(pose.target)).toBeGreaterThan(0.01);
  expect(scene.fogFar).toBeGreaterThan(scene.fogNear);
  expect(pose.fov).toBeGreaterThan(0);
  expect(pose.fov).toBeLessThan(150);
  let count = 0, sum = 0, n = 0;
  function read(values: ArrayLike<number>, length = values.length) {
    for (let i = 0; i < length; i++) {
      const value = values[i];
      if (!Number.isFinite(value)) throw new Error(scene.name + ' produced an invalid vertex, transform or colour at ' + at);
      sum += value * ((n++ % 17) + 1);
    }
  }
  scene.group.updateMatrixWorld();
  scene.group.traverseVisible((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    read(object.matrixWorld.elements);
    if (object instanceof THREE.InstancedMesh) {
      expect(object.count).toBeLessThanOrEqual(object.instanceMatrix.count);
      read(object.instanceMatrix.array, object.count * 16);
      if (object.instanceColor) read(object.instanceColor.array, object.count * 3);
      count += object.count;
    } else {
      for (const name of ['position', 'color', 'normal']) {
        const attribute = object.geometry.getAttribute(name);
        if (attribute) read(attribute.array);
      }
      count++;
    }
  });
  expect(count).toBeGreaterThan(0);
  return [count, sum, ...camera];
}

describe('native scene construction', () => {
  it('rejects an unavailable slot without falling through to any other scene', () => {
    for (const index of [-1, 0.1, 100, NaN]) expect(() => createScene(index)).toThrow('Unknown scene');
  });

  it.each(studio.map(({ name }, i) => [name, i + 16] as const))('%s uploads finite geometry and responds to sound, time and palette', (name, index) => {
    const scene = createScene(index);
    expect(scene.name).toBe(name);
    const resting = render(scene, 0, 0, 0);
    const silent = render(scene, 2.1, 0, 0);
    expect(silent).not.toEqual(resting);
    const peak = render(scene, 2.1, 1, 0);
    expect(peak).not.toEqual(silent);
    for (const palette of [1, 2, 3]) expect(render(scene, 2.1, 1, palette)).not.toEqual(peak);
    render(scene, 86_400.425, 0.7, 0);
    render(scene, 0, 0, 0);
  });

  it('gives the 84 additions different geometry and camera arrangements', () => {
    const poses = new Set(studio.map((_, i) => JSON.stringify(render(createScene(i + 16), 3.28, 0.62, 0))));
    expect(poses.size).toBe(84);
  });

  it('retains spectrum history through two renders of the same frame', () => {
    const waterfall = createScene(91);
    expect(waterfall.name).toBe('WATERFALL');
    render(waterfall, 1, 1, 0);
    render(waterfall, 1.05, 0.6, 0);
    const current = render(waterfall, 1.1, 0, 0);
    expect(render(waterfall, 1.1, 0, 0)).toEqual(current);
    expect(render(createScene(91), 1.1, 0, 0)).not.toEqual(current);
  });
});
