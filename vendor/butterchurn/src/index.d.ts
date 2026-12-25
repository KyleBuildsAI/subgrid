/**
 * Hand-written types for the vendored engine entry point (index.js). The vendored JavaScript
 * itself stays outside the TypeScript program.
 */

/** Storage of the feedback, in-between and blur images. */
export type VisualizerPrecision = 'rgba8' | 'float16';

/**
 * Upstream behaviours this copy corrected or improved; a regression run can keep them
 * (see upstreamDefects.js).
 */
export type UpstreamDefect =
  | 'motionVectors'
  | 'blurRange'
  | 'samplers'
  | 'blendBlur'
  | 'byteAudio'
  | 'staleMips'
  | 'shapeOutline'
  | 'waveDots'
  | 'noDither'
  | 'thinLines';

export const UPSTREAM_DEFECTS: readonly UpstreamDefect[];

export interface VisualizerOptions {
  /** Size of the canvas backing store in pixels; the composite pass fills it. */
  width: number;
  height: number;
  /** Size of the feedback image in pixels. Integers. */
  texsizeX: number;
  texsizeY: number;
  /** Warp mesh cells. */
  meshWidth: number;
  meshHeight: number;
  /** Sample rate of the audio handed to tick(), in Hz. Places the bass/mid/treble bands. */
  sampleRate: number;
  /** Rate reported to a preset that loads before the first tick. */
  fps: number;
  /** Composite into a texture of the output size and write it to the canvas through FXAA. */
  outputFXAA?: boolean;
  /** Default 'rgba8'. 'float16' needs supportsPrecision(gl, 'float16'). */
  precision?: VisualizerPrecision;
  /** Integer seed for a reproducible random stream; omit to use Math.random. */
  seed?: number;
  /**
   * Regression runs only: keeps upstream behaviours this copy corrected (all of them with
   * `true`), so that its output can be compared with the published butterchurn bundle.
   */
  upstreamDefects?: boolean | readonly UpstreamDefect[];
}

/** The newest 1024 samples per channel in -1..1, newest last. */
export interface VisualizerAudio {
  mono: Float32Array;
  left: Float32Array;
  right: Float32Array;
}

export interface VisualizerTexture {
  /** Texture name as shaders refer to it, without prefix and extension. Case is ignored. */
  name: string;
  image: TexImageSource & { width: number; height: number };
}

/** A preset whose equations are compiled; opaque to the host. */
export interface CompiledPreset {
  readonly baseVals: Record<string, number>;
}

export interface UsePresetOptions {
  /**
   * False when the preset's warp shader builds its own coordinates instead of sampling at the
   * mesh coordinates: smooth motion then crossfades it instead of following the mesh.
   */
  flowInterpolation?: boolean;
  /**
   * Called at the start of the tick in which the preset takes over. Never called when a later
   * preset replaces this one before that.
   */
  onCommit?: () => void;
}

export interface FeedbackReadout {
  width: number;
  height: number;
  /** r, g, b, a per pixel, bottom row first. */
  pixels: Float32Array;
}

