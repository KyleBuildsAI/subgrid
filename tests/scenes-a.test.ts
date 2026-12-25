import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { PALETTES } from '../src/viz/palette';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { MOMENTS, signal } from '../src/viz/scene-lab';
import { createPose, type VizScene } from '../src/viz/scene-types';
import { CityScene } from '../src/viz/scenes/city';
import { area, breakCrystal, crystalBody, crystalPlanes, dot, volume } from '../src/viz/scenes/crystal';
import { companion, level } from '../src/viz/scenes/screen';
import { ShardsScene } from '../src/viz/scenes/shards';
import { SingularityScene } from '../src/viz/scenes/singularity';
import { TempestScene } from '../src/viz/scenes/tempest';

const colors = {
  main: new THREE.Color(PALETTES[0].main),
  hot: new THREE.Color(PALETTES[0].hot),
  deep: new THREE.Color(PALETTES[0].deep),
  background: new THREE.Color('#030402'),
};
const beat = 60 / 174;
const drop = 72 * beat;
const scenes = [CityScene, SingularityScene, ShardsScene, TempestScene];

/** Plays the lab signal into a scene. */
function play(scene: VizScene, hz: number, from: number, until: number): void {
  const frame = createFrame();
  for (let i = 0; ; i++) {
    const time = Math.min(until, from + i / hz);
    signal(frame, time, 1 / hz);
    scene.update(frame, time, colors, 0.73);
    if (time === until) break;
  }
}

/** Every number the scene hands to the GPU or the camera. */
function state(scene: VizScene, time: number): number[] {
  const pose = createPose();
  scene.cameraPose(createFrame(), time, pose);
  const numbers = [...pose.position.toArray(), ...pose.target.toArray(), pose.roll, pose.fov];
  const record = (value: unknown): void => {
    if (typeof value === 'number') numbers.push(value);
    else if (Array.isArray(value)) value.forEach(record);
    else if (value instanceof THREE.Vector4 || value instanceof THREE.Vector3 || value instanceof THREE.Vector2 || value instanceof THREE.Color) {
      numbers.push(...value.toArray());
    } else if (value instanceof THREE.UniformNode) record(value.value);
  };
  // The time stamps of the scene itself start at minus infinity.
  Object.entries(scene).filter(([name]) => !name.startsWith('last')).forEach(([, value]) => record(value));
  return numbers;
}

interface Uniform<T> {
  value: T;
}

describe('CITY, SINGULARITY, SHARDS and TEMPEST', () => {
  it('are registered with the energy that AUTO matches to the music', () => {
    const energy = Object.fromEntries(NATIVE_SCENES.map((info) => [info.slug, info.energy]));
    expect(energy).toMatchObject({ city: 0.8, singularity: 0.55, shards: 0.65, tempest: 0.45 });
  });

  for (const Scene of scenes) {
    it(Scene.name + ' reaches the same state at 60 and 240 Hz and stays finite', () => {
      for (const { time } of MOMENTS) {
        const slow = new Scene();
        const fast = new Scene();
        const start = Math.max(0, Math.floor((time - 2) * 60) / 60);
        play(slow, 60, start, time);
        play(fast, 240, start, time);
        const a = state(slow, time);
        const b = state(fast, time);
        expect(a.length).toBe(b.length);
        expect(a.every(Number.isFinite)).toBe(true);
        expect(a).toContain(0.73);
        expect(Math.max(...a.map((value, i) => Math.abs(value - b[i])))).toBeLessThan(0.01);
      }
    }, 30_000);

    it(Scene.name + ' does not play hits that happened while it was away', () => {
      const idle = new Scene();
      const back = new Scene();
      play(back, 60, drop - 3, drop - 1);
      const frame = createFrame();
      const time = drop + 0.05;
      signal(frame, time, 1 / 60);
      idle.update(frame, time, colors, 1);
      back.update(frame, time, colors, 1);
      const pose = [createPose(), createPose()];
      idle.cameraPose(frame, time, pose[0]);
      back.cameraPose(frame, time, pose[1]);
      expect(pose[1].fov).toBeCloseTo(pose[0].fov, 6);
      expect(pose[1].position.distanceTo(pose[0].position)).toBeLessThan(1e-6);
    });
  }

  it('never lets lightning strike more than three times in a second', () => {
    const scene = new TempestScene();
    const flash = (scene as unknown as { flash: Uniform<number> }).flash;
    const frame = createFrame();
    frame.playing = true;
    frame.dt = 1 / 240;
    let strikes = 0;
    let before = 0;
    let rising = false;
    for (let i = 0; i <= 480; i++) {
      if (i % 24 === 12) frame.snareCount++;
      scene.update(frame, i / 240, colors, 1);
      if (flash.value > before && !rising) strikes++;
      rising = flash.value > before;
      before = flash.value;
    }
    expect(strikes).toBeGreaterThan(3);
    expect(strikes).toBeLessThanOrEqual(6);
  });

  it('breaks the crystal on a drop and has it whole again after four bars', () => {
    const scene = new ShardsScene();
    const apart = (scene as unknown as { apart: Uniform<THREE.Vector3> }).apart;
    play(scene, 60, drop - 1, drop + 0.8);
    expect(apart.value.x).toBeGreaterThan(0.6);
    expect(apart.value.z).toBe(1);
    play(scene, 60, drop + 0.8, drop + 16 * beat);
    expect(apart.value.toArray()).toEqual([0, 0, 0]);
  });

  it('flies farther through the city with a kick, and farthest with a drop', () => {
    const flown = (from: number) => {
      const scene = new CityScene();
      play(scene, 60, from, from + beat * 4);
      return (scene as unknown as { distance: number }).distance;
    };
    expect(flown(0)).toBeLessThan(flown(40 * beat));
    expect(flown(40 * beat)).toBeLessThan(flown(drop - beat) - 40);
  });
});

