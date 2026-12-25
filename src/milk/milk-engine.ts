/**
 * SUBGRID's MilkDrop engine: a typed facade over the vendored butterchurn renderer
 * (vendor/butterchurn, see its CHANGES.md). The facade owns the WebGL2 context, the simulation
 * clock, the relation between simulation and presentation (the three motion modes) and the
 * statistics.
 * Contract: docs/design/milkdrop-engine-and-controls.md, section 4.
 */
import {
  createVisualizer,
  lineWidthFor,
  resolveSamplerName,
  scaleDecay,
  scaleMeshMotion,
  scaleOpacity,
  supportsPrecision,
  type FeedbackReadout,
  type ResolvedSamplerName,
  type UpstreamDefect,
  type Visualizer,
  type VisualizerAudio,
} from '../../vendor/butterchurn/src/index.js';
import {
  MILK_MESH_SIZES,
  MILK_PCM_SAMPLES,
  MILK_TICK_RATE,
  type MilkMotion,
  type MilkPcm,
  type MilkPrecision,
  type MilkPresetBody,
  type MilkPresetFlags,
  type MilkQuality,
  type MilkStats,
} from './milk-types';

export { lineWidthFor, resolveSamplerName, scaleDecay, scaleMeshMotion, scaleOpacity };
export type { FeedbackReadout, ResolvedSamplerName, UpstreamDefect };

/** Length of one simulation tick in seconds. */
export const MILK_TICK_SECONDS = 1 / MILK_TICK_RATE;

/** A frame that arrives late catches up by at most this many ticks; the rest of the backlog is dropped. */
export const MILK_MAX_TICKS_PER_FRAME = 2;

/**
 * Slack when deciding whether a tick is due. Frame timestamps of a 240 Hz display add up to a
 * tick in exactly four frames only up to rounding; without slack every other tick would slip
 * to a fifth frame.
 */
const TICK_TOLERANCE_SECONDS = MILK_TICK_SECONDS * 0.02;

/** A frame this close to a tick boundary, as a share of a tick, counts as being on it. */
const ALIGNED_PHASE = TICK_TOLERANCE_SECONDS / MILK_TICK_SECONDS;

/** Longest step of native motion; a longer gap between frames is a stall and is not simulated. */
export const MILK_MAX_NATIVE_STEP_SECONDS = MILK_MAX_TICKS_PER_FRAME * MILK_TICK_SECONDS;

const DEFAULT_SAMPLE_RATE = 44100;
const STATS_WINDOW_SECONDS = 1;
const STATS_CAPACITY = 1024;

/** A second context loss this soon after a preset was put back is the fault of the preset. */
const REPEATED_LOSS_MS = 30000;
/** Pixels in a glance. Enough to catch thin lines without reading the whole canvas. */
const GLANCE_WIDTH = 64;
const GLANCE_HEIGHT = 36;
const GLANCE_BYTES = GLANCE_WIDTH * GLANCE_HEIGHT * 4;

/** Where a preset starts. Omit to keep the engine's current feedback, pass null to clear it. */
export interface MilkLoadOptions {
  startFrom?: TexImageSource | null;
}

/**
 * Wait for submitted WebGL work without a blocking read. A message gives the driver a turn
 * without adding the timer floor to the lab's frame measurements.
 */
export async function waitForGpu(gl: WebGL2RenderingContext): Promise<void> {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new Error('Could not follow the graphics work.');
  gl.flush();
  const channel = new MessageChannel();
  try {
    await new Promise<void>((resolve, reject) => {
      channel.port1.onmessage = () => {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) channel.port2.postMessage(null);
        else if (status === gl.WAIT_FAILED) reject(new Error('The graphics work was interrupted.'));
        else resolve();
      };
      channel.port2.postMessage(null);
    });
  } finally {
    channel.port1.close();
    channel.port2.close();
    gl.deleteSync(fence);
  }
}

/** Options of an engine that are not part of the owner's quality settings. */
export interface MilkEngineOptions {
  /**
   * Low-latency presentation (the `desynchronized` context attribute). Meant for an output window
   * on a display slower than the primary one, where a synchronised context throttles the whole app.
   */
  desynchronized?: boolean;
  /** Sample rate of the PCM handed to frame(), in Hz. Places the bass/mid/treble bands. Default 44100. */
  sampleRate?: number;
  /** Test hook: integer seed that makes every random number of this engine reproducible. */
  seed?: number;
  /**
   * Test hook: keep upstream butterchurn behaviours this engine corrected or improved (all of
   * them with `true`), so that classic motion at 8-bit precision can be compared image for
   * image with the published 3.0.0-beta.5 bundle.
   */
  upstreamDefects?: boolean | readonly UpstreamDefect[];
  /**
   * Measurement hook: run every simulation tick inside frame(). By default smooth motion runs
   * the tick that starts on a tick boundary right after the frame has been handed to the
   * compositor (see MilkEngine.frame).
   */
  synchronousTicks?: boolean;
}

/** Fixed-step simulation clock driven by the caller's frame timestamps. */
export interface TickClock {
  /** Timestamp of the previous frame in seconds, null before the first one. */
  last: number | null;
  /** Time not yet simulated, in seconds. */
  accumulator: number;
  /** Position of the present moment within the current tick, 0..1. */
  phase: number;
}

