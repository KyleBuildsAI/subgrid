import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DROP_LIGHT, DROP_SHOULDER, MELT_BEND } from '../src/app/transition-shaders';
import { createFrame } from '../src/viz/frame';
import { PALETTES } from '../src/viz/palette';
import { Backdrop, Dust } from '../src/viz/shared';
import { Visualizer } from '../src/viz/visualizer';

/** Exercise the real scene and post graph on the CPU, stopping just before GPU submission. */
function fixture() {
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: () => void) { resize = onResize; }
    observe = vi.fn();
  });
  const backdrop = vi.spyOn(Backdrop.prototype, 'update');
  const dust = vi.spyOn(Dust.prototype, 'update');
  const nodeFrame = { frameId: 12 };
  const draws: number[] = [];
  vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {
    draws.push(nodeFrame.frameId);
  });
  let target: THREE.RenderTarget | null = null;
  const renderer = {
    backend: { isWebGPUBackend: true },
    _nodes: { nodeFrame },
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    getDrawingBufferSize: vi.fn((size: THREE.Vector2) => size.set(960, 540)),
    render: vi.fn(),
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.RenderTarget | null) => { target = next; },
    compileAsync: vi.fn(async (_object: THREE.Object3D) => undefined),
  };
  const host = { clientWidth: 960, clientHeight: 540 };
  const viz = Reflect.construct(Visualizer, [host, renderer, { maxPixelRatio: 1 }]) as Visualizer;
  const state = viz as unknown as {
    camera: THREE.PerspectiveCamera;
    fog: THREE.Fog;
    flash: { value: number };
    flashColor: { value: THREE.Color };
    pipeline: THREE.RenderPipeline;
  };
  return { viz, state, renderer, backdrop, dust, draws, nodeFrame, resize };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Visualizer on two decks', () => {
  it('advances the shared effects once and the post graph for every draw in a single RAF', () => {
    const { viz, state, backdrop, dust, draws, nodeFrame } = fixture();
    const frame = createFrame();
    const first = vi.spyOn(viz.getScene(0), 'update');
    const second = vi.spyOn(viz.getScene(1), 'update');
    const hidden = vi.spyOn(viz.getScene(2), 'update');
    viz.renderFrame(frame, 100, 0, false, 1);
    const firstFov = state.camera.fov;
    expect(state.fog.near).toBe(viz.getScene(0).fogNear);
    viz.renderFrame(frame, 100, 1, false, 1);
    expect(state.camera.fov).not.toBe(firstFov);
    expect(state.fog.near).toBe(viz.getScene(1).fogNear);
    expect(viz.getScene(0).group.visible).toBe(false);
    expect(viz.getScene(1).group.visible).toBe(true);
    expect(first.mock.calls[0][3]).toBe(1);
    expect(second.mock.calls[0][3]).toBe(1);
    expect(hidden).not.toHaveBeenCalled();
    expect(dust).toHaveBeenCalledTimes(1);
    expect(backdrop).toHaveBeenCalledTimes(1);
    expect(state.flash.value).toBe(0);
    viz.renderFrame(frame, 105, 1, false, 2);
    nodeFrame.frameId++;
    viz.renderFrame(frame, 110, 1, false, 3);
    expect(draws).toEqual([12, 13, 14, 15]);
  });

  it('does not replay missed kicks, grid beats or drops after a gap, even one frame later', () => {
    const { viz, state } = fixture();
    const source = createFrame();
    source.playing = source.hasGrid = true;
    const orbit = viz.getScene(1) as unknown as { spawnCount: number };
    const observed: number[] = [];
    vi.spyOn(viz.getScene(3), 'update').mockImplementation((frame) => { observed.push(frame.kickCount); });
    for (const frame of [1, 2, 30, 31, 32]) {
      if (frame === 2 || frame === 30 || frame === 32) {
        source.beat = source.kickCount = source.dropCount = frame;
      }
      viz.renderFrame(source, frame * 5, 1, false, frame);
      viz.renderFrame(source, frame * 5, 3, false, frame);
      if (frame === 30 || frame === 31) expect(state.flash.value).toBe(0);
    }
    expect(orbit.spawnCount).toBe(2);
    // Two hits after re-entry (30 to 32) still count. The 28 missed hits never do.
    expect(observed).toEqual([0, 2, 2, 2, 4]);
    expect(source.kickCount).toBe(32);
    expect(source.hasGrid).toBe(true);
    expect(state.flash.value).toBeGreaterThan(0);
  });

  it('leaves the flash entirely to the slam, without a delayed flash after it', () => {
    const { viz, state } = fixture();
    const source = createFrame();
    viz.renderFrame(source, 0, 0, false, 1);
    source.dropCount++;
    viz.renderFrame(source, 10, 0, true, 2);
    viz.renderFrame(source, 10, 1, true, 2);
    expect(state.flash.value).toBe(0);
    viz.renderFrame(source, 20, 1, false, 3);
    expect(state.flash.value).toBe(0);
  });

  it('works in display space and preserves the native 180 ms drop decay', () => {
    const { viz, state } = fixture();
    expect(state.pipeline.outputColorTransform).toBe(false);
    for (const palette of PALETTES) {
      viz.setPalette(palette);
      expect(state.flashColor.value.getHexString(THREE.LinearSRGBColorSpace)).toBe(palette.hot.slice(1));
    }
    const frame = createFrame();
    viz.renderFrame(frame, 0, 0, false, 1);
    frame.dropCount++;
    frame.dt = 0.01;
    for (let i = 1; i <= 18; i++) viz.renderFrame(frame, i * 10, 0, false, i + 1);
    expect(state.flash.value).toBeCloseTo(Math.exp(-1), 7);
    frame.dt = 1;
    viz.renderFrame(frame, 1180, 0, false, 20);
    expect(state.flash.value).toBe(0);
  });

  it('renders on the same top-level target as the cue before drawing the post effects', async () => {
    const { viz, renderer, draws } = fixture();
    const prior = new THREE.RenderTarget(8, 8);
    renderer.setRenderTarget(prior);
    let compiled: THREE.RenderTarget | null = null;
    renderer.compileAsync.mockImplementation(async () => { compiled = renderer.getRenderTarget(); });
    await viz.compileScene(45);
    expect(compiled).toMatchObject({ samples: 4, width: 960, height: 540 });
    const stages: Array<[THREE.RenderTarget | null, number]> = [];
    renderer.render.mockImplementation(() => { stages.push([renderer.getRenderTarget(), draws.length]); });
    viz.renderFrame(createFrame(), 100, 45, false, 1);
    viz.renderFrame(createFrame(), 100, 0, false, 1);
    expect(stages).toHaveLength(2);
    expect(stages[0][0]).toBe(compiled);
    expect(stages[1][0]).toBe(compiled);
    expect(stages.map(([, count]) => count)).toEqual([0, 1]);
    expect(renderer.getRenderTarget()).toBe(prior);
    expect(draws).toEqual([12, 13]);
    prior.dispose();
  });

  it('resizes the cue target to physical pixels without replacing it', async () => {
    const { viz, renderer, resize } = fixture();
    const targets: Array<THREE.RenderTarget | null> = [];
    renderer.compileAsync.mockImplementation(async () => { targets.push(renderer.getRenderTarget()); });
    await viz.compileScene(1);
    renderer.getDrawingBufferSize.mockImplementation((size) => size.set(1920, 1080));
    resize();
    await viz.compileScene(2);
    expect(targets[1]).toBe(targets[0]);
    expect(targets[1]).toMatchObject({ samples: 4, width: 1920, height: 1080 });
  });

  it('restores the output and drops cached cues if the scene target fails', async () => {
    const { viz, renderer, draws } = fixture();
    const prior = new THREE.RenderTarget(8, 8);
    renderer.setRenderTarget(prior);
    const targets: Array<THREE.RenderTarget | null> = [];
    renderer.compileAsync.mockImplementation(async () => { targets.push(renderer.getRenderTarget()); });
    await viz.compileScene(1);
    const dispose = vi.spyOn(targets[0]!, 'dispose');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderer.render.mockImplementationOnce(() => { throw new Error('Offscreen draw failed'); });
    viz.renderFrame(createFrame(), 100, 1, false, 1);
    expect(renderer.getRenderTarget()).toBe(prior);
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(draws).toHaveLength(0);
    expect(dispose).toHaveBeenCalledTimes(1);
    await viz.compileScene(1);
    expect(targets).toHaveLength(2);
    expect(targets[1]).toBe(prior);
    prior.dispose();
  });

  it('compiles the hidden group for the pass target, then immediately restores the live renderer', async () => {
    const { viz, renderer } = fixture();
    const orbit = viz.getScene(1).group;
    const hidden = orbit.children.find((object) => !object.visible);
    expect(hidden).toBeDefined();
    renderer.compileAsync.mockImplementation(async (group) => {
      expect(group).toBe(orbit);
      expect(group.visible).toBe(true);
      expect(hidden?.visible).toBe(true);
      expect(renderer.getRenderTarget()?.samples).toBe(4);
      return undefined;
    });
    const cue = viz.compileScene(1);
    expect(orbit.visible).toBe(false);
    expect(hidden?.visible).toBe(false);
    expect(renderer.getRenderTarget()).toBeNull();
    await cue;
    await viz.compileScene(1);
    expect(renderer.compileAsync).toHaveBeenCalledTimes(1);
  });
});

