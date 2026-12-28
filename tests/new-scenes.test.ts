import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { PALETTES } from '../src/viz/palette';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { createScenes } from '../src/viz/scene-list';
import { createPose, type VizScene } from '../src/viz/scene-types';
import { difference, exposure, MOMENTS, signal } from '../src/viz/scene-lab';
import { accent, Reaction } from '../src/viz/scenes/reaction';
import { TunnelScene } from '../src/viz/scenes/tunnel';
import { LasersScene } from '../src/viz/scenes/lasers';
import { SwarmScene } from '../src/viz/scenes/swarm';
import { ChromeScene } from '../src/viz/scenes/chrome';

const colors = {
  main: new THREE.Color(PALETTES[0].main),
  hot: new THREE.Color(PALETTES[0].hot),
  deep: new THREE.Color(PALETTES[0].deep),
  background: new THREE.Color('#030402'),
};

const scenes = [TunnelScene, LasersScene, SwarmScene, ChromeScene];
const beat = 60 / 174;
const drop = 72 * beat;

describe('scene lab', () => {
  it('schedules eighth-note syncopation, the backbeat and the drop by absolute time', () => {
    const frame = createFrame();
    const events = [0, 8, 9, 10, 10.5, 11, 12, 72];
    const observed = events.map((n) => {
      signal(frame, n * beat, 1 / 60);
      return [frame.kickCount, frame.snareCount, frame.dropCount];
    });
    expect(observed).toEqual([[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 0], [2, 1, 0], [2, 2, 0], [3, 2, 0], [33, 32, 1]]);
    expect(MOMENTS).toHaveLength(8);
    expect(MOMENTS[6].time).toBeCloseTo(drop + 0.1);
    expect(MOMENTS[7].time).toBeCloseTo(drop + 0.8);
    for (const { time } of MOMENTS) {
      signal(frame, time, 1 / 60);
      expect(Math.min(...frame.spectrum)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...frame.spectrum)).toBeLessThanOrEqual(1);
      expect(Math.max(...frame.spectrum)).toBeGreaterThan(Math.min(...frame.spectrum));
      const previous = frame.spectrum.slice();
      signal(frame, time, 1 / 240);
      expect(frame.spectrum).toEqual(previous);
    }
  });

  it('scores RGB independently of alpha, with separate white and lit counts', () => {
    const a = Uint8ClampedArray.of(0, 0, 0, 255, 255, 0, 0, 255);
    const b = Uint8ClampedArray.of(0, 0, 0, 0, 255, 255, 255, 0);
    expect(exposure(a)).toEqual({ lit: 0.5, white: 0, mean: 1 / 6 });
    expect(exposure(b)).toEqual({ lit: 0.5, white: 0.5, mean: 0.5 });
    expect(difference(a, b)).toBeCloseTo(1 / 3);
    expect(difference(a, a)).toBe(0);
    expect(() => difference(a, b.subarray(4))).toThrow();
  });
});

describe('shared hit clock', () => {
  it('discards old hits on entry and after gaps, and counts each new hit only once', () => {
    const frame = createFrame();
    const hits = new Reaction();
    for (const t of [drop + 0.1, drop + 1.7]) {
      signal(frame, t, 1 / 60);
      hits.update(frame, t);
      expect([hits.kickCount, hits.snareCount, hits.dropCount]).toEqual([0, 0, 0]);
      expect(Math.min(hits.kickAge, hits.snareAge, hits.dropAge)).toBeGreaterThan(2);
    }
    frame.kickCount++;
    frame.snareCount++;
    frame.dropCount++;
    hits.update(frame, drop + 1.71);
    hits.update(frame, drop + 1.72);
    expect([hits.kickCount, hits.snareCount, hits.dropCount]).toEqual([1, 1, 1]);
    expect(hits.dropAge).toBeCloseTo(0.01);
  });

  it('rotates display hue without altering the palette', () => {
    for (const { main } of PALETTES) {
      const original = new THREE.Color(main);
      const turned = accent(new THREE.Color(), original);
      const hue = (color: THREE.Color) => color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h;
      expect(((hue(turned) - hue(original) + 1) % 1) * 360).toBeCloseTo(32, 2);
      expect(original.getHexString()).toBe(main.slice(1));
    }
  });
});

function advance(scene: VizScene, hz: number, until: number, start = 0): void {
  const frame = createFrame();
  for (let i = 0; ; i++) {
    const time = Math.min(until, start + i / hz);
    signal(frame, time, 1 / hz);
    scene.update(frame, time, colors, 0.73);
    if (time === until) break;
  }
}

function state(scene: VizScene, time: number): number[] {
  const numbers: number[] = [];
  const pose = createPose();
  scene.cameraPose(createFrame(), time, pose);
  numbers.push(...pose.position.toArray(), ...pose.target.toArray(), pose.roll, pose.fov);
  const record = (value: unknown): void => {
    if (typeof value === 'number') numbers.push(value);
    else if (Array.isArray(value)) value.forEach(record);
    else if (value instanceof Float32Array || value instanceof THREE.BufferAttribute) {
      numbers.push(...(value instanceof Float32Array ? value : value.array));
    } else if (value instanceof THREE.UniformNode) {
      const v = value.value;
      if (typeof v === 'number') numbers.push(v);
      else if (v instanceof THREE.Vector2 || v instanceof THREE.Vector3 || v instanceof THREE.Vector4 || v instanceof THREE.Matrix3 || v instanceof THREE.Color) {
        numbers.push(...v.toArray());
      }
    }
  };
  Object.values(scene).forEach(record);
  return numbers;
}

