/**
 * Engine lab: runs MilkEngine full-window on a deterministic synthetic bass-music signal.
 * Development only (milk-lab.html on the Vite dev server); the production build does not include it.
 * Automated runs drive it through `window.milkLab`.
 */
import { MilkEngine, pcmToBytes, type FeedbackReadout, type MilkEngineOptions } from './milk-engine';
import {
  DEFAULT_MILK_QUALITY,
  MILK_PCM_SAMPLES,
  type MilkMesh,
  type MilkMotion,
  type MilkPcm,
  type MilkPrecision,
  type MilkPresetBody,
  type MilkPresetFlags,
  type MilkPresetJson,
  type MilkQuality,
  type MilkStats,
} from './milk-types';

const SAMPLE_RATE = 44100;
const BPM = 174;
const BEAT_SECONDS = 60 / BPM;
/** Enough for 17 seconds of frames at 240 Hz. */
const TIMING_SAMPLES = 4096;
/** Side of the square in the middle of the canvas that recordLive() reads back. */
const LIVE_PROBE_PIXELS = 64;
const READOUT_INTERVAL_MS = 250;
/** A pixel counts as lit when its three channels add up to more than this. */
const LIT_THRESHOLD = 24;

export interface LabEngineSetup extends MilkEngineOptions {
  /** Canvas backing size in pixels; omit both to follow the window. */
  width?: number;
  height?: number;
  quality?: Partial<MilkQuality>;
}

export interface LabTimings {
  /** requestAnimationFrame callbacks over the last second. */
  rafPerSecond: number;
  /** Animation frames per second over all collected samples. */
  framesPerSecond: number;
  /** Interval between animation frames in milliseconds. */
  intervalMean: number;
  intervalP50: number;
  intervalP95: number;
  intervalP99: number;
  intervalMax: number;
  /** Intervals longer than one and a half median intervals. */
  longFrames: number;
  /** Main-thread time of one MilkEngine.frame() call in milliseconds. */
  callMean: number;
  callP95: number;
  callP99: number;
  callMax: number;
  samples: number;
}

/** Summary of the feedback image itself, read back as floats. */
export interface LabFeedbackStats {
  width: number;
  height: number;
  /** Smallest and largest colour value stored, over r, g and b. */
  min: number;
  max: number;
  mean: number;
  /** Largest alpha stored. */
  maxAlpha: number;
  /** Values that are not finite numbers. */
  notFinite: number;
  /** Share of colour values that are exactly 0. */
  zeroShare: number;
  /** Number of different red values, a measure of the precision in use. */
  redLevels: number;
}

export interface LabLiveRecording {
  /** One hash per presented frame of a small square in the middle of the canvas. */
  hashes: number[];
  /** Frames whose square differs from the frame before. */
  changed: number;
  /** Mean absolute difference per channel between consecutive frames, 0..255. */
  meanStep: number[];
}

export interface LabPixelStats {
  width: number;
  height: number;
  meanRed: number;
  meanGreen: number;
  meanBlue: number;
  meanLuma: number;
  /** Share of pixels that are not black, 0..1. */
  lit: number;
  maxChannel: number;
}

export interface LabStats {
  engine: MilkStats;
  timings: LabTimings;
  canvasWidth: number;
  canvasHeight: number;
  quality: MilkQuality;
  /** Precision the engine really stores the feedback image at. */
  precision: MilkPrecision;
  /** Seconds the picture trails the audio in the current motion mode. */
  latencySeconds: number;
  /** Flags of the preset that is running. */
  flags: MilkPresetFlags;
  /** True while the engine has no usable WebGL context. */
  contextLost: boolean;
  autoRun: boolean;
  simulatedSeconds: number;
  lastError: string | null;
}

/** A capture can restart the signal on a cut without restarting the engine or losing feedback. */
interface LabSignal {
  startSeconds: number;
  section: 'music' | 'breakdown' | 'silence';
}