describe('transition optics', () => {
  it('rolls all 256 display values towards white without clipping or a flat stretch', () => {
    const { floor, gain, shadows, highlights, peak, falloff } = DROP_LIGHT;
    expect(floor).toBeLessThanOrEqual(0.12);
    expect(Math.exp(-2 * falloff)).toBeCloseTo(0.1, 8);
    let previous = -1;
    let maximum = 0;
    for (let i = 0; i <= 255; i++) {
      const value = i / 255;
      const mask = THREE.MathUtils.smoothstep(value, shadows, highlights);
      const raised = value * gain / (1 + DROP_SHOULDER * value ** 4) ** 0.25;
      const exposed = THREE.MathUtils.lerp(value, raised, mask);
      const centre = exposed + (1 - exposed) * THREE.MathUtils.lerp(floor, peak, mask);
      expect(centre).toBeGreaterThan(previous);
      if (value > 0) maximum = Math.max(maximum, exposed / value);
      previous = centre;
    }
    expect(previous).toBeCloseTo(1, 8);
    expect(maximum).toBeGreaterThan(1.7);
    expect(maximum).toBeLessThanOrEqual(1.8);
  });

  it('keeps every cross-section of the smoke front connected, even at maximum skew and noise', () => {
    // The minor component of a unit vector is at most sqrt(1/2). Across and noise
    // both range from -0.5 to 0.5. The derivative of 4x(1-x) ranges from -4 to 4.
    const maximumBend = (MELT_BEND.tilt * Math.SQRT1_2 + MELT_BEND.smoke) / 2;
    expect(1 - 4 * maximumBend).toBeGreaterThan(0);
  });
});