export interface Visualizer {
  /**
   * Compiles a preset's equations to WebAssembly without changing what the engine shows.
   * Rejects with an Error when the input is malformed or the equations do not compile.
   */
  compilePreset(preset: Record<string, unknown>): Promise<CompiledPreset>;
  /**
   * Runs a compiled preset's init code, compiles its shaders and schedules it to take over at
   * the start of the next tick. Throws an Error when the init code traps or a shader does not
   * compile or link; the running preset is unaffected. Use each compiled preset once.
   */
  usePreset(preset: CompiledPreset, blendSeconds?: number, options?: UsePresetOptions): void;
  /**
   * usePreset() without holding the animation loop: the shaders compile in the driver's own
   * time and the preset is scheduled when they are done. Resolves true when it is scheduled,
   * false when a later usePreset(), usePresetAsync() or dispose() overtook this call. Rejects
   * with an Error when the init code traps or a shader does not compile or link.
   */
  usePresetAsync(preset: CompiledPreset, blendSeconds?: number, options?: UsePresetOptions): Promise<boolean>;
  /** Makes the preset whose shaders are still compiling cut in instead of blending. */
  cutStartedLoad(): void;
  /** Abandons the preset whose shaders are still compiling; its usePresetAsync() call resolves false. */
  cancelStartedLoad(): void;
  /** compilePreset() followed by usePreset(). */
  loadPreset(preset: Record<string, unknown>, blendSeconds?: number): Promise<void>;
  /** Compiles the built-in blank preset, to fall back to after a preset failed while running. */
  compileBlankPreset(): Promise<CompiledPreset>;
  /** Replaces the whole set of image textures. */
  setTextures(textures: VisualizerTexture[]): void;
  /** Replace the feedback image before the next tick. Null starts from black. */
  startFrom(source: TexImageSource | null): void;
  setOutputSize(width: number, height: number): void;
  setFeedbackSize(texsizeX: number, texsizeY: number): void;
  setMeshSize(meshWidth: number, meshHeight: number): void;
  setOutputFXAA(useFXAA: boolean): void;
  /** Changes the storage of the feedback images, keeping the picture. Throws when unsupported. */
  setPrecision(precision: VisualizerPrecision): void;
  /** Smooth motion on or off. While on, every tick keeps what presentInterpolated() needs. */
  setInterpolation(enabled: boolean): void;
  /**
   * One simulation step: advances the engine clock by dtSeconds and draws into the feedback
   * image. `motionScale` is the number of reference steps this step covers: 1 runs the frame
   * exactly as MilkDrop does, any other value scales mesh motion, decay and draw opacity.
   */
  tick(audio: VisualizerAudio, dtSeconds: number, fps: number, motionScale?: number): void;
  /** Composites the last tick to the canvas. Before the first tick, shows the seed or black. */
  present(): void;
  /**
   * Presents the moment `phase` of the way from the tick before the last (0) to the last tick
   * (1). Phase 1 equals present(). Presents the last tick until one has run with interpolation on.
   */
  presentInterpolated(phase: number): void;
  /** Diagnostics: the feedback image of the last tick as floats. */
  readFeedback(): FeedbackReadout;
  /** Restarts a seeded engine's random stream. Throws on an engine created without a seed. */
  reseed(seed: number): void;
  /** Deletes every GL object. The visualizer must not be used afterwards. */
  dispose(): void;
}

export function createVisualizer(gl: WebGL2RenderingContext, options: VisualizerOptions): Promise<Visualizer>;

/** Whether this context can render into targets of the given precision. */
export function supportsPrecision(gl: WebGL2RenderingContext, precision: VisualizerPrecision): boolean;

/** Line width in pixels on a feedback image whose shorter side is `shorterSide` pixels. */
export function lineWidthFor(shorterSide: number): number;

/**
 * Native motion: opacity of a draw into the feedback image when one simulation step covers `k`
 * reference steps. 1 - (1 - a)^k for alpha-blended draws, k * a for additive ones; unchanged at k = 1.
 */
export function scaleOpacity(alpha: number, k: number, additive: boolean): number;

/** Native motion: per-step decay that leaves the same share of the image after one reference step. */
export function scaleDecay(decay: number, k: number): number;

/** Native motion: shortens every warp mesh displacement to the share `k`, into `target`. */
export function scaleMeshMotion(warpUVs: Float32Array, target: Float32Array, meshWidth: number, meshHeight: number, k: number): void;

export interface ResolvedSamplerName {
  kind: 'image' | 'random' | 'noise';
  /** Lower-case texture name without prefix; `randNN` for a random texture. */
  name: string;
  filter: 'linear' | 'point';
  wrap: 'repeat' | 'clamp';
  /** True when the name carried a filter/wrap prefix (fw_, fc_, pw_, pc_ or their reverses). */
  prefixed: boolean;
  /** 0..15 for a random texture, otherwise -1. */
  slot: number;
  /** File name filter of a random texture (`rand02_smalltiled` gives `smalltiled`), else ''. */
  startsWith: string;
}

/** Maps the part after `sampler_` in a preset shader to a texture name and sampling mode. */
export function resolveSamplerName(samplerName: string): ResolvedSamplerName;