export interface MilkLabHook {
  /** Resolves when the first engine exists. */
  ready: Promise<void>;
  /** Disposes the engine and creates a new one on a fresh canvas. Simulated time restarts at 0. */
  recreate(setup: LabEngineSetup): Promise<void>;
  /** Accepts a converted preset JSON or a full MilkPresetBody. Rejects with the engine's Error. */
  loadPreset(preset: MilkPresetJson | MilkPresetBody, blendSeconds?: number): Promise<void>;
  /** Fetches and decodes images and hands them to the engine, replacing the previous set. */
  setTextures(textures: { name: string; url: string }[]): Promise<void>;
  setQuality(quality: Partial<MilkQuality>): void;
  resize(width: number, height: number): void;
  /** true: animate with requestAnimationFrame. false: the engine only advances through step(). */
  setAutoRun(on: boolean): void;
  /** Runs `frames` engine frames `dtSeconds` apart on the simulated clock, then captures the canvas. */
  step(frames: number, dtSeconds: number, signal?: LabSignal): void;
  /** Like step(), but captures the canvas after every frame and returns the captures in order. */
  record(frames: number, dtSeconds: number): Uint8Array[];
  /**
   * While animating: reads a small square in the middle of the canvas on each of the next
   * `frames` animation frames, to show that consecutive presented frames differ.
   */
  recordLive(frames: number): Promise<LabLiveRecording>;
  /** Reads the feedback image of the last simulation step and summarises it. */
  feedbackStats(): LabFeedbackStats;
  /** The feedback image of the last simulation step as floats, bottom row first. */
  feedback(): FeedbackReadout;
  stats(): LabStats;
  /** Forgets the collected frame timings. */
  resetTimings(): void;
  /** Statistics of the canvas as captured by the last step(). */
  pixelStats(): LabPixelStats;
  /** RGBA bytes of the last capture, bottom row first. */
  pixels(): Uint8Array;
  /** PNG data URL of the last capture, scaled down to `maxWidth` when it is wider. */
  capturePng(maxWidth?: number): string;
  /** The synthetic signal at `timeSeconds` as the bytes the renderer consumes, for feeding another engine. */
  audioBytes(timeSeconds: number): { mono: Uint8Array; left: Uint8Array; right: Uint8Array };
  /** Takes the WebGL context away as a driver reset would (WEBGL_lose_context). Resolves when the engine has noticed. */
  loseContext(): Promise<void>;
  /** Gives back a context taken with loseContext(). Resolves when the engine runs again, rejects when it could not rebuild itself. */
  restoreContext(): Promise<void>;
}

declare global {
  interface Window {
    milkLab?: MilkLabHook;
  }
}

