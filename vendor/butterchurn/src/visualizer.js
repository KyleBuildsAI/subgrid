import AudioProcessor from "./audio/audioProcessor";
import PresetCompiler from "./equations/presetCompiler";
import Renderer from "./rendering/renderer";
import blankPreset from "./blankPreset";
import { createRandomSource } from "./utils/random";
import { resolveUpstreamDefects } from "./upstreamDefects";

const REQUIRED_OPTIONS = [
  "width",
  "height",
  "texsizeX",
  "texsizeY",
  "meshWidth",
  "meshHeight",
  "sampleRate",
  "fps",
];

/** Pause between two looks at whether a preset's shaders have compiled. */
const COMPILE_POLL_MS = 2;

// A microtask would keep the frame callback and input events waiting.
function nextTask(delay = 0) {
  return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * One MilkDrop engine on one WebGL2 context. It renders straight into the context's canvas and
 * owns every GL object it creates. Time comes from the host: tick() advances the simulation by
 * the step it is given and present() draws the result.
 */
export default class Visualizer {
  /**
   * @param {WebGL2RenderingContext} gl The context of the canvas to draw on.
   * @param {object} opts See index.d.ts (VisualizerOptions).
   * @returns {Promise<Visualizer>}
   */
  static async create(gl, opts) {
    REQUIRED_OPTIONS.forEach((key) => {
      if (!(opts[key] > 0)) {
        throw new Error(`Visualizer option "${key}" must be a positive number.`);
      }
    });

    const rng = createRandomSource(opts.seed);
    const compiler = new PresetCompiler(rng);
    const blank = await compiler.compile(blankPreset);
    return new Visualizer(gl, opts, rng, compiler, blank);
  }

  constructor(gl, opts, rng, compiler, blank) {
    this.gl = gl;
    this.rng = rng;
    this.compiler = compiler;
    const defects = resolveUpstreamDefects(opts.upstreamDefects);
    this.audio = new AudioProcessor(opts.sampleRate, defects.byteAudio);
    this.renderer = new Renderer(gl, this.audio, rng, blank, {
      width: opts.width,
      height: opts.height,
      texsizeX: opts.texsizeX,
      texsizeY: opts.texsizeY,
      meshWidth: opts.meshWidth,
      meshHeight: opts.meshHeight,
      outputFXAA: !!opts.outputFXAA,
      precision: opts.precision || "rgba8",
      fps: opts.fps,
      defects,
    });
  }

  /**
   * Compiles a preset's equations to WebAssembly. Nothing the engine shows changes.
   * @param {object} presetMap Converted preset: version, baseVals, *_eqs_eel, shapes, waves, warp, comp.
   * @returns {Promise<object>} Rejects with an Error when the input is malformed or the
   *   equations do not compile.
   */
  compilePreset(presetMap) {
    return this.compiler.compile(presetMap);
  }

  /**
   * Runs a compiled preset's init code, compiles its shaders and schedules it to take over at
   * the start of the next tick.
   * @param {object} preset From compilePreset(). Use each one once.
   * @param {number} blendTime Seconds to blend from the running preset; 0 cuts.
   * @param {{ flowInterpolation?: boolean }} options flowInterpolation false: smooth motion
   *   crossfades this preset instead of following its warp mesh.
   * @throws {Error} When the init code traps or a shader does not compile or link. The running
   *   preset is unaffected.
   */
  usePreset(preset, blendTime = 0, options = {}) {
    this.renderer.loadPreset(preset, blendTime, options);
  }

  /**
   * usePreset() without holding the animation loop: the init code runs at once, the shaders
   * compile in the driver's own time and the preset is scheduled when they are done. The
   * compile status is polled from a timer and never asked for before the driver has an
   * answer, where the context can tell (KHR_parallel_shader_compile); elsewhere this waits
   * like usePreset().
   * @returns {Promise<boolean>} True when the preset is scheduled. False when a later
   *   usePreset(), usePresetAsync() or dispose() overtook this call; nothing changed then.
   *   Rejects with an Error when the init code traps or a shader does not compile or link.
   */
  async usePresetAsync(preset, blendTime = 0, options = {}) {
    const load = this.renderer.beginPresetLoad(preset, blendTime, options);
    await nextTask();
    if (!this.renderer.isStartedLoad(load)) return false;
    this.renderer.startPresetPrograms(load);
    do {
      await nextTask(COMPILE_POLL_MS);
      if (!this.renderer.isStartedLoad(load)) return false;
      if (this.gl.isContextLost()) {
        this.renderer.cancelPresetLoad();
        return false;
      }
    } while (!this.renderer.presetLoadReady(load));
    this.renderer.finishWarpProgram(load);
    await nextTask();
    if (!this.renderer.isStartedLoad(load)) return false;
    this.renderer.finishPresetLoad(load);
    return true;
  }

  /**
   * Makes the preset whose shaders are still compiling cut in instead of blending, for when
   * the running preset has failed and there is nothing left to blend from.
   */
  cutStartedLoad() {
    this.renderer.cutStartedLoad();
  }

  /**
   * Abandons the preset whose shaders are still compiling; its usePresetAsync() call resolves
   * false. For a host whose context was lost.
   */
  cancelStartedLoad() {
    this.renderer.cancelPresetLoad();
  }

  /** compilePreset() followed by usePreset(). */
  async loadPreset(presetMap, blendTime = 0) {
    this.usePreset(await this.compilePreset(presetMap), blendTime);
  }

  /** Compiles the built-in blank preset, for example to fall back to after a preset failed. */
  compileBlankPreset() {
    return this.compiler.compile(blankPreset);
  }

  /** @param {{ name: string, image: TexImageSource }[]} textures Replaces the whole set. */
  setTextures(textures) {
    this.renderer.setTextures(textures);
  }

  /** @param {TexImageSource | null} source New feedback image, or black. */
  startFrom(source) {
    this.renderer.startFrom(source);
  }

  setOutputSize(width, height) {
    this.renderer.setOutputSize(width, height);
  }

  setFeedbackSize(texsizeX, texsizeY) {
    this.renderer.setFeedbackSize(texsizeX, texsizeY);
  }

  setMeshSize(meshWidth, meshHeight) {
    this.renderer.setInternalMeshSize(meshWidth, meshHeight);
  }

  setOutputFXAA(useFXAA) {
    this.renderer.setOutputAA(useFXAA);
  }

  /** @param {"rgba8" | "float16"} precision Throws when the context cannot render it. */
  setPrecision(precision) {
    this.renderer.setPrecision(precision);
  }

  /** Smooth motion on or off; presentInterpolated() needs it on. */
  setInterpolation(enabled) {
    this.renderer.setInterpolation(enabled);
  }

  /**
   * One simulation step.
   * @param {{ mono: Float32Array, left: Float32Array, right: Float32Array }} audio The newest
   *   1024 samples per channel in -1..1, newest last.
   * @param {number} dtSeconds How far the engine clock advances.
   * @param {number} fps The rate presets are told they run at.
   * @param {number} motionScale Reference steps this step covers; 1 unless motion is native.
   */
  tick(audio, dtSeconds, fps, motionScale = 1) {
    this.audio.updateAudio(audio.mono, audio.left, audio.right);
    this.renderer.tick(dtSeconds, fps, motionScale);
  }

  /** Composites the result of the last tick to the canvas. */
  present() {
    this.renderer.present();
  }

  /**
   * Presents the moment `phase` of the way from the tick before the last (0) to the last tick
   * (1), which is the last tick itself.
   */
  presentInterpolated(phase) {
    this.renderer.presentInterpolated(phase);
  }

  /** Diagnostics: the feedback image of the last tick as floats, bottom row first. */
  readFeedback() {
    return this.renderer.readFeedback();
  }

  /** Restarts a seeded engine's random stream. Throws on an engine created without a seed. */
  reseed(seed) {
    this.rng.reseed(seed);
  }

  /** Deletes every GL object. The visualizer must not be used afterwards. */
  dispose() {
    this.renderer.dispose();
  }
}