/** The first frame starts a fresh tick, even after a long pause. */
export function createTickClock(): TickClock {
  return { last: null, accumulator: 0, phase: 0 };
}

/**
 * Advances the clock to `nowSeconds` and returns how many simulation ticks to run for this frame.
 * The first frame runs one tick so that there is something to present. A frame gap that would
 * need more than MILK_MAX_TICKS_PER_FRAME ticks is a stall: the maximum runs and the backlog is
 * dropped. A timestamp that runs backwards restarts the clock without a tick; one that is not a
 * finite number is ignored.
 */
export function advanceTickClock(clock: TickClock, nowSeconds: number): number {
  if (!Number.isFinite(nowSeconds)) {
    clock.accumulator = 0;
    clock.phase = 0;
    return 0;
  }
  if (clock.last === null) {
    clock.last = nowSeconds;
    clock.accumulator = 0;
    clock.phase = 0;
    return 1;
  }

  const elapsed = nowSeconds - clock.last;
  clock.last = nowSeconds;
  if (elapsed < 0) {
    clock.accumulator = 0;
    clock.phase = 0;
    return 0;
  }

  clock.accumulator += elapsed;
  const due = Math.floor((clock.accumulator + TICK_TOLERANCE_SECONDS) / MILK_TICK_SECONDS);
  if (due > MILK_MAX_TICKS_PER_FRAME) {
    clock.accumulator = 0;
    clock.phase = 0;
    return MILK_MAX_TICKS_PER_FRAME;
  }

  clock.accumulator -= due * MILK_TICK_SECONDS;
  clock.phase = Math.min(1, Math.max(0, clock.accumulator / MILK_TICK_SECONDS));
  return due;
}

/** What one animation frame does in smooth motion. */
export interface SmoothFramePlan {
  /** Ticks to simulate before presenting. */
  ticksBefore: number;
  /** Moment to present, from the tick before the last (0) to the last tick (1), after `ticksBefore` ran. */
  phase: number;
  /** Ticks to simulate after presenting. */
  ticksAfter: number;
}

/**
 * Smooth motion presents the simulation one tick behind the clock, so that the tick after the
 * presented moment always exists and the picture can be interpolated towards it. Tick n is the
 * end of the interval that starts at tick n-1; its composite state is held for that interval.
 *
 * A frame between two tick boundaries simulates what is due and presents at the clock's phase.
 * A frame on a boundary must show the tick that ends there as it is (phase 1), so it presents
 * before it simulates the tick that starts the next interval. On a 240 Hz display the phases of
 * one tick are therefore 0.25, 0.5, 0.75 and 1, and the last one is the classic image.
 *
 * @param dueTicks Result of advanceTickClock() for this frame.
 * @param clockPhase clock.phase after that call.
 */
export function planSmoothFrame(dueTicks: number, clockPhase: number, plan: SmoothFramePlan = { ticksBefore: 0, phase: 0, ticksAfter: 0 }): SmoothFramePlan {
  const aligned = dueTicks > 0 && clockPhase <= ALIGNED_PHASE;
  plan.ticksAfter = aligned ? 1 : 0;
  plan.ticksBefore = dueTicks - plan.ticksAfter;
  plan.phase = aligned ? 1 : clockPhase;
  return plan;
}

/** One simulation step of native motion. */
export interface NativeStep {
  /** How far the engine clock advances. */
  seconds: number;
  /** The rate presets are told they run at. */
  fps: number;
  /** Reference ticks this step covers: MILK_TICK_RATE x seconds. */
  scale: number;
}

/**
 * Native motion simulates once per presented frame, over the time since the previous frame.
 * The first frame simulates one reference tick. A gap longer than
 * MILK_MAX_NATIVE_STEP_SECONDS is cut to that length. Returns null when no time has passed or
 * the timestamp is not usable; nothing is simulated then.
 *
 * @param lastSeconds Timestamp of the previous frame, null before the first one.
 */
export function nativeStep(lastSeconds: number | null, nowSeconds: number, step: NativeStep = { seconds: 0, fps: 0, scale: 0 }): NativeStep | null {
  if (!Number.isFinite(nowSeconds)) return null;
  const elapsed = lastSeconds === null ? MILK_TICK_SECONDS : Math.min(nowSeconds - lastSeconds, MILK_MAX_NATIVE_STEP_SECONDS);
  if (!(elapsed > 0)) return null;
  const scale = elapsed * MILK_TICK_RATE;
  // A frame that is one tick long, up to timestamp rounding, runs exactly as a classic tick.
  step.seconds = elapsed;
  step.fps = 1 / elapsed;
  step.scale = Math.abs(scale - 1) <= ALIGNED_PHASE ? 1 : scale;
  return step;
}

/** Backing image dimensions, in pixels. */
export interface PixelSize {
  width: number;
  height: number;
}

/**
 * Size of the feedback image for a canvas backing store of `widthPx` x `heightPx` device pixels.
 * It follows the canvas and keeps its aspect ratio. `maxHeight` caps the shorter side (the
 * height of a landscape output), so a portrait output keeps the same pixel budget; 0 means no cap.
 * Neither side exceeds `maxTextureSize`.
 */
