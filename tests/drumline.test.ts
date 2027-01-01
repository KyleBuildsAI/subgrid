import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene, onDemand } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { DrumlineScene } from '../src/viz/scenes/drumline';

const colors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};

interface State {
  previous: { value: THREE.Vector2 };
  time: { value: THREE.Vector4 };
  impact: { value: THREE.Vector4 };
  light: { value: THREE.Vector4 };
  fade: { value: number };
}

function bench(hz = 60) {
  const scene = new DrumlineScene(), state = scene as unknown as State;
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.playing = true;
  const draw = (t: number) => scene.update(frame, t, colors, 1);
  draw(0);
  return { scene, state, frame, draw };
}

describe('DRUMLINE', () => {
  it('loads only on demand in slot 93 and shares no live controls between screens', async () => {
    const prepare = onDemand(92);
    expect(prepare).toBe(DrumlineScene.prepare);
    await prepare!();
    expect(createScene(92)).toBeInstanceOf(DrumlineScene);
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

  it('anchors contact shadows to the same sites and keeps every bead inside the hoop', () => {
    const [room, hoop, head, crown, spray, stick] = bench().scene.group.children as THREE.Mesh[];
    expect(room.renderOrder).toBeLessThan(head.renderOrder);
    expect((hoop.material as THREE.Material).depthWrite).toBe(true);
    expect((head.material as THREE.Material).depthWrite).toBe(true);
    expect((spray.material as THREE.Material).depthTest).toBe(true);
    const body = spray.geometry as THREE.InstancedBufferGeometry;
    const site = body.getAttribute('bed');
    expect(body.instanceCount).toBe(site.count);
    expect(site.count).toBe(body.getAttribute('throwData').count);
    expect(site.count).toBeGreaterThan(10000);
    let n = 0, err = 0;
    while (site.getW(n) < 0) n++;
    for (let i = 0; i < n; i++) {
      err = Math.max(err, Math.abs(site.getX(i) - site.getX(i + n)), Math.abs(site.getY(i) - site.getY(i + n)),
        Math.hypot(site.getX(i), site.getY(i)) + site.getZ(i) - 0.985, Math.abs(site.getW(i + n)));
    }
    expect(n).toBeGreaterThan(1000);
    expect(err).toBe(0);
    const jet = crown.geometry.getAttribute('jet');
    for (let i = 0; i < jet.count; i += 273) {
      expect(jet.getX(i)).toBeCloseTo(jet.getX(i + 272));
      expect(jet.getW(i)).toBe(jet.getW(i + 272));
    }
    expect((stick.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(9);
  });

  it('times the travelling trough independently of bass bow, snare and glitter', () => {
    const { frame, draw, state } = bench();
    frame.kickCount++;
    draw(1 / 60);
    for (let i = 2; i <= 7; i++) draw(i / 60);
    expect(state.time.value.y).toBeCloseTo(0.1);
    expect(state.impact.value.x).toBeGreaterThan(0.55);
    expect(state.impact.value.y).toBe(0);
    frame.snareCount++;
    frame.bass = 0.83;
    frame.high = 0.64;
    for (let i = 8; i <= 11; i++) draw(i / 60);
    expect(state.light.value.y).toBe(1);
    expect(state.impact.value.y).toBeGreaterThan(0.35);
    expect(state.impact.value.z).toBe(0.83);
    expect(state.light.value.z).toBe(0.64);
    for (let i = 12; i < 50; i++) draw(i / 60);
    expect(state.impact.value.x + state.impact.value.y + state.light.value.y).toBe(0);
  });

  it('retains the old crests through rapid strikes and clears stale launches on return', () => {
    const { frame, state, draw } = bench();
    for (let i = 1; i <= 22; i++) {
      if (i % 10 === 1) frame.kickCount++;
      draw(i / 60);
    }
    expect(state.time.value.y).toBeCloseTo(1 / 60);
    expect(state.previous.value.x).toBeCloseTo(11 / 60);
    expect(state.previous.value.y).toBeCloseTo(21 / 60);
    draw(4);
    expect(state.previous.value.toArray()).toEqual([0.62, 0.62]);
  });

  it('opens the splash, lets it fall and keeps secondary droplets in the two-second event', () => {
    const { frame, draw, state } = bench();
    frame.dropCount++;
    for (let i = 1; i <= 122; i++) {
      if (i === 31) frame.dropCount++;
      draw(i / 60);
      if (i === 1) expect(state.impact.value.w).toBe(0);
      if (i === 23) expect(state.impact.value.w).toBeGreaterThan(0.99);
      if (i === 48) expect(state.impact.value.w).toBeLessThan(0.6);
      if (i === 72) {
        expect(state.impact.value.w).toBe(0);
        expect(state.light.value.w).toBeGreaterThan(0);
      }
    }
    expect(state.time.value.w).toBe(2);
    expect(state.light.value.w).toBe(0);
    frame.dropCount++;
    frame.kickCount++;
    frame.snareCount++;
    draw(22);
    expect(state.time.value.w).toBe(2);
    expect(state.impact.value.x + state.impact.value.y).toBe(0);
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
            ...state.impact.value.toArray(), ...state.previous.value.toArray(),
            ...state.light.value.toArray(),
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