describe('new scene motion', () => {
  it('appends the four stable selectors and their AUTO energy', () => {
    expect(NATIVE_SCENES.slice(4, 8).map(({ slug, energy }) => [slug, energy])).toEqual([
      ['tunnel', 0.85], ['lasers', 1], ['swarm', 0.5], ['chrome', 0.4],
    ]);
  });

  for (const Scene of scenes) {
    it(Scene.name + ' reaches the same pose, uniforms and geometry at 60 and 240 Hz', () => {
      const slow = new Scene();
      const fast = new Scene();
      for (const t of [drop + 0.1, drop + 0.8]) {
        const start = t === drop + 0.1 ? drop - 1.3 : drop + 0.1;
        advance(slow, 60, t, start);
        advance(fast, 240, t, start);
        const a = state(slow, t);
        const b = state(fast, t);
        expect(a.length).toBeGreaterThan(20);
        expect(b.length).toBe(a.length);
        expect(a).toContain(0.73);
        const largest = Math.max(...a.map((n, i) => Math.abs(n - b[i])));
        expect(largest).toBeLessThan(0.002);
      }
    });
  }

  it('travels farther at the start of a beat and stretches on the drop', () => {
    const scene = new TunnelScene();
    const view = scene as unknown as { travel: { value: number }; warp: { value: number } };
    const start = beat * 36;
    const positions = [0, 0.5, 1].map((part, i) => {
      advance(scene, 240, start + part * beat, start + Math.max(0, i - 1) * beat * 0.5);
      return view.travel.value;
    });
    expect(positions[1] - positions[0]).toBeGreaterThan(positions[2] - positions[1]);
    advance(scene, 60, drop + 0.2, drop - 0.1);
    expect(view.warp.value).toBe(1);
  });

  it('integrates a live kick without depending on display cadence', () => {
    const distances = [60, 240].map((hz) => {
      const frame = createFrame();
      frame.playing = true;
      frame.intensity = 1;
      frame.dt = 1 / hz;
      const scene = new TunnelScene();
      for (let i = 0; i <= hz; i++) {
        if (i === hz / 2) frame.kickCount++;
        scene.update(frame, i / hz, colors, 1);
      }
      return (scene as unknown as { travel: { value: number } }).travel.value;
    });
    expect(distances[0]).toBeCloseTo(distances[1], 6);
  });

  it('opens all three scanners together', () => {
    const scene = new LasersScene();
    const beam = scene.group.children[1] as THREE.Mesh;
    const count = () => Array.from(beam.geometry.getAttribute('power').array).filter((n) => n > 0).length / 4;
    const frame = createFrame();
    frame.playing = true;
    scene.update(frame, 0, colors, 1);
    expect(count()).toBe(9);
    frame.dropCount++;
    for (let i = 1; i <= 7; i++) scene.update(frame, i / 60, colors, 1);
    expect(count()).toBe(42);
  });

  it('winds between five bodies, bursts and gathers into the following one', () => {
    const scene = new SwarmScene();
    const view = scene as unknown as { weights: { value: THREE.Vector4 }; galaxy: { value: number }; curl: { value: number }; burst: { value: number } };
    expect((scene.group.children[0] as THREE.Sprite).count).toBe(200_000);
    for (let i = 0; i < 5; i++) {
      const t = i * 16 * beat;
      advance(scene, 60, t, t);
      expect([...view.weights.value.toArray(), view.galaxy.value][i]).toBeCloseTo(1);
    }
    advance(scene, 60, 14 * beat, 14 * beat);
    expect(view.curl.value).toBeCloseTo(1);
    advance(scene, 60, drop + 0.4, drop - 0.1);
    expect(view.burst.value).toBe(1);
    advance(scene, 60, drop + 2, drop + 0.4);
    expect(view.burst.value).toBe(0);
    expect(view.weights.value.x).toBeCloseTo(1);
  });

  it('addresses separate spike heights and disperses the central chrome body', () => {
    const scene = new ChromeScene();
    const view = scene as unknown as { heights: number[]; radius: { value: number }; ring: { value: THREE.Vector2 } };
    const frame = createFrame();
    frame.bass = 1;
    frame.spectrum[37] = 1;
    scene.update(frame, 0, colors, 1);
    expect(view.heights[1]).toBeGreaterThan(view.heights[2]);
    const full = view.radius.value;
    advance(scene, 60, drop + 0.26, drop - 0.2);
    expect(view.ring.value.y).toBeGreaterThan(0);
    expect(view.radius.value).toBeLessThan(full * 0.65);
  });
});

// Three's own builders need an object and a camera, but no canvas context or driver.
interface ShaderBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  context: { material: THREE.Material };
  build(): void;
  vertexShader: string;
  fragmentShader: string;
}

describe('scene shader graphs', () => {
  it.each([false, true])('builds all stages offline with forceWebGL=%s', (forceWebGL) => {
    const canvas = { width: 1920, height: 1080 } as HTMLCanvasElement;
    const renderer = new THREE.WebGPURenderer({ canvas, forceWebGL });
    renderer.hasFeature = () => false;
    const backend = renderer.backend as unknown as {
      extensions?: { has(name: string): boolean };
      capabilities: { getUniformBufferLimit(): number };
      createNodeBuilder(mesh: THREE.Object3D, renderer: THREE.WebGPURenderer): ShaderBuilder;
    };
    backend.extensions ??= { has: () => false };
    // There is no device in this offline builder. Supply each API's minimum
    // uniform buffer size so small and large instance batches take their real paths.
    backend.capabilities = { getUniformBufferLimit: () => forceWebGL ? 16_384 : 65_536 };
    for (const scene of createScenes().slice(4)) {
      scene.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Sprite)) return;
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
