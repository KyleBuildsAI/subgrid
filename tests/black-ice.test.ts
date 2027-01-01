import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { signal } from '../src/viz/scene-lab';
import { createScene } from '../src/viz/scene-list';
import { createPose } from '../src/viz/scene-types';
import { BlackIceScene } from '../src/viz/scenes/black-ice';

const colors = {
  main: new THREE.Color('#09bff8'), hot: new THREE.Color('#c9feff'),
  deep: new THREE.Color('#004263'), background: new THREE.Color('#030407'),
};
interface Sheet {
  splits: THREE.BufferGeometry;
  states: THREE.Vector4[];
  strikes: { start: number; offset: number; beat: number }[];
  snare: number;
  rise: { value: number };
  deep: { value: number };
  frost: { value: number };
  travel: { value: number };
}
function fixture(hz = 60) {
  const scene = new BlackIceScene(), lake = scene as unknown as Sheet;
  const split = lake.states.length - lake.strikes.length;
  const faces = lake.states.slice(0, split), cracks = lake.states.slice(split);
  const frame = createFrame();
  frame.dt = 1 / hz;
  frame.bpm = 120;
  frame.playing = true;
  const tick = (n: number) => scene.update(frame, n / hz, colors, 1);
  tick(0);
  return { scene, lake, faces, cracks, frame, tick };
}

