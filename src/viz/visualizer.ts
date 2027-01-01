import * as THREE from 'three/webgpu';
import { exp, float, max, min, mix, renderOutput, select, smoothstep, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { film } from 'three/addons/tsl/display/FilmNode.js';
import { rgbShift } from 'three/addons/tsl/display/RGBShiftNode.js';
import { DROP_LIGHT, DROP_SHOULDER } from '../app/transition-shaders';
import { softwareFrames, waitForGpu } from './gpu-fence';
import { createFrame, type VizFrame } from './frame';
import type { Palette } from './palette';
import { type Uniform } from './ribbon';
import { createPose, type CameraPose, type SceneColors, type VizScene } from './scene-types';
import { nextSubmission } from './scene-model';
import { createScene, onDemand } from './scene-list';
import { NATIVE_SCENES } from './scene-info';
import { Backdrop, Dust } from './shared';

const BACKGROUND = '#030402';
/** Time in seconds for the native drop flash to fall to 1/e of its peak. */
const DROP_DECAY_SECONDS = 0.18;
/** Stop the extra shading once the flash cannot move a channel by half a display code. */
const FLASH_CUTOFF = 0.5 / 255;

interface GpuNavigator {
  gpu?: { requestAdapter(): Promise<unknown> };
}

interface BloomControls {
  strength: Uniform<number>;
  radius: Uniform<number>;
  threshold: Uniform<number>;
}

/** Native render resolution can be capped independently of the stage size. */
export interface VisualizerOptions {
  maxPixelRatio: number;
}

/** Count hits only while this scene is in the picture. The source frame is shared and stays intact. */
class SceneInput {
  readonly frame = createFrame();
  lastFrame = -1;
  private skippedKicks = 0;
  private skippedSnares = 0;
  private skippedDrops = 0;

  read(source: VizFrame, frameNumber: number): VizFrame {
    const resumed = this.lastFrame < 0 || frameNumber !== this.lastFrame + 1;
    this.lastFrame = frameNumber;
    if (resumed) {
      this.skippedKicks = source.kickCount - this.frame.kickCount;
      this.skippedSnares = source.snareCount - this.frame.snareCount;
      this.skippedDrops = source.dropCount - this.frame.dropCount;
    }
    const frame = Object.assign(this.frame, source);
    frame.kickCount -= this.skippedKicks;
    frame.snareCount -= this.skippedSnares;
    frame.dropCount -= this.skippedDrops;
    return frame;
  }
}

/** Linear light above this cannot be told apart after tone mapping. It also stops an infinite value. */
const BRIGHTEST = 1000;

/**
 * The native scenes on a three.js canvas. It draws when it is told to (renderFrame) and has
 * no loop of its own: the StageView decides which frames are presented.
 */
export class Visualizer {
  private readonly scenes = new Map<number, VizScene>();
  readonly backend: string;
  private readonly pacing: ReturnType<typeof softwareFrames>;
  /** The graphics device is gone and this visualizer with it. Make a new one. */
  onLost: (() => void) | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  private readonly fog: THREE.Fog;
  private readonly dust = new Dust();
  private readonly backdrop = new Backdrop();
  private readonly colors: SceneColors = {
    main: new THREE.Color(),
    hot: new THREE.Color(),
    deep: new THREE.Color(),
    background: new THREE.Color(BACKGROUND),
  };
  private readonly pose: CameraPose = createPose();
  private pipeline: THREE.RenderPipeline | null = null;
  /** Four-sample linear input to the shared post-processing graph. */
  private sceneTarget: THREE.RenderTarget | null = null;
  private bloomControls: BloomControls | null = null;
  private shiftAmount: Uniform<number> | null = null;
  private readonly grain = uniform(0.08);
  private readonly vignette = uniform(0.6);
  private readonly flash = uniform(0);
  private readonly flashColor = uniform(new THREE.Color());
  private visible = 0;
  private readonly inputs: SceneInput[];
  private readonly shared = new SceneInput();
  private disposed = false;
  private readonly compiled = new Map<number, Promise<void>>();
  private firstMs: number | null = null;
  private lastNodeFrame = 0;
  private dropFlash = 0;
  private resizeObserver: ResizeObserver | null = null;
  private lastDrop = 0;

  private constructor(
    private readonly host: HTMLElement,
    private readonly renderer: THREE.WebGPURenderer,
    private readonly options: VisualizerOptions,
  ) {
    this.backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    const gl = (renderer.backend as unknown as { gl?: WebGL2RenderingContext }).gl;
    this.pacing = gl ? softwareFrames(gl) : null;
    this.inputs = NATIVE_SCENES.map(() => new SceneInput());
    this.scene.background = this.colors.background;
    this.fog = new THREE.Fog(BACKGROUND, 14, 42);
    this.scene.fog = this.fog;
    this.scene.add(this.backdrop.group, this.dust.mesh);
    this.getScene(0);
    this.buildPost();
    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
  }

  static async create(host: HTMLElement, options: VisualizerOptions): Promise<Visualizer> {
    // Three requests the adapter in init() and falls back to WebGL2 on
    // failure. A second probe can cost hundreds of ms before the first frame.
    const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl' ||
      typeof (navigator as GpuNavigator).gpu?.requestAdapter !== 'function';
    const renderer = new THREE.WebGPURenderer({ alpha: false, antialias: false, forceWebGL });
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.domElement.classList.add('viz-canvas');
    host.prepend(renderer.domElement);
    try {
      await renderer.init();
    } catch (cause) {
      renderer.domElement.remove();
      throw new Error('SUBGRID could not start 3D graphics. Check that your display driver supports WebGPU or WebGL 2 and that hardware acceleration is available.', { cause });
    }
    const viz = new Visualizer(host, renderer, options);
    const report = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => {
      report.call(renderer, info);
      viz.onLost?.();
    };
    return viz;
  }

  private buildPost(): void {
    try {
      const pipeline = new THREE.RenderPipeline(this.renderer);
      // Software rasterization can spend most of a frame resolving MSAA.
      const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: this.pacing ? 0 : 4 });
      const color = texture(target.texture);
      // One pixel without a valid number would spread through the blurs of the glow and turn most of the
      // picture black. max returns 0 for such a pixel, so it has to come first.
      const bloomNode = bloom(min(max(color, 0), BRIGHTEST) as unknown as typeof color, 0.8, 0.45, 0.15);
      const shiftNode = rgbShift(color, 0.0008);
      const distance = uv().sub(vec2(0.5, 0.5)).length();
      const vig = float(1).sub(smoothstep(float(0.35), float(0.95), distance).mul(this.vignette));
      // @types/three omits the node operator mixins on these addon nodes; they exist at runtime.
      type Vec4Node = ReturnType<typeof vec4>;
      const shifted = shiftNode as unknown as Vec4Node;
      const graded = film(min(max(shifted, 0), BRIGHTEST).add(bloomNode), this.grain) as unknown as Vec4Node;

      // The mixer receives display values. Do the same transform here, once, before
      // applying the same shoulder and hot glow as lightOnDrop in the slam shader.
      pipeline.outputColorTransform = false;
      // Preserve the hue of bright lights. Clipping RGB independently turns intersecting
      // beams white, especially UV on a kick. Roll off just the brightest channel and
      // carry the others by the same ratio. Below the knee there is no change.
      const scene = graded.mul(vig).toVar();
      const peak = max(scene.r, max(scene.g, scene.b)).toVar();
      const knee = 0.68;
      const range = 1 - knee;
      const excess = max(peak.sub(knee), 0).toVar();
      const mapped = float(knee).add(excess.mul(range).div(excess.add(range)));
      const gain = mapped.div(max(peak, knee));
      // Leave a bright centre in intense light sources, with their edges still coloured.
      const core = smoothstep(1.1, 9, peak).mul(0.67);
      const highlights = mix(scene.rgb.mul(gain), vec3(mapped), core);
      const display = (renderOutput(vec4(highlights, scene.a)) as unknown as Vec4Node).toVar();
      const picture = display.rgb;
      const delta = uv().sub(0.5).mul(2);
      const radial = exp(delta.dot(delta).mul(-DROP_LIGHT.falloff));
      const light = smoothstep(DROP_LIGHT.shadows, DROP_LIGHT.highlights, max(picture.r, max(picture.g, picture.b)));
      const squared = picture.mul(picture);
      const shoulder = squared.mul(squared).mul(DROP_SHOULDER).add(1);
      const divisor = vec3(sqrt(sqrt(shoulder.r)), sqrt(sqrt(shoulder.g)), sqrt(sqrt(shoulder.b)));
      const raised = picture.mul(DROP_LIGHT.gain).div(divisor);
      const exposed = mix(picture, raised, light);
      const glow = this.flashColor.mul(radial).mul(mix(DROP_LIGHT.floor, DROP_LIGHT.peak, light));
      const lit = exposed.add(vec3(1).sub(exposed).mul(glow));
      pipeline.outputNode = vec4(select(this.flash.greaterThan(0), mix(picture, lit, this.flash), picture), display.a);
      this.pipeline = pipeline;
      this.sceneTarget = target;
      this.bloomControls = bloomNode as unknown as BloomControls;
      this.shiftAmount = (shiftNode as unknown as { amount: Uniform<number> }).amount;
    } catch (error) {
      console.warn('[subgrid] post-processing unavailable, rendering directly', error);
      this.pipeline = null;
    }
  }

  get software(): boolean { return this.pacing !== null; }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  get sceneNames(): string[] {
    return NATIVE_SCENES.map((info) => info.name);
  }

  /** Build a scene only when it is actually drawn or requested as the next cue. */
  getScene(index: number): VizScene {
    const existing = this.scenes.get(index);
    if (existing) return existing;
    const scene = createScene(index);
    scene.group.visible = index === this.visible;
    this.scene.add(scene.group);
    this.scenes.set(index, scene);
    return scene;
  }

  /** Precompile the actual multisampled scene pipelines, including rings hidden until a beat. */
  compileScene(index: number): Promise<void> {
    const cached = this.compiled.get(index);
    if (cached) return cached;
    if (!NATIVE_SCENES[index]) return Promise.reject(new Error('This scene is unavailable.'));
    const ready = this.compileReady(index).catch((cause: unknown) => {
      if (this.compiled.get(index) === ready) this.compiled.delete(index);
      throw new Error(`Could not prepare ${NATIVE_SCENES[index].name}.`, { cause });
    });
    this.compiled.set(index, ready);
    return ready;
  }

  private async compileReady(index: number): Promise<void> {
    const prepare = onDemand(index);
    if (prepare) {
      await prepare();
      await nextSubmission();
    }
    if (this.disposed) return;
    const scene = this.getScene(index);
    const entries = scene.group.children.length ? scene.group.children : [scene.group];
    if (!prepare) return this.compileEntries(scene, entries);
    // TSL graph generation happens synchronously before compileAsync yields.
    // Split that CPU work, but still allow driver compiles to overlap.
    let slot = Promise.resolve();
    await Promise.all(entries.map(child => {
      slot = slot.then(nextSubmission);
      return slot.then(() => {
        if (!this.disposed) return this.compileEntries(scene, [child]);
      });
    }));
  }

  private compileEntries(scene: VizScene, entries: THREE.Object3D[]): Promise<void> {
    const target = this.renderer.getRenderTarget();
    const hidden: THREE.Object3D[] = [];
    const culled: THREE.Object3D[] = [];
    scene.group.traverse((object) => {
      if (!object.visible) hidden.push(object);
      if (object.frustumCulled) culled.push(object);
      object.visible = true;
      object.frustumCulled = false;
    });
    try {
      // r184 collects the render list before its first await on an initialized renderer.
      // Restore the target immediately so animation can continue during compilation.
      if (this.sceneTarget) this.renderer.setRenderTarget(this.sceneTarget);
      // r184 waits for each pipeline before starting the next. On WebGL that
      // can cost one browser frame per link, even for a single instanced scene.
      // Collect independent child lists before yielding, keeping the real scene
      // for fog, lights and render-object cache keys on both backends.
      return Promise.all(entries.map(child => this.renderer.compileAsync(child, this.camera, this.scene)))
        .then(() => undefined);
    } finally {
      this.renderer.setRenderTarget(target);
      for (const object of hidden) object.visible = false;
      for (const object of culled) object.frustumCulled = true;
    }
  }

  setPalette(palette: Palette): void {
    this.colors.main.set(palette.main);
    this.colors.hot.set(palette.hot);
    (this.flashColor as unknown as Uniform<THREE.Color>).value.copyLinearToSRGB(this.colors.hot);
    this.colors.deep.set(palette.deep);
  }

  /**
   * Hands the renderer's animation loop to the caller: `loop` runs once per animation frame with
   * the frame's timestamp in milliseconds, after three.js has advanced its own per-frame state.
   * The renderer runs that loop from the moment it is initialised, so this is the one
   * requestAnimationFrame callback of the window. Null takes the loop back.
   */
  setFrameLoop(loop: ((timeMs: number) => void) | null): void {
    const pacing = this.pacing;
    pacing?.clear();
    void this.renderer.setAnimationLoop(loop && pacing ? (ms) => pacing.draw(() => loop(ms)) : loop);
  }

  dispose(): void {
    this.disposed = true;
    this.setFrameLoop(null);
    this.resizeObserver?.disconnect();
    this.pipeline?.dispose();
    this.sceneTarget?.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.options.maxPixelRatio));
    this.renderer.setSize(width, height);
    if (this.sceneTarget) {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      this.sceneTarget.setSize(size.x, size.y);
    }
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Wait for the commands already submitted by this renderer. Only used by the cost lab. */
  gpuDone(): Promise<void> {
    // r184 removed renderer.waitForGPU(). The two backends expose the device and GL context directly.
    const backend = this.renderer.backend as unknown as {
      device?: { queue: { onSubmittedWorkDone(): Promise<void> } };
      gl: WebGL2RenderingContext;
    };
    return backend.device ? backend.device.queue.onSubmittedWorkDone() : waitForGpu(backend.gl);
  }

  /** A blend draws twice per frame. The lab can advance without submitting a draw,
   * or turn off film grain for comparisons at different frame rates. */
  renderFrame(source: VizFrame, nowMs: number, index: number, slam: boolean, frameNumber: number,
    output: 'live' | 'clean' | 'skip' = 'live'): void {
    this.firstMs ??= nowMs;
    const time = (nowMs - this.firstMs) / 1000;
    if (this.shared.lastFrame !== frameNumber) {
      if (this.shared.lastFrame !== frameNumber - 1) this.dropFlash = 0;
      const shared = this.shared.read(source, frameNumber);
      this.backdrop.update(shared, time, this.colors);
      this.dust.update(shared, this.colors);
      if (shared.dropCount !== this.lastDrop) this.dropFlash = 1;
      this.lastDrop = shared.dropCount;
      if (this.dropFlash > 0) this.dropFlash *= Math.exp(-shared.dt / DROP_DECAY_SECONDS);
      if (slam || this.dropFlash < FLASH_CUTOFF) this.dropFlash = 0;
    }

    const active = this.getScene(index);
    if (this.visible !== index) {
      this.getScene(this.visible).group.visible = false;
      active.group.visible = true;
      this.visible = index;
    }
    const input = this.inputs[index];
    if (input.lastFrame !== frameNumber) active.update(input.read(source, frameNumber), time, this.colors, 1);
    const f = input.frame;
    active.cameraPose(f, time, this.pose);
    this.fog.near = active.fogNear;
    this.fog.far = active.fogFar;
    const shake = 0.05 * f.kick * f.intensity + 0.12 * f.drop;
    this.camera.position.copy(this.pose.position);
    this.camera.position.x += Math.sin(time * 53.1) * Math.cos(time * 31.7) * shake;
    this.camera.position.y += Math.sin(time * 47.3 + 1.3) * shake;
    this.camera.lookAt(this.pose.target);
    this.camera.rotateZ(this.pose.roll);
    if (this.camera.fov !== this.pose.fov) {
      this.camera.fov = this.pose.fov;
      this.camera.updateProjectionMatrix();
    }

    if (this.bloomControls) {
      // Tight radius keeps the background black; strength carries the punch.
      this.bloomControls.strength.value = 0.5 + 0.5 * f.kick * (0.5 + f.intensity) + 0.25 * f.sub + 0.5 * f.drop;
      this.bloomControls.radius.value = 0.22 + 0.1 * f.intensity;
      this.bloomControls.threshold.value = 0.3;
    }
    if (this.shiftAmount) this.shiftAmount.value = (active.rgbShiftFactor ?? 1) * (0.0005 + 0.0035 * f.kick * f.intensity + 0.008 * f.drop);
    if (output === 'skip') return;
    (this.grain as unknown as Uniform<number>).value = output === 'clean' ? 0 : 0.06 + 0.06 * f.intensity;
    (this.flash as unknown as Uniform<number>).value = this.dropFlash;

    if (this.pipeline && this.sceneTarget) {
      try {
        // Render the scene at the same depth as compileAsync. A nested pass() has its own
        // object cache in r184 and recompiles instanced pipelines during the first live blend.
        const previous = this.renderer.getRenderTarget();
        try {
          this.renderer.setRenderTarget(this.sceneTarget);
          this.renderer.render(this.scene, this.camera);
        } finally {
          this.renderer.setRenderTarget(previous);
        }
        // Bloom updates once per frame. Let a second draw in this RAF update it as well.
        const nodes = (this.renderer as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes;
        if (nodes.nodeFrame.frameId === this.lastNodeFrame) nodes.nodeFrame.frameId++;
        this.lastNodeFrame = nodes.nodeFrame.frameId;
        this.pipeline.render();
        return;
      } catch (error) {
        console.warn('[subgrid] post-processing failed, rendering directly', error);
        this.pipeline.dispose();
        this.pipeline = null;
        this.sceneTarget.dispose();
        this.sceneTarget = null;
        this.compiled.clear();
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}