describe('the crystal of SHARDS', () => {
  const planes = crystalPlanes();
  const pieces = breakCrystal(planes, 116);

  it('is closed: every edge belongs to two sides', () => {
    const edges = new Map<string, number>();
    const name = (point: readonly number[]) => point.map((x) => (Math.round(x * 1e4) / 1e4 + 0).toFixed(4)).join();
    for (const { corners } of crystalBody(planes)) {
      for (const [i, corner] of corners.entries()) {
        const edge = [name(corner), name(corners[(i + 1) % corners.length])].sort().join('|');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    expect([...edges.values()].every((count) => count === 2)).toBe(true);
  });

  it('is filled by its pieces without gaps or overlap', () => {
    const whole = volume({ centre: [0, 0, 0], sides: crystalBody(planes) });
    expect(pieces).toHaveLength(116);
    expect(pieces.reduce((sum, piece) => sum + volume(piece), 0) / whole).toBeCloseTo(1, 4);
  });

  it('lists the outer facets of a piece first, with corners that lie in their planes', () => {
    for (const { sides } of pieces) {
      const outer = sides.filter((side) => side.plane.facet >= 0).length;
      expect(sides.slice(0, outer).every((side) => side.plane.facet >= 0)).toBe(true);
      for (const { plane, corners } of sides) {
        expect(area(corners)).toBeGreaterThanOrEqual(0);
        for (const corner of corners) expect(Math.abs(dot(plane.normal, corner) - plane.distance)).toBeLessThan(1e-5);
      }
    }
  });
});

describe('palette helpers', () => {
  it('turn the hue by 36 degrees and limit the luminance without changing the hue', () => {
    const hue = (color: THREE.Color) => color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h * 360;
    for (const { main } of PALETTES) {
      const original = new THREE.Color(main);
      const turned = companion(new THREE.Color(), original);
      expect(Math.abs(((hue(turned) - hue(original) + 540) % 360) - 180)).toBeCloseTo(36, 1);
      const dimmed = level(original.clone(), 0.2);
      expect(0.2126 * dimmed.r + 0.7152 * dimmed.g + 0.0722 * dimmed.b).toBeLessThanOrEqual(0.2001);
      expect(dimmed.r * original.g).toBeCloseTo(dimmed.g * original.r, 6);
    }
  });
});

interface ShaderBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  context: { material: THREE.Material };
  build(): void;
  vertexShader: string;
  fragmentShader: string;
}

describe('shader graphs', () => {
  it.each([false, true])('build offline with forceWebGL=%s', (forceWebGL) => {
    const canvas = { width: 1920, height: 1080 } as HTMLCanvasElement;
    const renderer = new THREE.WebGPURenderer({ canvas, forceWebGL });
    renderer.hasFeature = () => false;
    const backend = renderer.backend as unknown as {
      extensions?: { has(name: string): boolean };
      createNodeBuilder(mesh: THREE.Object3D, renderer: THREE.WebGPURenderer): ShaderBuilder;
    };
    backend.extensions ??= { has: () => false };
    for (const Scene of scenes) {
      const scene = new Scene();
      scene.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        const builder = backend.createNodeBuilder(object, renderer);
        builder.scene = new THREE.Scene();
        builder.camera = new THREE.PerspectiveCamera();
        builder.context.material = object.material as THREE.Material;
        builder.build();
        expect(builder.vertexShader, scene.name).toContain(forceWebGL ? 'gl_Position' : '@vertex');
        expect(builder.fragmentShader, scene.name).toContain(forceWebGL ? 'void main' : '@fragment');
        expect(builder.vertexShader + builder.fragmentShader, scene.name).not.toMatch(/undefined|NaN|Infinity/);
      });
    }
  }, 60_000);
});