describe('BLACK ICE', () => {
  it('puts gas stacks and connected stress planes inside the metre-thick sheet at slot 95', () => {
    const scene = createScene(94);
    expect(scene).toBeInstanceOf(BlackIceScene);
    const geometry = (attr: string) => (scene.group.children.find(m => m instanceof THREE.Mesh
      && m.geometry.hasAttribute(attr)) as THREE.Mesh).geometry;
    const { pocket, gas } = geometry('pocket').attributes;
    const stacks = new Map<number, Set<number>>();
    let previous = -1;
    for (let i = 0; i < pocket.count; i++) {
      const y = pocket.getY(i), stack = gas.getW(i);
      if (!(y < 0 && y > -1 && y >= previous && pocket.getW(i) > 0)) throw new Error('Gas outside the ice or out of depth order');
      if (!stacks.has(stack)) stacks.set(stack, new Set());
      stacks.get(stack)!.add(y);
      previous = y;
    }
    expect(stacks.size).toBeGreaterThan(20);
    expect(Math.min(...[...stacks.values()].map(s => s.size))).toBeGreaterThanOrEqual(4);
    const shape = geometry('fault'), { position, fault, grain } = shape.attributes;
    const points = new Set<string>();
    let tips = 0, joins = 0;
    let near = -Infinity, far = Infinity, lastTime = 0, lastZ = -Infinity;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
      if (!(y < 0 && y > -1 && Number.isFinite(x + z))) throw new Error('Plane outside the ice');
      if (grain.getY(i) !== 0) continue;
      const key = [fault.getX(i), x, y, z, fault.getY(i)].join('/');
      if (i === 0 || fault.getW(i) !== fault.getW(i - 1)) {
        lastTime = 0;
        lastZ = -Infinity;
        if (fault.getZ(i) > 0) {
          if (!points.has(key)) throw new Error('Orphan fork or mismatched arrival time');
          joins++;
        }
      }
      points.add(key);
      if (fault.getY(i) < lastTime) throw new Error('Wavefront reversed');
      lastTime = fault.getY(i);
      if (grain.getY(i + 2) >= 0 || fault.getZ(i) !== 0) continue;
      if (z <= lastZ) throw new Error('Kick moving away from camera');
      if (lastZ === -Infinity) tips++;
      lastZ = z;
      near = Math.max(near, z);
      far = Math.min(far, z);
    }
    expect(far).toBeLessThan(-20);
    expect(near).toBeGreaterThan(-0.5);
    expect(joins).toBeGreaterThan(5 * tips);
    expect(tips).toBe((scene as unknown as Sheet).strikes.length);
    expect(shape.index!.array.every(i => i < position.count)).toBe(true);
  });

  it('closes a fresh face from its foot toward its own stationary lip without shifting old faults', () => {
    const { lake, faces } = fixture();
    const { position, grain, fault, closure } = lake.splits.attributes;
    expect(closure?.count).toBe(position.count);
    const depth = new THREE.Vector3(), p = new THREE.Vector3(), lip = new THREE.Vector3();
    let closing = 0;
    for (let i = 0; i < position.count; ++i) {
      depth.fromBufferAttribute(closure, i);
      if (grain.getY(i) !== 1 || fault.getX(i) < faces.length) {
        if (depth.lengthSq() !== 0) throw Error('A permanent edge moved during healing');
        continue;
      }
      p.fromBufferAttribute(position, i);
      lip.fromBufferAttribute(position, i - 1);
      if (grain.getY(i - 1) !== 0 || depth.y <= 0 || p.add(depth).distanceTo(lip) > 0.00001) {
        throw Error('A split healed toward the wrong junction');
      }
      closing++;
    }
    expect(closing).toBeGreaterThan(1000);
  });

  it('heals overlapping cracks separately over sixteen actual beats, even through a tempo change', () => {
    const { frame, cracks, tick } = fixture();
    frame.kickCount++;
    tick(1);
    expect(cracks[0].z).toBe(1);
    expect(cracks.filter(c => c.z)).toHaveLength(1);
    for (let n = 2; n <= 241; n++) {
      if (n === 121) frame.kickCount++;
      tick(n);
    }
    expect(cracks[0].z).toBeCloseTo(0.5, 8);
    expect(cracks[1].z).toBeGreaterThan(0.8);
    expect(cracks[0].y).toBeCloseTo(2 * cracks[1].y, 8);
    frame.bpm = 60;
    for (let n = 242; n < 721; n++) tick(n);
    expect(cracks[0].z).toBeGreaterThan(0);
    tick(721);
    expect(cracks[0].z).toBeCloseTo(0, 10);
    expect(cracks[1].z).toBeGreaterThan(0.1);
    for (let n = 722; n <= 961; n++) tick(n);
    expect(cracks.every(c => c.z < 1e-10)).toBe(true);
  });

  it('wraps the strike pool without hiding active branches or changing another stage view', () => {
    const { lake, cracks, faces, frame, tick } = fixture();
    const other = fixture().lake;
    const mesh = lake.splits, count = mesh.drawRange.count;
    expect(mesh).not.toBe(other.splits);
    expect(mesh.index).toBe(other.splits.index);
    expect(count).toBeLessThan(mesh.index!.count);
    // Eight kicks in each four-bar healing window. Cross the pool boundary twice.
    for (let i = 0; i <= cracks.length * 2; i++) {
      frame.kickCount++;
      for (let j = 1; j <= 60; j++) tick(i * 60 + j);
      const active = cracks.map((v, n) => v.z > 0 ? n : -1);
      expect(active.filter(n => n >= 0)).toHaveLength(Math.min(8, i + 1));
      const last = mesh.index!.getX(mesh.drawRange.count - 1);
      expect(mesh.attributes.fault.getX(last)).toBe(faces.length + Math.max(...active));
      expect(other.splits.drawRange.count).toBe(count);
    }
    const end = (2 * cracks.length + 1) * 60;
    for (let n = 1; n <= 480; n++) tick(end + n);
    expect(mesh.drawRange.count).toBe(count);
    expect(other.travel.value).toBe(0);
  });

  it('flashes one old plane at a time with a maximum of three snare attacks in one second', () => {
    const { lake, faces, cracks, frame, tick } = fixture();
    let previous = -Infinity, count = 0;
    for (let n = 1; n <= 60; n++) {
      frame.snareCount++;
      tick(n);
      if (lake.snare !== previous) {
        expect(lake.snare - previous).toBeGreaterThanOrEqual(1 / 3);
        previous = lake.snare;
        count++;
      }
      const lit = faces.filter(f => f.w > 0);
      expect(lit.length).toBeLessThanOrEqual(1);
      if (n === 4) expect(lit[0].w).toBeGreaterThan(0.6);
    }
    expect(count).toBe(3);
    expect(cracks.every(c => c.z === 0)).toBe(true);
  });

  it('separates deep bass, frost glints and the two-second flood', () => {
    const { lake, frame, tick } = fixture(100);
    const base = lake.deep.value, dark = lake.frost.value;
    frame.bass = 1;
    tick(1);
    expect(lake.deep.value).toBeGreaterThan(base + 0.5);
    expect(lake.frost.value).toBe(dark);
    frame.bass = 0;
    frame.high = 0.8;
    tick(2);
    expect(lake.frost.value).toBeGreaterThan(dark + 1);
    expect(lake.deep.value).toBe(base);
    frame.dropCount++;
    for (let n = 0; n <= 200; n++) {
      if (n === 59) frame.dropCount++;
      tick(n + 3);
      if (n === 33) {
        expect(lake.rise.value).toBe(1);
        expect(lake.deep.value).toBeGreaterThan(base + 0.6);
      }
      if (n > 0 && n < 200) expect(lake.rise.value).toBeGreaterThan(0);
    }
    expect(lake.rise.value).toBe(0);
    expect(lake.deep.value).toBe(base);
  });

  it('keeps recent cracks fixed in the passing ice and resets all events on a seek or re-entry', () => {
    const { scene, frame, lake, cracks, faces, tick } = fixture();
    frame.kickCount++;
    frame.snareCount++;
    frame.dropCount++;
    for (let i = 1; i <= 7; i++) tick(i);
    expect(lake.rise.value).toBeGreaterThan(0);
    const z = cracks[0].y, sheet = lake.travel.value;
    for (let i = 8; i <= 20; i++) tick(i);
    expect(cracks[0].y - z).toBeCloseTo(lake.travel.value - sheet, 9);
    frame.playing = false;
    frame.kickCount++;
    tick(1007);
    expect(cracks.every(v => v.lengthSq() === 0)).toBe(true);
    expect(lake.rise.value).toBe(0);
    expect(faces.every(f => f.w === 0)).toBe(true);
    tick(0);
    const a = createPose(), b = createPose();
    scene.cameraPose(frame, 0, a);
    const start = lake.travel.value;
    tick(1);
    scene.cameraPose(frame, 1 / 60, b);
    expect(b.position.distanceTo(a.position)).toBeGreaterThan(0);
    expect(lake.travel.value).toBeGreaterThan(start);
    frame.playing = true;
    frame.kickCount++;
    tick(2);
    expect(cracks[0].z).toBe(1);
    expect(cracks[1].z).toBe(0);
  });

  it('reproduces the same strike shapes, energy, snare selection and motion at 60 and 240 Hz', () => {
    function run(hz: number) {
      const { scene, frame, lake } = fixture(hz);
      const drop = 72 * 60 / 174;
      const values: number[] = [];
      for (let n = -hz; n <= 3 * hz; n++) {
        const t = drop + n / hz;
        signal(frame, t, 1 / hz);
        scene.update(frame, t, colors, 1);
        if (n % (hz / 20)) continue;
        values.push(lake.travel.value, lake.rise.value, lake.deep.value, lake.frost.value);
        for (const v of lake.states) values.push(...v);
      }
      return values;
    }
    const a = run(60), b = run(240);
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThan(1e-6);
  });
});