export function feedbackSize(widthPx: number, heightPx: number, maxHeight: number, maxTextureSize = 16384): PixelSize {
  const width = Math.max(1, Math.floor(widthPx));
  const height = Math.max(1, Math.floor(heightPx));
  const shorter = Math.min(width, height);
  const longer = Math.max(width, height);

  let scale = 1;
  if (maxHeight > 0 && shorter > maxHeight) scale = maxHeight / shorter;
  if (longer * scale > maxTextureSize) scale = maxTextureSize / longer;
  if (scale === 1) return { width, height };
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Copies the newest `target.length` samples of `source` into `target`; a shorter source is
 * padded with silence at the old end. The samples stay floating point all the way to the
 * engine's scopes and spectra.
 */
export function fitPcm(source: Float32Array, target: Float32Array): void {
  const offset = source.length - target.length;
  if (offset >= 0) {
    target.set(source.subarray(offset));
    return;
  }
  target.fill(0, 0, -offset);
  target.set(source, -offset);
}

/**
 * Float samples (-1..1) as the unsigned bytes centred on 128 that an AnalyserNode produces, the
 * form upstream butterchurn consumes. The engine itself never quantises; this exists to feed
 * the same signal to an upstream build in comparisons. Takes the newest `target.length`
 * samples; a shorter source is padded with silence at the old end.
 */
export function pcmToBytes(source: Float32Array, target: Uint8Array): void {
  const offset = source.length - target.length;
  for (let i = 0; i < target.length; i++) {
    const j = i + offset;
    const sample = j >= 0 ? source[j] : 0;
    // A NaN sample would become byte 0, a full-scale spike; treat it as silence.
    const byte = Number.isNaN(sample) ? 128 : Math.floor(128 * (1 + sample));
    target[i] = byte < 0 ? 0 : byte > 255 ? 255 : byte;
  }
}

/** Counts events and averages their cost over the trailing second of the caller's clock. */
export class RateWindow {
  private readonly times = new Float64Array(STATS_CAPACITY);
  private readonly costs = new Float64Array(STATS_CAPACITY);
  private head = 0;
  private size = 0;
  private costSum = 0;

  add(timeSeconds: number, costMs: number): void {
    if (this.size === STATS_CAPACITY) this.dropOldest();
    const index = (this.head + this.size) % STATS_CAPACITY;
    this.times[index] = timeSeconds;
    this.costs[index] = costMs;
    this.size += 1;
    this.costSum += costMs;
  }

  /** Forgets events older than the window that ends at `nowSeconds`. */
  trim(nowSeconds: number): void {
    const oldest = nowSeconds - STATS_WINDOW_SECONDS;
    while (this.size > 0 && !(this.times[this.head] > oldest && this.times[this.head] <= nowSeconds)) this.dropOldest();
  }

  get count(): number {
    return this.size;
  }

  get meanCost(): number {
    return this.size > 0 ? this.costSum / this.size : 0;
  }

  private dropOldest(): void {
    this.costSum -= this.costs[this.head];
    this.head = (this.head + 1) % STATS_CAPACITY;
    this.size -= 1;
    if (this.size === 0) this.costSum = 0;
  }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** Flags of the built-in blank preset, which runs until the host loads one and after a failure. */
const BLANK_PRESET_FLAGS: MilkPresetFlags = Object.freeze({ hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false });

/** An image the host registered for preset shaders to sample. */
interface EngineTexture {
  name: string;
  image: ImageBitmap;
}

/** A closed ImageBitmap has no pixels left to upload. */
function isOpenBitmap(texture: EngineTexture): boolean {
  return texture.image.width > 0 && texture.image.height > 0;
}

/** A renderer together with the sizes and precision it was made for. */
interface StartedVisualizer {
  visualizer: Visualizer;
  feedback: PixelSize;
  precision: MilkPrecision;
}

/** One independently clocked MilkDrop deck and its WebGL2 canvas. */
export class MilkEngine {
  /**
   * Called once when the running preset fails inside a tick (its equations trapped). The engine
   * has already fallen back to its built-in blank preset and keeps running. Without a listener
   * the failure is written to the console as an error.
   */
  onPresetError: ((error: Error) => void) | null = null;

  /**
   * Called when the WebGL context is lost (driver reset, GPU process restart). frame() does
   * nothing from then on, and the engine rebuilds itself when the browser restores the context.
   */
  onContextLost: (() => void) | null = null;

  /**
   * Called with null when the engine runs again after a context loss: targets, programs and
   * textures are rebuilt and the preset that ran is loaded again from its start. Textures whose
   * bitmap the host closed meanwhile sample the substitute until setTextures() is called again.
   * Called with an Error when the engine could not be rebuilt; it stays stopped then. Without a
   * listener that error is written to the console.
   */
  onContextRestored: ((error: Error | null) => void) | null = null;

  private readonly clock = createTickClock();
  private readonly smoothPlan: SmoothFramePlan = { ticksBefore: 0, phase: 0, ticksAfter: 0 };
  private readonly nativePlan: NativeStep = { seconds: 0, fps: 0, scale: 0 };
  /** Timestamp of the previous frame of native motion. */
  private nativeLast: number | null = null;
  private readonly audio: VisualizerAudio = {
    mono: new Float32Array(MILK_PCM_SAMPLES),
    left: new Float32Array(MILK_PCM_SAMPLES),
    right: new Float32Array(MILK_PCM_SAMPLES),
  };
  private readonly tickWindow = new RateWindow();
  private readonly frameWindow = new RateWindow();
  private visualizer: Visualizer;
  private feedback: PixelSize;
  private activePrecision: MilkPrecision;
  /** Flags of the preset that is running; they change in the tick in which a loaded preset takes over. */
  private presetFlags: MilkPresetFlags = BLANK_PRESET_FLAGS;
  /** Number of the newest loadPreset() call, and of the newest one whose preset was handed to the renderer. */
  private loadTicket = 0;
  private appliedTicket = 0;
  /** The running preset failed. Until it has been replaced, a new preset must cut in: a blend would keep running the failed one. */
  private cutNextPreset = false;
  private lastNow = 0;
  /** The canvas was resized or a setting changed, so the picture on it is stale until the next composite. */
  private presentPending = true;
  /** Ticks are suspended between a preset failure and the blank preset taking over. */
  private recovering = false;
  private disposed = false;
  /** Ticks that frame() presented ahead of and left for the task after it, with the timestamp of that frame. */
  private deferredTicks = 0;
  private deferredNow = 0;
  /** Wakes the engine in a task of its own, after the browser has committed the frame. Null when ticks run inside frame(). */
  private readonly afterFrame: MessageChannel | null;
  /** The set of textures the host registered last, to upload again after a context loss. */
  private textures: EngineTexture[] = [];
  /** The preset handed to the renderer last, to load again after a context loss. Null while the blank preset runs. */
  private restorePreset: MilkPresetBody | null = null;
  /** The preset that was put back after the last context loss, and when. */
  private reloaded: { preset: MilkPresetBody; atMs: number } | null = null;
  /** False from a context loss until the engine has been rebuilt on the restored context. */
  private contextUsable = true;
  /** Counts rebuilds, so that one overtaken by another loss and restore gives up. */
  private rebuildCount = 0;
  /** Settles when the engine can be used again after a context loss; null while it can be used. Loads wait for it. */
  private contextReturn: Promise<void> | null = null;
  private settleContextReturn: { resolve: () => void; reject: (error: Error) => void } | null = null;
  /** The renderer belongs to a context that was lost: its GL objects are gone and must not be passed to the restored context. */
  private rendererOrphaned = false;

  private readonly handleContextLost = (event: Event): void => {
    // Without this the browser never restores the context.
    event.preventDefault();
    this.noteContextLost();
  };

  private readonly handleContextRestored = (): void => {
    void this.rebuild();
  };

  /**
   * Creates the WebGL2 context on `canvas` and an engine that renders straight into it. The
   * canvas must not have a context yet and cannot host another engine after dispose().
   */
  static async create(canvas: HTMLCanvasElement, quality: MilkQuality, options: MilkEngineOptions = {}): Promise<MilkEngine> {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
      desynchronized: options.desynchronized === true,
    });
    if (!gl) throw new Error('The MilkDrop engine needs WebGL2, which this canvas could not provide.');

    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const started = await MilkEngine.startVisualizer(gl, canvas, quality, options, maxTextureSize);
    return new MilkEngine(canvas, gl, started, { ...quality }, { ...options }, maxTextureSize);
  }

  /** Half-float targets need an extension; without it the engine runs at 8 bits per channel. */
  private static usablePrecision(gl: WebGL2RenderingContext, wanted: MilkPrecision): MilkPrecision {
    return supportsPrecision(gl, wanted) ? wanted : 'rgba8';
  }

  /** A renderer for the canvas as it is now and the given settings, on a context that holds none of its objects yet. */
  private static async startVisualizer(
    gl: WebGL2RenderingContext,
    canvas: HTMLCanvasElement,
    quality: MilkQuality,
    options: MilkEngineOptions,
    maxTextureSize: number,
  ): Promise<StartedVisualizer> {
    const width = Math.max(1, canvas.width);
    const height = Math.max(1, canvas.height);
    const feedback = feedbackSize(width, height, quality.maxHeight, maxTextureSize);
    const [meshWidth, meshHeight] = MILK_MESH_SIZES[quality.mesh];
    const precision = MilkEngine.usablePrecision(gl, quality.precision);
    const visualizer = await createVisualizer(gl, {
      width,
      height,
      texsizeX: feedback.width,
      texsizeY: feedback.height,
      meshWidth,
      meshHeight,
      sampleRate: options.sampleRate ?? DEFAULT_SAMPLE_RATE,
      fps: MILK_TICK_RATE,
      outputFXAA: quality.fxaa,
      precision,
      seed: options.seed,
      upstreamDefects: options.upstreamDefects ?? false,
    });
    visualizer.setInterpolation(quality.motion === 'smooth');
    return { visualizer, feedback, precision };
  }

  private constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
    started: StartedVisualizer,
    private quality: MilkQuality,
    private readonly options: MilkEngineOptions,
    private readonly maxTextureSize: number,
  ) {
    this.visualizer = started.visualizer;
    this.feedback = started.feedback;
    this.activePrecision = started.precision;
    this.afterFrame = options.synchronousTicks === true ? null : new MessageChannel();
    if (this.afterFrame) this.afterFrame.port1.onmessage = () => this.runDeferredTicks();
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  /** Sets the backing-store size of the canvas in device pixels and fits the feedback image to it. */
  resize(widthPx: number, heightPx: number): void {
    if (this.disposed) return;
    const usable = this.usable();
    if (usable) this.runDeferredTicks();
    const width = Math.max(1, Math.round(widthPx));
    const height = Math.max(1, Math.round(heightPx));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    if (usable) this.visualizer.setOutputSize(width, height);
    this.applyFeedbackSize(usable);
    this.presentPending = true;
  }

  /** Applies every quality setting at once. The picture is carried over; a change of motion restarts the clock. */
  setQuality(quality: MilkQuality): void {
    if (this.disposed) return;
    const usable = this.usable();
    if (usable) this.runDeferredTicks();
    const motionChanged = quality.motion !== this.quality.motion;
    this.quality = { ...quality };

    // While the context is lost only the settings are kept; the rebuild applies them.
    if (usable) {
      const [meshWidth, meshHeight] = MILK_MESH_SIZES[quality.mesh];
      this.visualizer.setMeshSize(meshWidth, meshHeight);
      this.visualizer.setOutputFXAA(quality.fxaa);
    }
    this.applyFeedbackSize(usable);
    if (usable) {
      this.activePrecision = MilkEngine.usablePrecision(this.gl, quality.precision);
      this.visualizer.setPrecision(this.activePrecision);
    }

    if (motionChanged) {
      if (usable) this.visualizer.setInterpolation(quality.motion === 'smooth');
      this.restartClock();
    }
    this.presentPending = true;
  }

  /**
   * Compiles the preset and lets it take over at a tick soon after, blending from the running
   * one over `blendSeconds` (0 cuts). The equations and both shaders compile without holding the
   * animation loop; the promise resolves when the preset is scheduled. Rejects with an Error
   * when its equations or a shader do not compile or its init code fails; the running preset
   * keeps running. When a later call overtakes this one, this one resolves without effect.
   * A call made while the WebGL context is lost waits for the context to come back.
   */
  async loadPreset(data: MilkPresetBody, blendSeconds: number, options?: MilkLoadOptions): Promise<void> {
    if (this.disposed) throw new Error('The MilkDrop engine has been disposed.');
    const ticket = ++this.loadTicket;
    // A canvas may lose its drawing buffer before the shaders have finished compiling.
    const source = options?.startFrom;
    const picture = source == null ? source : await createImageBitmap(source, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    try {
      // Texture uploads can occupy a whole frame. Start the equations in a fresh task,
      // after taking the ticket so a newer request can skip this work entirely.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await this.schedulePreset(data, blendSeconds, ticket, picture);
    } finally {
      picture?.close();
    }
  }

  private async schedulePreset(data: MilkPresetBody, blendSeconds: number, ticket: number, picture: ImageBitmap | null | undefined): Promise<void> {
    const overtaken = (): boolean => this.disposed || ticket !== this.loadTicket;

    for (;;) {
      if (this.contextReturn) await this.contextReturn;
      if (overtaken()) return;

      const visualizer = this.visualizer;
      const compiled = await visualizer.compilePreset(data.preset);
      if (overtaken()) return;
      // Init writes the equation globals. Do it separately from compiling the module.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (overtaken()) return;
      // The context went away while the equations compiled: start over on the rebuilt renderer.
      if (visualizer !== this.visualizer || !this.usable()) continue;

      const flags = { ...data.flags };
      let scheduled: boolean;
      try {
        scheduled = await visualizer.usePresetAsync(compiled, this.cutNextPreset ? 0 : Math.max(0, blendSeconds), {
          flowInterpolation: !flags.warpIgnoresMeshUv,
          onCommit: () => {
            this.presetFlags = flags;
          },
        });
      } catch (error) {
        if (overtaken()) return;
        // Nothing compiles on a lost context; that says nothing about the preset.
        if (visualizer !== this.visualizer || !this.usable()) continue;
        throw error;
      }
      if (overtaken()) return;
      if (!scheduled) {
        // Cancelled by a context loss or by the blank fallback of a preset that failed: start over.
        continue;
      }
      this.appliedTicket = ticket;
      this.restorePreset = data;
      if (picture !== undefined) this.startFrom(picture);
      return;
    }
  }

  /**
   * Replaces the set of image textures preset shaders can sample. Names are matched without
   * case and without the fw_/fc_/pw_/pc_ prefix. Create the bitmaps with
   * `premultiplyAlpha: 'none'`; the engine does not close them.
   */
  setTextures(textures: { name: string; image: ImageBitmap }[]): void {
    if (this.disposed) return;
    this.textures = textures.slice();
    if (this.usable()) this.visualizer.setTextures(textures);
  }

  /** Seed an idle deck immediately from a canvas drawn in this frame, after compilation. */
  startFrom(source: TexImageSource | null): void {
    if (this.disposed || !this.usable()) return;
    // A smooth tick that was owed by the old picture must not touch the new one.
    this.deferredTicks = 0;
    this.visualizer.startFrom(source);
    this.resume();
  }

  /** Continue from the last tick, dropping elapsed time off stage. */
  resume(): void {
    this.restartClock();
    this.requestPresent();
  }

  /** Copying the canvas in classic motion needs one fresh composite, even between ticks. */
  requestPresent(): void {
    this.presentPending = true;
  }

  /**
   * Call once per animation frame. nowSeconds is monotonic (rAF timestamp / 1000).
   *
   * Everything the frame shows is drawn before this returns. In smooth motion a frame on a tick
   * boundary presents first and owes one tick; that tick runs in a task right after the browser
   * has taken the frame, so that its cost does not delay the frame. If the next frame() comes
   * first, it runs the tick before anything else: the order of ticks and presentations is the
   * same either way.
   *
   * True only when the canvas was drawn. Does nothing while the WebGL context is lost.
   */
  frame(nowSeconds: number, pcm: MilkPcm | null): boolean {
    if (this.disposed || !this.usable()) return false;
    this.runDeferredTicks();
    this.lastNow = nowSeconds;

    switch (this.quality.motion) {
      case 'smooth':
        this.frameSmooth(nowSeconds, pcm);
        return true;
      case 'native':
        return this.frameNative(nowSeconds, pcm);
      default:
        return this.frameClassic(nowSeconds, pcm);
    }
  }

  /** Measurement hook. Include the tick smooth motion normally leaves for after presentation. */
  async gpuDone(): Promise<void> {
    if (this.disposed || !this.usable()) throw new Error('The picture is unavailable.');
    this.runDeferredTicks();
    await waitForGpu(this.gl);
  }

  /**
   * Queue a small copy immediately after a drawn frame. Pixels are RGBA, bottom row first.
   * Each request owns its pixel buffer so several glances can be in flight without stalling.
   * A context loss or disposal invalidates the copy and returns null.
   */
  async glance(): Promise<Uint8Array | null> {
    if (this.disposed || !this.usable()) return null;
    const gl = this.gl;
    const generation = this.rebuildCount;
    const buffer = gl.createBuffer();
    if (!buffer) return null;
    try {
      this.queueGlance(buffer);
      await waitForGpu(gl);
      if (this.disposed || generation !== this.rebuildCount || !this.usable()) return null;
      const pixels = new Uint8Array(GLANCE_BYTES);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      return pixels;
    } catch (error) {
      if (this.disposed || generation !== this.rebuildCount || !this.usable()) return null;
      throw error;
    } finally {
      if (!this.disposed && generation === this.rebuildCount && this.contextUsable) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteBuffer(buffer);
      }
    }
  }

  private queueGlance(buffer: WebGLBuffer): void {
    const gl = this.gl;
    const target = gl.createFramebuffer();
    const color = gl.createRenderbuffer();
    try {
      if (!target || !color) throw new Error('Could not inspect the picture.');
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, GLANCE_WIDTH, GLANCE_HEIGHT);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
      gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.blitFramebuffer(0, 0, this.canvas.width, this.canvas.height, 0, 0, GLANCE_WIDTH, GLANCE_HEIGHT, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, GLANCE_BYTES, gl.STREAM_READ);
      gl.readPixels(0, 0, GLANCE_WIDTH, GLANCE_HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(target);
      gl.deleteRenderbuffer(color);
    }
  }

  /**
   * Simulation steps and presented frames over the last second of the caller's clock.
   * `framesPerSecond` counts the frames drawn to the canvas: every frame() call in smooth and
   * native motion (the display rate), only the calls in which a tick ran in classic motion
   * (MILK_TICK_RATE). `ticksPerSecond` is MILK_TICK_RATE in smooth and classic motion and the
   * display rate in native motion. `tickMs` is the mean main-thread cost of one simulation
   * step, `frameMs` that of drawing one frame to the canvas (the in-between image of smooth
   * motion and the composite pass); a tick is not part of `frameMs`.
   */
  stats(): MilkStats {
    this.tickWindow.trim(this.lastNow);
    this.frameWindow.trim(this.lastNow);
    const [meshWidth, meshHeight] = MILK_MESH_SIZES[this.quality.mesh];
    return {
      width: this.feedback.width,
      height: this.feedback.height,
      meshWidth,
      meshHeight,
      ticksPerSecond: this.tickWindow.count,
      framesPerSecond: this.frameWindow.count,
      tickMs: this.tickWindow.meanCost,
      frameMs: this.frameWindow.meanCost,
    };
  }

  /**
   * Facts about the preset that is running, for presentation decisions. They change in the tick
   * in which a loaded preset takes over, not when loadPreset() resolves.
   */
  get flags(): MilkPresetFlags {
    return this.presetFlags;
  }

  /**
   * How far the picture trails the audio handed to frame(), in seconds: one tick in smooth
   * motion, which presents the simulation one tick behind, and nothing otherwise. The host
   * shortens its audio delay by this much. Changes only with the motion setting.
   */
  get latencySeconds(): number {
    return this.quality.motion === 'smooth' ? MILK_TICK_SECONDS : 0;
  }

  /** Precision the feedback image is stored at: the quality setting, or 'rgba8' when half-float targets are not available. */
  get precision(): MilkPrecision {
    return this.activePrecision;
  }

  /** Motion mode in use. */
  get motion(): MilkMotion {
    return this.quality.motion;
  }

  /** True from a loss of the WebGL context until the engine has been rebuilt on the restored one. */
  get contextLost(): boolean {
    return !this.contextUsable;
  }

  /** Diagnostics: the feedback image of the last simulation step as floats, bottom row first. */
  readFeedback(): FeedbackReadout {
    if (this.disposed) throw new Error('The MilkDrop engine has been disposed.');
    if (!this.usable()) throw new Error('The WebGL context of the MilkDrop engine is lost.');
    this.runDeferredTicks();
    return this.visualizer.readFeedback();
  }

  /** Deletes every GL object and releases the context. The canvas cannot host another engine afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onPresetError = null;
    this.onContextLost = null;
    this.onContextRestored = null;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.deferredTicks = 0;
    if (this.afterFrame) {
      this.afterFrame.port1.onmessage = null;
      this.afterFrame.port1.close();
      this.afterFrame.port2.close();
    }
    // Loads that wait for the context find the engine disposed and return.
    this.settleContextReturn?.resolve();
    this.settleContextReturn = null;
    this.contextReturn = null;
    this.textures = [];
    this.restorePreset = null;
    if (!this.rendererOrphaned) this.visualizer.dispose();
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** Classic motion: simulate on the fixed tick and present only when a tick ran. */
  private frameClassic(nowSeconds: number, pcm: MilkPcm | null): boolean {
    const due = advanceTickClock(this.clock, nowSeconds);
    if (due > 0) this.readAudio(pcm);
    const ticked = this.runTicks(due, nowSeconds, MILK_TICK_SECONDS, MILK_TICK_RATE, 1);
    if (!ticked && !this.presentPending) return false;
    this.present(nowSeconds, 1);
    return true;
  }

  /** Smooth motion: the same ticks, presented every frame one tick behind (see planSmoothFrame). */
  private frameSmooth(nowSeconds: number, pcm: MilkPcm | null): void {
    const due = advanceTickClock(this.clock, nowSeconds);
    if (due > 0) this.readAudio(pcm);
    const plan = planSmoothFrame(due, this.clock.phase, this.smoothPlan);
    this.runTicks(plan.ticksBefore, nowSeconds, MILK_TICK_SECONDS, MILK_TICK_RATE, 1);
    // While no tick can run there is nothing to move towards: hold the last tick.
    this.present(nowSeconds, this.recovering ? 1 : plan.phase);
    if (plan.ticksAfter === 0) return;
    if (!this.afterFrame) {
      this.runTicks(plan.ticksAfter, nowSeconds, MILK_TICK_SECONDS, MILK_TICK_RATE, 1);
      return;
    }
    // The audio for these ticks was read above and stays in place until they have run.
    this.deferredTicks = plan.ticksAfter;
    this.deferredNow = nowSeconds;
    this.afterFrame.port2.postMessage(null);
  }

  /** Runs the ticks a frame of smooth motion left for after its presentation, if they have not run yet. */
  private runDeferredTicks(): void {
    const count = this.deferredTicks;
    if (count === 0 || this.disposed) return;
    this.deferredTicks = 0;
    if (!this.usable()) return;
    this.runTicks(count, this.deferredNow, MILK_TICK_SECONDS, MILK_TICK_RATE, 1);
  }

  /** Native motion: one simulation step per presented frame, scaled to the time it covers. */
  private frameNative(nowSeconds: number, pcm: MilkPcm | null): boolean {
    const step = nativeStep(this.nativeLast, nowSeconds, this.nativePlan);
    if (Number.isFinite(nowSeconds)) this.nativeLast = nowSeconds;
    let stepped = false;
    if (step) {
      this.readAudio(pcm);
      stepped = this.runTicks(1, nowSeconds, step.seconds, step.fps, step.scale);
    }
    if (!stepped && !this.presentPending) return false;
    this.present(nowSeconds, 1);
    return true;
  }

  /** Runs up to `count` simulation steps and returns whether at least one ran. A step that fails starts the recovery. */
  private runTicks(count: number, nowSeconds: number, stepSeconds: number, fps: number, motionScale: number): boolean {
    if (count <= 0 || this.recovering) return false;
    let ticked = false;
    for (let i = 0; i < count; i++) {
      const started = performance.now();
      try {
        this.visualizer.tick(this.audio, stepSeconds, fps, motionScale);
      } catch (error) {
        this.recoverFromPresetFailure(toError(error));
        return ticked;
      }
      this.tickWindow.add(nowSeconds, performance.now() - started);
      ticked = true;
    }
    // Steps that ran through mean a preset that failed earlier has been replaced.
    this.cutNextPreset = false;
    return ticked;
  }

  /** Composites to the canvas. `phase` below 1 presents a moment between the last two ticks. */
  private present(nowSeconds: number, phase: number): void {
    const started = performance.now();
    if (phase < 1) this.visualizer.presentInterpolated(phase);
    else this.visualizer.present();
    this.frameWindow.add(nowSeconds, performance.now() - started);
    this.presentPending = false;
  }

  private restartClock(): void {
    this.clock.last = null;
    this.clock.accumulator = 0;
    this.clock.phase = 0;
    this.nativeLast = null;
  }

  /** Fits the feedback image to the canvas and the height cap; `apply` false only records the size. */
  private applyFeedbackSize(apply: boolean): void {
    this.feedback = feedbackSize(this.canvas.width, this.canvas.height, this.quality.maxHeight, this.maxTextureSize);
    if (apply) this.visualizer.setFeedbackSize(this.feedback.width, this.feedback.height);
  }

  private readAudio(pcm: MilkPcm | null): void {
    const { mono, left, right } = this.audio;
    if (!pcm) {
      mono.fill(0);
      left.fill(0);
      right.fill(0);
      return;
    }
    fitPcm(pcm.left, left);
    fitPcm(pcm.right, right);
    for (let i = 0; i < MILK_PCM_SAMPLES; i++) mono[i] = 0.5 * (left[i] + right[i]);
  }

  private reportPresetError(error: Error): void {
    if (this.onPresetError) this.onPresetError(error);
    else console.error('[subgrid] MilkDrop preset failed while running', error);
  }

  private recoverFromPresetFailure(error: Error): void {
    // A context that went away mid-tick makes GL calls fail; the preset is not to blame.
    if (!this.usable()) return;
    this.recovering = true;
    this.restorePreset = null;
    this.reportPresetError(error);
    this.cutNextPreset = true;
    // A preset whose shaders are compiling right now has nothing left to blend from either.
    this.visualizer.cutStartedLoad();
    const appliedAtFailure = this.appliedTicket;
    const visualizer = this.visualizer;
    visualizer.compileBlankPreset().then(
      (blank) => {
        // A rebuilt renderer starts on its own blank preset.
        if (this.disposed || visualizer !== this.visualizer || !this.usable()) return;
        // A preset the host got in since the failure wins over the fallback; one that is still
        // compiling replaces the fallback when it arrives.
        if (this.appliedTicket === appliedAtFailure) {
          visualizer.usePreset(blank, 0, {
            onCommit: () => {
              this.presetFlags = BLANK_PRESET_FLAGS;
            },
          });
        }
        this.recovering = false;
      },
      (blankError: unknown) => {
        console.error('[subgrid] MilkDrop engine could not fall back to its blank preset', blankError);
      },
    );
  }

  /**
   * Whether the renderer can be used right now. A context loss shows in the context before its
   * event arrives; this notices it then, so that nothing touches GL in between.
   */
  private usable(): boolean {
    if (this.contextUsable && this.gl.isContextLost()) this.noteContextLost();
    return this.contextUsable;
  }

  private noteContextLost(): void {
    if (!this.contextUsable || this.disposed) return;
    this.contextUsable = false;
    this.rendererOrphaned = true;
    this.deferredTicks = 0;
    this.recovering = false;
    // Its programs died with the context; the loadPreset() call behind it starts over after the rebuild.
    this.visualizer.cancelStartedLoad();
    const returned = new Promise<void>((resolve, reject) => {
      this.settleContextReturn = { resolve, reject };
    });
    // The outcome of a failed rebuild is reported through onContextRestored. Without a load
    // waiting for the context nobody would handle the rejection of this promise.
    returned.catch(() => undefined);
    this.contextReturn = returned;
    if (this.onContextLost) this.onContextLost();
  }

  /**
   * Builds the renderer again on a restored context. Everything on the GPU is gone: targets,
   * programs, textures. The simulation state of the preset went with its renderer, so the
   * preset starts again.
   */
  private async rebuild(): Promise<void> {
    if (this.disposed) return;
    // A restore without a noticed loss cannot happen, but the state below assumes it was noted.
    this.noteContextLost();
    const attempt = ++this.rebuildCount;
    const overtaken = (): boolean => this.disposed || attempt !== this.rebuildCount || this.gl.isContextLost();

    let started: StartedVisualizer;
    try {
      started = await MilkEngine.startVisualizer(this.gl, this.canvas, this.quality, this.options, this.maxTextureSize);
    } catch (error) {
      // A context that is lost again fails everything; its next restore starts another attempt.
      if (!overtaken()) this.failRebuild(toError(error));
      return;
    }
    if (overtaken()) return;

    const { visualizer } = started;
    visualizer.setTextures(this.textures.filter(isOpenBitmap));
    this.visualizer = visualizer;
    this.rendererOrphaned = false;
    this.feedback = started.feedback;
    this.activePrecision = started.precision;
    this.presetFlags = BLANK_PRESET_FLAGS;
    this.cutNextPreset = false;
    this.restartClock();
    this.presentPending = true;

    const preset = this.restorePreset;
    const now = performance.now();
    if (preset && preset === this.reloaded?.preset && now - this.reloaded.atMs < REPEATED_LOSS_MS) {
      // It took the device down again right after coming back: a shader that never ends does this.
      this.reloaded = null;
      this.restorePreset = null;
      this.reportPresetError(new Error('The preset stopped the graphics device twice.'));
    } else if (preset) {
      this.reloaded = { preset, atMs: now };
      try {
        const compiled = await visualizer.compilePreset(preset.preset);
        if (overtaken()) return;
        const flags = { ...preset.flags };
        await visualizer.usePresetAsync(compiled, 0, {
          flowInterpolation: !flags.warpIgnoresMeshUv,
          onCommit: () => {
            this.presetFlags = flags;
          },
        });
      } catch (error) {
        if (overtaken()) return;
        // The renderer itself is fine: run on with the blank preset and say which preset is gone.
        this.restorePreset = null;
        this.reportPresetError(toError(error));
      }
      if (overtaken()) return;
    }

    this.contextUsable = true;
    const settle = this.settleContextReturn;
    this.settleContextReturn = null;
    this.contextReturn = null;
    settle?.resolve();
    if (this.onContextRestored) this.onContextRestored(null);
  }

  private failRebuild(cause: Error): void {
    const error = new Error(`The MilkDrop engine could not be rebuilt after its WebGL context was restored: ${cause.message}`, { cause });
    // contextReturn stays in place, rejected: later loads fail with the same message.
    this.settleContextReturn?.reject(error);
    this.settleContextReturn = null;
    if (this.onContextRestored) this.onContextRestored(error);
    else console.error('[subgrid] MilkDrop engine stopped', error);
  }
}