/** Repeatable white noise in -1..1 for a sample index. */
function noiseAt(index: number): number {
  let h = Math.imul(index ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 0x80000000 - 1;
}

/**
 * Deterministic drum-and-bass pattern at 174 BPM as a pure function of time: kick on beats 1 and
 * 2.5, snare on 2 and 4, a wobbling sub bass and off-beat hats panned slightly apart.
 */
function synthSample(index: number, channel: 0 | 1, breakdown: boolean): number {
  if (index < 0) return 0;
  const t = index / SAMPLE_RATE;
  const beat = t / BEAT_SECONDS;
  const beatInBar = beat % 4;

  const kickAge = (beatInBar >= 2.5 ? beatInBar - 2.5 : beatInBar) * BEAT_SECONDS;
  const kickPhase = 2 * Math.PI * (45 * kickAge + (75 / 28) * (1 - Math.exp(-28 * kickAge)));
  const kick = kickAge < 0.35 ? 0.85 * Math.exp(-9 * kickAge) * Math.sin(kickPhase) : 0;

  const snareAge = ((beatInBar + 1) % 2) * BEAT_SECONDS;
  const snare = snareAge < 0.18 ? 0.42 * Math.exp(-22 * snareAge) * (noiseAt(index) + 0.6 * Math.sin(2 * Math.PI * 190 * snareAge)) : 0;

  const wobble = 0.5 + 0.5 * Math.sin(2 * Math.PI * (beat / 2));
  const bassNote = Math.floor(beat / 8) % 2 === 0 ? 43.65 : 49;
  const bass = 0.3 * (0.4 + 0.6 * wobble) * Math.sin(2 * Math.PI * bassNote * t + 1.8 * wobble * Math.sin(2 * Math.PI * bassNote * 2 * t));

  const hatAge = ((beat * 2 + 1) % 2) * 0.5 * BEAT_SECONDS;
  const hatPan = channel === 0 ? 0.75 : 1;
  const hat = hatAge < 0.05 ? 0.16 * hatPan * Math.exp(-90 * hatAge) * noiseAt(index * 7 + channel) : 0;

  // Strip the drums back to just the hats for the quiet phrase.
  const mix = breakdown ? bass + hat : kick + snare + bass + hat;
  return mix > 1 ? 1 : mix < -1 ? -1 : mix;
}

function fillPcm(timeSeconds: number, pcm: MilkPcm, breakdown = false): void {
  const newest = Math.round(timeSeconds * SAMPLE_RATE);
  const first = newest - (MILK_PCM_SAMPLES - 1);
  for (let i = 0; i < MILK_PCM_SAMPLES; i++) {
    pcm.left[i] = synthSample(first + i, 0, breakdown);
    pcm.right[i] = synthSample(first + i, 1, breakdown);
  }
}

function percentile(sorted: Float64Array, share: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

/** Ring buffer of the latest frame measurements. */
class TimingLog {
  private readonly intervals = new Float64Array(TIMING_SAMPLES);
  private readonly calls = new Float64Array(TIMING_SAMPLES);
  private readonly stamps = new Float64Array(TIMING_SAMPLES);
  private next = 0;
  private count = 0;

  add(stampMs: number, intervalMs: number, callMs: number): void {
    this.stamps[this.next] = stampMs;
    this.intervals[this.next] = intervalMs;
    this.calls[this.next] = callMs;
    this.next = (this.next + 1) % TIMING_SAMPLES;
    this.count = Math.min(TIMING_SAMPLES, this.count + 1);
  }

  reset(): void {
    this.next = 0;
    this.count = 0;
  }

  summary(nowMs: number): LabTimings {
    const intervals = this.intervals.slice(0, this.count).sort();
    const calls = this.calls.slice(0, this.count).sort();
    const median = percentile(intervals, 0.5);
    let recent = 0;
    let intervalSum = 0;
    let callSum = 0;
    let long = 0;
    for (let i = 0; i < this.count; i++) {
      if (nowMs - this.stamps[i] <= 1000) recent += 1;
      intervalSum += this.intervals[i];
      callSum += this.calls[i];
      if (this.intervals[i] > median * 1.5) long += 1;
    }
    return {
      rafPerSecond: recent,
      framesPerSecond: intervalSum > 0 ? (this.count * 1000) / intervalSum : 0,
      intervalMean: this.count ? intervalSum / this.count : 0,
      intervalP50: median,
      intervalP95: percentile(intervals, 0.95),
      intervalP99: percentile(intervals, 0.99),
      intervalMax: this.count ? intervals[this.count - 1] : 0,
      longFrames: long,
      callMean: this.count ? callSum / this.count : 0,
      callP95: percentile(calls, 0.95),
      callP99: percentile(calls, 0.99),
      callMax: this.count ? calls[this.count - 1] : 0,
      samples: this.count,
    };
  }
}

function isPresetBody(value: MilkPresetJson | MilkPresetBody): value is MilkPresetBody {
  const candidate = value as Partial<MilkPresetBody>;
  return typeof candidate.preset === 'object' && candidate.preset !== null && typeof candidate.flags === 'object' && candidate.flags !== null;
}

function toPresetBody(value: MilkPresetJson | MilkPresetBody): MilkPresetBody {
  if (isPresetBody(value)) return value;
  const warp = typeof value.warp === 'string' ? value.warp : '';
  const comp = typeof value.comp === 'string' ? value.comp : '';
  return {
    preset: value,
    flags: { hasWarpShader: warp.trim() !== '', hasCompShader: comp.trim() !== '', warpIgnoresMeshUv: false },
    textures: [],
  };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

interface LabSelect {
  field: HTMLLabelElement;
  control: HTMLSelectElement;
}

function select<T extends string>(label: string, values: readonly T[], current: T, onChange: (value: T) => void): LabSelect {
  const field = element('label', 'lab-field', label);
  const control = element('select', 'lab-select');
  for (const value of values) {
    const option = element('option', '', value);
    option.value = value;
    control.append(option);
  }
  control.value = current;
  control.addEventListener('change', () => onChange(control.value as T));
  field.append(control);
  return { field, control };
}

class MilkLab implements MilkLabHook {
  readonly ready: Promise<void>;
  private engine: MilkEngine | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private quality: MilkQuality = { ...DEFAULT_MILK_QUALITY };
  private setup: LabEngineSetup = {};
  private autoRun = true;
  private simulated = 0;
  private lastRaf = 0;
  private lastReadout = 0;
  private lastError: string | null = null;
  private captured = new Uint8Array(0);
  private capturedWidth = 0;
  private capturedHeight = 0;
  private readonly pcm: MilkPcm = { left: new Float32Array(MILK_PCM_SAMPLES), right: new Float32Array(MILK_PCM_SAMPLES) };
  private readonly timings = new TimingLog();
  /** The extension that took the context away; only it can give the context back. */
  private lostContext: WEBGL_lose_context | null = null;
  /** Receives the next animation frames while recordLive() is collecting. */
  private liveProbe: ((gl: WebGL2RenderingContext) => void) | null = null;
  private readonly stage: HTMLElement;
  private readonly readout: HTMLElement;
  /** Panel controls by setting, so that changes made through the hook show up in the panel. */
  private readonly controls = new Map<string, HTMLSelectElement>();
  private readonly resizeObserver: ResizeObserver;

  constructor(root: HTMLElement) {
    this.stage = element('div', 'lab-stage');
    this.readout = element('pre', 'lab-readout');
    root.append(this.stage, this.buildPanel());
    this.resizeObserver = new ResizeObserver((entries) => this.onStageResize(entries));
    this.ready = this.recreate({});
    requestAnimationFrame((stamp) => this.onAnimationFrame(stamp));
  }

  async recreate(setup: LabEngineSetup): Promise<void> {
    this.setup = setup;
    this.quality = { ...this.quality, ...setup.quality };
    this.engine?.dispose();
    this.engine = null;
    this.canvas?.remove();
    this.resizeObserver.disconnect();

    const canvas = element('canvas', 'lab-canvas');
    const fixed = setup.width !== undefined && setup.height !== undefined;
    canvas.width = fixed ? Math.round(setup.width ?? 1) : Math.max(1, Math.round(this.stage.clientWidth * devicePixelRatio));
    canvas.height = fixed ? Math.round(setup.height ?? 1) : Math.max(1, Math.round(this.stage.clientHeight * devicePixelRatio));
    this.stage.append(canvas);
    this.canvas = canvas;

    const engine = await MilkEngine.create(canvas, this.quality, {
      desynchronized: setup.desynchronized,
      sampleRate: setup.sampleRate ?? SAMPLE_RATE,
      seed: setup.seed,
      upstreamDefects: setup.upstreamDefects,
      synchronousTicks: setup.synchronousTicks,
    });
    engine.onPresetError = (error) => {
      this.lastError = `preset failed while running: ${error.message}`;
    };
    this.engine = engine;
    this.lostContext = null;
    this.simulated = 0;
    this.lastError = null;
    this.timings.reset();
    if (!fixed) this.resizeObserver.observe(canvas, { box: 'device-pixel-content-box' });
    this.syncPanel();
  }

  async loadPreset(preset: MilkPresetJson | MilkPresetBody, blendSeconds = 0): Promise<void> {
    const engine = this.requireEngine();
    try {
      await engine.loadPreset(toPresetBody(preset), blendSeconds);
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async setTextures(textures: { name: string; url: string }[]): Promise<void> {
    const engine = this.requireEngine();
    const decoded = await Promise.all(
      textures.map(async ({ name, url }) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Texture ${name} could not be fetched (${response.status}).`);
        return { name, image: await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none' }) };
      }),
    );
    engine.setTextures(decoded);
  }

  setQuality(quality: Partial<MilkQuality>): void {
    this.quality = { ...this.quality, ...quality };
    this.requireEngine().setQuality(this.quality);
    this.syncPanel();
  }

  resize(width: number, height: number): void {
    this.resizeObserver.disconnect();
    this.setup = { ...this.setup, width, height };
    this.requireEngine().resize(width, height);
    this.syncPanel();
  }

  setAutoRun(on: boolean): void {
    this.autoRun = on;
    this.timings.reset();
  }

  step(frames: number, dtSeconds: number, signal?: LabSignal): void {
    const engine = this.requireEngine();
    for (let i = 0; i < frames; i++) {
      const silent = signal?.section === 'silence';
      if (!silent) fillPcm(signal ? signal.startSeconds + i * dtSeconds : this.simulated, this.pcm, signal?.section === 'breakdown');
      engine.frame(this.simulated, silent ? null : this.pcm);
      this.simulated += dtSeconds;
    }
    this.capture();
  }

  record(frames: number, dtSeconds: number): Uint8Array[] {
    const captures: Uint8Array[] = [];
    for (let i = 0; i < frames; i++) {
      this.step(1, dtSeconds);
      captures.push(this.captured.slice());
    }
    return captures;
  }

  recordLive(frames: number): Promise<LabLiveRecording> {
    if (!this.autoRun) return Promise.reject(new Error('recordLive() needs the lab to be animating; call setAutoRun(true).'));
    if (this.liveProbe) return Promise.reject(new Error('recordLive() is already collecting.'));
    return new Promise((resolve) => {
      const hashes: number[] = [];
      const meanStep: number[] = [];
      let changed = 0;
      let previous: Uint8Array | null = null;
      this.liveProbe = (gl) => {
        const side = Math.min(LIVE_PROBE_PIXELS, gl.drawingBufferWidth, gl.drawingBufferHeight);
        const square = new Uint8Array(side * side * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels((gl.drawingBufferWidth - side) >> 1, (gl.drawingBufferHeight - side) >> 1, side, side, gl.RGBA, gl.UNSIGNED_BYTE, square);
        let hash = 0x811c9dc5;
        let difference = 0;
        for (let i = 0; i < square.length; i++) {
          hash = Math.imul(hash ^ square[i], 0x01000193);
          if (previous && i % 4 !== 3) difference += Math.abs(square[i] - previous[i]);
        }
        if (previous) {
          meanStep.push(difference / (side * side * 3));
          if (difference > 0) changed += 1;
        }
        hashes.push(hash >>> 0);
        previous = square;
        if (hashes.length >= frames) {
          this.liveProbe = null;
          resolve({ hashes, changed, meanStep });
        }
      };
    });
  }

  feedback(): FeedbackReadout {
    return this.requireEngine().readFeedback();
  }

  feedbackStats(): LabFeedbackStats {
    const { width, height, pixels } = this.feedback();
    const reds = new Set<number>();
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let maxAlpha = 0;
    let notFinite = 0;
    let zeros = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      reds.add(pixels[i]);
      for (let channel = 0; channel < 3; channel++) {
        const value = pixels[i + channel];
        if (!Number.isFinite(value)) {
          notFinite += 1;
          continue;
        }
        if (value < min) min = value;
        if (value > max) max = value;
        if (value === 0) zeros += 1;
        sum += value;
      }
      if (!Number.isFinite(pixels[i + 3])) notFinite += 1;
      else if (pixels[i + 3] > maxAlpha) maxAlpha = pixels[i + 3];
    }
    const values = (pixels.length / 4) * 3;
    return { width, height, min, max, mean: sum / values, maxAlpha, notFinite, zeroShare: zeros / values, redLevels: reds.size };
  }

  stats(): LabStats {
    const engine = this.requireEngine();
    return {
      engine: engine.stats(),
      timings: this.timings.summary(performance.now()),
      canvasWidth: engine.canvas.width,
      canvasHeight: engine.canvas.height,
      quality: { ...this.quality },
      precision: engine.precision,
      latencySeconds: engine.latencySeconds,
      flags: { ...engine.flags },
      contextLost: engine.contextLost,
      autoRun: this.autoRun,
      simulatedSeconds: this.simulated,
      lastError: this.lastError,
    };
  }

  resetTimings(): void {
    this.timings.reset();
  }

  pixelStats(): LabPixelStats {
    const data = this.captured;
    const pixels = data.length / 4;
    let red = 0;
    let green = 0;
    let blue = 0;
    let lit = 0;
    let maxChannel = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      red += r;
      green += g;
      blue += b;
      if (r + g + b > LIT_THRESHOLD) lit += 1;
      const top = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (top > maxChannel) maxChannel = top;
    }
    const mean = (sum: number): number => (pixels > 0 ? sum / pixels : 0);
    return {
      width: this.capturedWidth,
      height: this.capturedHeight,
      meanRed: mean(red),
      meanGreen: mean(green),
      meanBlue: mean(blue),
      meanLuma: mean(0.299 * red + 0.587 * green + 0.114 * blue),
      lit: mean(lit),
      maxChannel,
    };
  }

  pixels(): Uint8Array {
    return this.captured;
  }

  capturePng(maxWidth = 0): string {
    const width = this.capturedWidth;
    const height = this.capturedHeight;
    if (width === 0 || height === 0) throw new Error('Nothing captured yet; call step() first.');
    const full = document.createElement('canvas');
    full.width = width;
    full.height = height;
    const context = full.getContext('2d');
    if (!context) throw new Error('2D canvas is not available for the PNG capture.');
    const image = context.createImageData(width, height);
    const rowBytes = width * 4;
    // WebGL rows run bottom to top.
    for (let row = 0; row < height; row++) {
      image.data.set(this.captured.subarray((height - 1 - row) * rowBytes, (height - row) * rowBytes), row * rowBytes);
    }
    context.putImageData(image, 0, 0);
    if (maxWidth <= 0 || width <= maxWidth) return full.toDataURL('image/png');

    const scaled = document.createElement('canvas');
    scaled.width = maxWidth;
    scaled.height = Math.max(1, Math.round((height * maxWidth) / width));
    const scaledContext = scaled.getContext('2d');
    if (!scaledContext) throw new Error('2D canvas is not available for the PNG capture.');
    scaledContext.drawImage(full, 0, 0, scaled.width, scaled.height);
    return scaled.toDataURL('image/png');
  }

  audioBytes(timeSeconds: number): { mono: Uint8Array; left: Uint8Array; right: Uint8Array } {
    const pcm: MilkPcm = { left: new Float32Array(MILK_PCM_SAMPLES), right: new Float32Array(MILK_PCM_SAMPLES) };
    fillPcm(timeSeconds, pcm);
    const mix = new Float32Array(MILK_PCM_SAMPLES);
    for (let i = 0; i < MILK_PCM_SAMPLES; i++) mix[i] = 0.5 * (pcm.left[i] + pcm.right[i]);
    const bytes = { mono: new Uint8Array(MILK_PCM_SAMPLES), left: new Uint8Array(MILK_PCM_SAMPLES), right: new Uint8Array(MILK_PCM_SAMPLES) };
    pcmToBytes(mix, bytes.mono);
    pcmToBytes(pcm.left, bytes.left);
    pcmToBytes(pcm.right, bytes.right);
    return bytes;
  }

  loseContext(): Promise<void> {
    const engine = this.requireEngine();
    const extension = engine.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context') ?? null;
    if (!extension) return Promise.reject(new Error('WEBGL_lose_context is not available.'));
    this.lostContext = extension;
    return new Promise((resolve) => {
      engine.onContextLost = () => {
        engine.onContextLost = null;
        resolve();
      };
      extension.loseContext();
    });
  }

  restoreContext(): Promise<void> {
    const engine = this.requireEngine();
    const extension = this.lostContext;
    if (!extension) return Promise.reject(new Error('restoreContext() needs a context taken with loseContext().'));
    this.lostContext = null;
    return new Promise((resolve, reject) => {
      engine.onContextRestored = (error) => {
        engine.onContextRestored = null;
        if (error) reject(error);
        else resolve();
      };
      extension.restoreContext();
    });
  }

  private requireEngine(): MilkEngine {
    if (!this.engine) throw new Error('The lab engine is not ready yet; await milkLab.ready.');
    return this.engine;
  }

  /** Reads the canvas back. Only valid right after a frame that composited, before the browser presents. */
  private capture(): void {
    const canvas = this.requireEngine().canvas;
    const gl = canvas.getContext('webgl2');
    if (!gl) throw new Error('The engine canvas has no WebGL2 context.');
    const width = canvas.width;
    const height = canvas.height;
    if (this.captured.length !== width * height * 4) this.captured = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, this.captured);
    this.capturedWidth = width;
    this.capturedHeight = height;
  }

  private onStageResize(entries: ResizeObserverEntry[]): void {
    const box = entries[0]?.devicePixelContentBoxSize?.[0];
    if (!box || !this.engine) return;
    this.engine.resize(box.inlineSize, box.blockSize);
  }

  private onAnimationFrame(stamp: number): void {
    requestAnimationFrame((next) => this.onAnimationFrame(next));
    const engine = this.engine;
    if (engine && this.autoRun) {
      this.simulated = stamp / 1000;
      fillPcm(this.simulated, this.pcm);
      const started = performance.now();
      engine.frame(this.simulated, this.pcm);
      const cost = performance.now() - started;
      if (this.lastRaf > 0) this.timings.add(stamp, stamp - this.lastRaf, cost);
      if (this.liveProbe) {
        const gl = engine.canvas.getContext('webgl2');
        if (gl) this.liveProbe(gl);
      }
    }
    this.lastRaf = stamp;
    if (stamp - this.lastReadout >= READOUT_INTERVAL_MS) {
      this.lastReadout = stamp;
      this.updateReadout();
    }
  }

  private updateReadout(): void {
    if (!this.engine) return;
    const { engine, timings, canvasWidth, canvasHeight, quality, precision, latencySeconds } = this.stats();
    this.readout.textContent = [
      `canvas ${canvasWidth}x${canvasHeight}  feedback ${engine.width}x${engine.height} ${precision}  mesh ${engine.meshWidth}x${engine.meshHeight}`,
      `${quality.motion}: raf ${timings.rafPerSecond}/s  ticks ${engine.ticksPerSecond}/s  presented ${engine.framesPerSecond}/s  behind audio ${(latencySeconds * 1000).toFixed(1)} ms`,
      `tick ${engine.tickMs.toFixed(2)} ms  present ${engine.frameMs.toFixed(2)} ms  frame() p95 ${timings.callP95.toFixed(2)} ms  interval p99 ${timings.intervalP99.toFixed(2)} ms`,
      this.lastError ? `error: ${this.lastError}` : '',
    ].join('\n');
  }

  private buildPanel(): HTMLElement {
    const panel = element('div', 'lab-panel');

    const presetField = element('label', 'lab-field', 'Preset JSON');
    const presetInput = element('input', 'lab-file');
    presetInput.type = 'file';
    presetInput.accept = '.json,application/json';
    presetInput.addEventListener('change', () => {
      const file = presetInput.files?.[0];
      if (!file) return;
      file
        .text()
        .then((text) => this.loadPreset(JSON.parse(text) as MilkPresetJson, 0))
        .catch((error: unknown) => {
          this.lastError = error instanceof Error ? error.message : String(error);
        });
    });
    presetField.append(presetInput);

    const textureField = element('label', 'lab-field', 'Textures');
    const textureInput = element('input', 'lab-file');
    textureInput.type = 'file';
    textureInput.accept = 'image/*';
    textureInput.multiple = true;
    textureInput.addEventListener('change', () => {
      const files = [...(textureInput.files ?? [])];
      Promise.all(files.map(async (file) => ({ name: file.name.replace(/\.[^.]+$/, ''), image: await createImageBitmap(file, { premultiplyAlpha: 'none' }) })))
        .then((textures) => this.requireEngine().setTextures(textures))
        .catch((error: unknown) => {
          this.lastError = error instanceof Error ? error.message : String(error);
        });
    });
    textureField.append(textureInput);

    const motions: readonly MilkMotion[] = ['smooth', 'classic', 'native'];
    const heights = ['0', '2160', '1440', '1080'] as const;
    const precisions: readonly MilkPrecision[] = ['float16', 'rgba8'];
    const meshes: readonly MilkMesh[] = ['classic', 'high', 'ultra'];
    const sizes = ['window', '3840x2160', '2560x1440', '1920x1080', '1280x720'] as const;
    const toggles = ['off', 'on'] as const;

    const selects: [string, LabSelect][] = [
      ['motion', select('Motion', motions, this.quality.motion, (motion) => this.setQuality({ motion }))],
      [
        'maxHeight',
        select('Max height', heights, String(this.quality.maxHeight) as (typeof heights)[number], (value) =>
          this.setQuality({ maxHeight: Number(value) as MilkQuality['maxHeight'] }),
        ),
      ],
      ['precision', select('Precision', precisions, this.quality.precision, (precision) => this.setQuality({ precision }))],
      ['mesh', select('Mesh', meshes, this.quality.mesh, (mesh) => this.setQuality({ mesh }))],
      ['fxaa', select('FXAA', toggles, this.quality.fxaa ? 'on' : 'off', (value) => this.setQuality({ fxaa: value === 'on' }))],
      [
        'canvas',
        select('Canvas', sizes, 'window', (value) => {
          const [width, height] = value === 'window' ? [undefined, undefined] : value.split('x').map(Number);
          this.restart({ ...this.setup, width, height });
        }),
      ],
      ['desynchronized', select('Low latency', toggles, 'off', (value) => this.restart({ ...this.setup, desynchronized: value === 'on' }))],
    ];
    panel.append(presetField, textureField);
    for (const [key, { field, control }] of selects) {
      this.controls.set(key, control);
      panel.append(field);
    }
    panel.append(this.readout);
    return panel;
  }

  /** Shows the current settings in the panel; a canvas size that is not on the list shows as blank. */
  private syncPanel(): void {
    const { width, height, desynchronized } = this.setup;
    const values: Record<string, string> = {
      motion: this.quality.motion,
      maxHeight: String(this.quality.maxHeight),
      precision: this.quality.precision,
      mesh: this.quality.mesh,
      fxaa: this.quality.fxaa ? 'on' : 'off',
      canvas: width !== undefined && height !== undefined ? `${width}x${height}` : 'window',
      desynchronized: desynchronized ? 'on' : 'off',
    };
    for (const [key, control] of this.controls) control.value = values[key];
  }

  private restart(setup: LabEngineSetup): void {
    this.recreate(setup).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error);
    });
  }
}

const root = document.getElementById('milk-lab');
if (!root) throw new Error('milk-lab.html is missing its #milk-lab element.');
window.milkLab = new MilkLab(root);
