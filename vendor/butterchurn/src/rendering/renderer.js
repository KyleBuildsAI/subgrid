import AudioLevels from "../audio/audioLevels";
import PresetEquationRunnerWASM from "../equations/presetEquationRunnerWASM";
import BasicWaveform from "./waves/basicWaveform";
import CustomWaveform from "./waves/customWaveform";
import CustomShape from "./shapes/customShape";
import Border from "./sprites/border";
import DarkenCenter from "./sprites/darkenCenter";
import MotionVectors from "./motionVectors/motionVectors";
import WarpShader from "./shaders/warp";
import CompShader from "./shaders/comp";
import OutputShader from "./shaders/output";
import ResampleShader from "./shaders/resample";
import BlurShader from "./shaders/blur/blur";
import Noise from "../noise/noise";
import ImageTextures from "../image/imageTextures";
import BlendPattern from "./blendPattern";
import FeedbackClamp from "./feedbackClamp";
import WideLines from "./wideLines";
import InterpolationShader from "./shaders/interpolation";
import { DITHER_STEP } from "./shaders/dither";
import {
  lineWidthFor,
  scaleDecay,
  scaleMeshMotion,
  scaleOpacity,
} from "./motionScale";
import {
  queryAnisotropy,
  setupRenderTarget,
  supportsPrecision,
} from "./renderTarget";
import { parallelCompile, programReady } from "./shaders/program";
import Utils from "../utils";

/**
 * The MilkDrop frame, split in two so the host decides how simulation and presentation relate:
 *
 *   tick(dt, fps, k)         one simulation step: equations, warp, blur, motion vectors, shapes,
 *                            waves and borders, all drawn into the feedback image. Advances the
 *                            engine clock by dt.
 *   present()                the composite pass, from the feedback image to the canvas. It only
 *                            reads what the last tick left behind, so it can run any number of
 *                            times per tick.
 *   presentInterpolated(t)   the same for a moment between the last two ticks: an in-between
 *                            image is built first and composited instead.
 *
 * The renderer never reads a clock and never estimates a frame rate.
 */
export default class Renderer {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {object} audio AudioProcessor fed by the host before every tick.
   * @param {{ random: () => number }} rng
   * @param {object} blankPreset Compiled preset that runs until the host loads one.
   * @param {object} opts width/height (output pixels), texsizeX/texsizeY (feedback pixels),
   *   meshWidth/meshHeight, outputFXAA, precision, fps (the rate reported to a preset that
   *   loads before the first tick), defects (from resolveUpstreamDefects).
   */
  constructor(gl, audio, rng, blankPreset, opts) {
    this.gl = gl;
    this.audio = audio;
    this.rng = rng;
    this.defects = opts.defects;
    if (!supportsPrecision(gl, opts.precision)) {
      throw new Error(
        `This WebGL2 context cannot render "${opts.precision}" targets.`
      );
    }

    this.frameNum = 0;
    this.fps = opts.fps;
    this.time = 0;
    this.blending = false;
    this.blendStartTime = 0;
    this.blendProgress = 0;
    this.blendDuration = 0;

    this.width = opts.width;
    this.height = opts.height;
    this.mesh_width = opts.meshWidth;
    this.mesh_height = opts.meshHeight;
    this.outputFXAA = !!opts.outputFXAA;
    this.precision = opts.precision;
    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.updateAspect();

    this.qs = Utils.range(1, 33).map((x) => `q${x}`);
    this.ts = Utils.range(1, 9).map((x) => `t${x}`);

    this.blurRatios = [
      [0.5, 0.25],
      [0.125, 0.125],
      [0.0625, 0.0625],
    ];

    this.audioLevels = new AudioLevels(this.audio);

    this.anisotropy = queryAnisotropy(this.gl);

    // Shared by everything that draws into the feedback image.
    this.feedbackClamp = new FeedbackClamp(gl);
    this.feedbackClamp.setEnabled(this.precision === "float16");
    this.wideLines = new WideLines(gl);
    const tools = {
      feedbackClamp: this.feedbackClamp,
      wideLines: this.wideLines,
    };

    // Reference steps covered by one simulation step: 1 in the tick modes, 60 x dt in native.
    this.motionScale = 1;
    this.scaledWarpUVs = new Float32Array(0);

    // Smooth motion. The in-between image is only allocated while the host presents with it.
    this.interpolation = new InterpolationShader(gl);
    this.interpolationEnabled = false;
    // True once a tick has left both images and its mesh for the interpolation pass.
    this.interpolationReady = false;
    this.interpFrameBuffer = null;
    this.interpTexture = null;
    // Whether the running preset's warp shader samples at the mesh coordinates, so that the
    // mesh describes how the picture moves.
    this.flowInterpolation = true;

    // Whether the mip levels of the image the composite pass reads were made from that image.
    this.targetMipsFresh = false;

    this.prevFrameBuffer = this.gl.createFramebuffer();
    this.targetFrameBuffer = this.gl.createFramebuffer();
    this.prevTexture = this.gl.createTexture();
    this.targetTexture = this.gl.createTexture();
    this.setupFeedbackTarget(this.prevFrameBuffer, this.prevTexture);
    this.setupFeedbackTarget(this.targetFrameBuffer, this.targetTexture);

    // Only allocated while anti-aliasing is on: the composite then renders into this texture,
    // which has the size of the output, and the FXAA pass writes it to the canvas.
    this.compFrameBuffer = null;
    this.compTexture = null;
    this.updateCompTarget();

    const params = this.getParams();
    this.noise = new Noise(gl, rng);
    this.image = new ImageTextures(gl, this.noise, rng, {
      upstreamDefects: this.defects.samplers,
    });
    this.warpShader = new WarpShader(gl, this.noise, this.image, params);
    this.compShader = new CompShader(gl, this.noise, this.image, params);
    this.outputShader = new OutputShader(gl);
    this.prevWarpShader = new WarpShader(gl, this.noise, this.image, params);
    this.prevCompShader = new CompShader(gl, this.noise, this.image, params);
    this.numBlurPasses = 0;
    this.prevNumBlurPasses = 0;
    this.blurShader1 = new BlurShader(0, this.blurRatios, gl, params);
    this.blurShader2 = new BlurShader(1, this.blurRatios, gl, params);
    this.blurShader3 = new BlurShader(2, this.blurRatios, gl, params);
    this.blurTexture1 = this.blurShader1.blurVerticalTexture;
    this.blurTexture2 = this.blurShader2.blurVerticalTexture;
    this.blurTexture3 = this.blurShader3.blurVerticalTexture;
    this.basicWaveform = new BasicWaveform(gl, params, tools);
    this.customWaveforms = Utils.range(4).map(
      (i) => new CustomWaveform(i, gl, params, tools)
    );
    this.customShapes = Utils.range(4).map(
      (i) => new CustomShape(i, gl, params, tools)
    );
    this.prevCustomWaveforms = Utils.range(4).map(
      (i) => new CustomWaveform(i, gl, params, tools)
    );
    this.prevCustomShapes = Utils.range(4).map(
      (i) => new CustomShape(i, gl, params, tools)
    );
    this.darkenCenter = new DarkenCenter(gl, params, tools);
    this.innerBorder = new Border(gl, params, tools);
    this.outerBorder = new Border(gl, params, tools);
    this.motionVectors = new MotionVectors(gl, params, tools);
    this.blendPattern = new BlendPattern(rng, params);
    this.resampleShader = new ResampleShader(gl);

    this.warpUVs = new Float32Array(
      (this.mesh_width + 1) * (this.mesh_height + 1) * 2
    );
    this.warpColor = new Float32Array(
      (this.mesh_width + 1) * (this.mesh_height + 1) * 4
    );

    this.gl.clearColor(0, 0, 0, 1);

    const globalVars = {
      frame: 0,
      time: 0,
      fps: 45,
      bass: 1,
      bass_att: 1,
      mid: 1,
      mid_att: 1,
      treb: 1,
      treb_att: 1,
    };

    this.preset = blankPreset;
    this.prevPreset = this.preset;
    this.presetEquationRunner = new PresetEquationRunnerWASM(
      this.preset,
      globalVars,
      params,
      rng
    );
    this.prevPresetEquationRunner = new PresetEquationRunnerWASM(
      this.prevPreset,
      globalVars,
      params,
      rng
    );
    this.preset.pixel_eqs_initialize_array(this.mesh_width, this.mesh_height);

    const blankWarp = this.preset.warp.trim();
    const blankComp = this.preset.comp.trim();
    const blankPicks = new Map();
    this.warpShader.adopt(this.warpShader.build(blankWarp, blankPicks));
    this.compShader.adopt(this.compShader.build(blankComp, blankPicks));

    // Tells when a program has compiled without waiting for it; null without the extension.
    this.parallelCompile = parallelCompile(gl);
    // A preset whose shaders are with the driver; at most one, the newest.
    this.startedLoad = null;
    // A preset that loaded successfully and takes over at the start of the next tick.
    this.pendingPreset = null;
    // What the last tick left for present(); null until the first tick has run.
    this.tickState = null;
  }

  updateAspect() {
    this.aspectx =
      this.texsizeY > this.texsizeX ? this.texsizeX / this.texsizeY : 1;
    this.aspecty =
      this.texsizeX > this.texsizeY ? this.texsizeY / this.texsizeX : 1;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;
  }

  getParams() {
    return {
      texsizeX: this.texsizeX,
      texsizeY: this.texsizeY,
      mesh_width: this.mesh_width,
      mesh_height: this.mesh_height,
      aspectx: this.aspectx,
      aspecty: this.aspecty,
      precision: this.precision,
      // Lines and dots keep their share of the picture: one pixel per 1080 lines.
      lineWidth: this.defects.thinLines
        ? 1
        : lineWidthFor(Math.min(this.texsizeX, this.texsizeY)),
      defects: this.defects,
    };
  }

  getGlobalVars() {
    return {
      frame: this.frameNum,
      time: this.time,
      fps: this.fps,
      bass: this.audioLevels.bass,
      bass_att: this.audioLevels.bass_att,
      mid: this.audioLevels.mid,
      mid_att: this.audioLevels.mid_att,
      treb: this.audioLevels.treb,
      treb_att: this.audioLevels.treb_att,
      meshx: this.mesh_width,
      meshy: this.mesh_height,
      aspectx: this.invAspectx,
      aspecty: this.invAspecty,
      pixelsx: this.texsizeX,
      pixelsy: this.texsizeY,
    };
  }

  static getHighestBlur(t) {
    if (/sampler_blur3/.test(t)) {
      return 3;
    } else if (/sampler_blur2/.test(t)) {
      return 2;
    } else if (/sampler_blur1/.test(t)) {
      return 1;
    }

    return 0;
  }

  randomVec4() {
    return new Float32Array([
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
    ]);
  }

  /**
   * Prepares a compiled preset to take over at the start of the next tick. Everything that can
   * fail happens here, before any state the running preset depends on is touched: the preset's
   * init code runs and both shader programs are compiled and linked. Waits for the driver; use
   * beginPresetLoad() and finishPresetLoad() to compile without holding the animation loop.
   * @param {object} preset From PresetCompiler.compile().
   * @param {number} blendTime Seconds to blend from the running preset; 0 cuts.
   * @param {{ flowInterpolation?: boolean, onCommit?: () => void }} options flowInterpolation
   *   false: the preset's warp shader builds its own coordinates, so smooth motion must
   *   crossfade instead of following the mesh. onCommit is called at the start of the tick in
   *   which the preset takes over; never when a later load replaces it before that.
   * @throws {Error} When the init code traps or a shader does not compile or link. The running
   *   preset is unaffected.
   */
  loadPreset(preset, blendTime, options = {}) {
    const load = this.beginPresetLoad(preset, blendTime, options);
    this.startPresetPrograms(load);
    this.finishWarpProgram(load);
    this.finishPresetLoad(load);
  }

  /**
   * Runs the preset's init code. A load that was begun earlier and not finished
   * is abandoned, even if it has not yet submitted its shaders.
   * @returns {object} The load, for startPresetPrograms() and subsequent steps.
   * @throws {Error} When the init code traps. The running preset is unaffected.
   */
  beginPresetLoad(preset, blendTime, options = {}) {
    this.cancelPresetLoad();
    this.startedLoad = this.startLoad(preset, blendTime, options);
    return this.startedLoad;
  }

  /** Whether `load` is the one begun last and neither finished nor abandoned since. */
  isStartedLoad(load) {
    return load !== null && load === this.startedLoad;
  }

  /**
   * Whether finishPresetLoad() would return without waiting for the driver. Never blocks.
   * Always true on a context without KHR_parallel_shader_compile.
   */
  presetLoadReady(load) {
    return (
      programReady(this.gl, this.parallelCompile, load.warp.pending) &&
      programReady(this.gl, this.parallelCompile, load.comp.pending)
    );
  }

  /**
   * Each program has dozens of locations to resolve. The asynchronous path gives
   * each its own task, after both programs have finished linking.
   */
  finishWarpProgram(load) {
    try {
      this.warpShader.finish(load.warp);
    } catch (error) {
      this.cancelPresetLoad();
      throw error;
    }
  }

  finishPresetLoad(load) {
    if (!this.isStartedLoad(load)) {
      throw new Error("This preset load was replaced by a later one.");
    }
    try {
      this.compShader.finish(load.comp);
    } catch (error) {
      this.cancelPresetLoad();
      throw error;
    }
    this.startedLoad = null;
    this.discardPendingPreset();
    this.pendingPreset = load;
  }

  /** Abandons the load that was begun and not finished, if there is one. */
  cancelPresetLoad() {
    if (this.startedLoad) {
      const { warp, comp } = this.startedLoad;
      // A cancellation may arrive between submission and either set of lookups.
      if (warp?.pending) this.warpShader.cancel(warp);
      else if (warp?.shaderProgram) this.gl.deleteProgram(warp.shaderProgram);
      if (comp?.pending) this.compShader.cancel(comp);
      else if (comp?.shaderProgram) this.gl.deleteProgram(comp.shaderProgram);
      this.startedLoad = null;
    }
  }

  /**
   * Makes the load that is begun and not finished cut in instead of blending. Used when the
   * running preset has failed: there is nothing left to blend from.
   */
  cutStartedLoad() {
    if (this.startedLoad) {
      this.startedLoad.blendTime = 0;
    }
  }

  /**
   * Runs the init code of a compiled preset. A deck changing by cut has no use
   * for a pair of blend meshes. Preserve upstream's random stream in seeded runs.
   */
  startLoad(preset, blendTime, options) {
    const blendPattern =
      blendTime > 0 || this.rng.seeded ? this.blendPattern.generate() : null;

    const oldWaveMode = this.preset.baseVals.wave_mode;
    preset.globalPools.perFrame.old_wave_mode.value = oldWaveMode;
    preset.baseVals.old_wave_mode = oldWaveMode;

    let runner;
    try {
      runner = new PresetEquationRunnerWASM(
        preset,
        this.getGlobalVars(),
        this.getParams(),
        this.rng
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Preset init code failed: ${reason}`, { cause: error });
    }
    preset.pixel_eqs_initialize_array(this.mesh_width, this.mesh_height);

    const warpText = preset.warp.trim();
    const compText = preset.comp.trim();

    let numBlurPasses = 0;
    if (warpText.length !== 0) {
      numBlurPasses = Renderer.getHighestBlur(warpText);
    }
    if (compText.length !== 0) {
      numBlurPasses = Math.max(
        numBlurPasses,
        Renderer.getHighestBlur(compText)
      );
    }

    return {
      preset,
      blendTime,
      blendPattern,
      runner,
      warp: null,
      comp: null,
      numBlurPasses,
      flowInterpolation: options.flowInterpolation !== false,
      onCommit: typeof options.onCommit === "function" ? options.onCommit : null,
    };
  }

  /**
   * Submit both links together. The first query belongs to a later task.
   */
  startPresetPrograms(load) {
    const randomPicks = new Map();
    try {
      load.warp = this.warpShader.start(load.preset.warp.trim(), randomPicks);
      load.comp = this.compShader.start(load.preset.comp.trim(), randomPicks);
    } catch (error) {
      this.cancelPresetLoad();
      throw error;
    }
  }

  /** The presets that are loaded or loading and not running yet. */
  waitingPresets() {
    return [this.startedLoad, this.pendingPreset].filter(Boolean);
  }

  discardPendingPreset() {
    if (this.pendingPreset) {
      this.gl.deleteProgram(this.pendingPreset.warp.shaderProgram);
      this.gl.deleteProgram(this.pendingPreset.comp.shaderProgram);
      this.pendingPreset = null;
    }
  }

  commitPendingPreset() {
    const pending = this.pendingPreset;
    this.pendingPreset = null;

    this.blending = pending.blendTime > 0;
    if (this.blending) this.blendPattern.apply(pending.blendPattern);
    this.blendStartTime = this.time;
    this.blendDuration = pending.blendTime;
    this.blendProgress = 0;

    this.prevPresetEquationRunner = this.presetEquationRunner;
    this.presetEquationRunner = pending.runner;

    this.prevPreset = this.preset;
    this.preset = pending.preset;

    // The shader objects of the preset before the previous one are free now; adopt() deletes
    // their programs.
    const tmpWarpShader = this.prevWarpShader;
    this.prevWarpShader = this.warpShader;
    this.warpShader = tmpWarpShader;

    const tmpCompShader = this.prevCompShader;
    this.prevCompShader = this.compShader;
    this.compShader = tmpCompShader;

    this.warpShader.adopt(pending.warp);
    this.compShader.adopt(pending.comp);

    this.prevNumBlurPasses = this.numBlurPasses;
    this.numBlurPasses = pending.numBlurPasses;

    this.flowInterpolation = pending.flowInterpolation;

    if (pending.onCommit) {
      pending.onCommit();
    }
  }

  /** @param {{ name: string, image: TexImageSource }[]} textures Replaces the whole set. */
  setTextures(textures) {
    this.image.setTextures(textures);
  }

  /**
   * Replace the image that the next warp will read. The other half of the pair
   * gets cleared in tick(). Composite addresses the top row as v=0, just like
   * an unflipped TexImageSource upload, including an ImageBitmap.
   */
  startFrom(source) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindSampler(0, null);
    gl.disable(gl.BLEND);
    this.bindFrambufferAndSetViewport(
      this.targetFrameBuffer,
      this.texsizeX,
      this.texsizeY
    );
    if (source === null) {
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else {
      const texture = gl.createTexture();
      if (!texture) throw new Error("Could not copy the starting picture.");
      try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.resampleShader.renderQuadTexture(texture);
      } finally {
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
        gl.deleteTexture(texture);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.targetTexture);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.targetMipsFresh = true;
    this.interpolationReady = false;
    this.tickState = null;

    // The very first warp can sample blur levels before it writes them.
    const pending = this.pendingPreset;
    const passes = pending && pending.blendTime > 0
      ? Math.max(pending.numBlurPasses, this.numBlurPasses)
      : pending?.numBlurPasses ?? this.numBlurPasses;
    if (passes > 0) {
      this.drawBlurLevels(passes, { b1ed: 0 }, [0, 0, 0], [1, 1, 1]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Size of the canvas backing store, which the composite pass fills. */
  setOutputSize(width, height) {
    if (width === this.width && height === this.height) {
      return;
    }
    this.width = width;
    this.height = height;
    this.updateCompTarget();
  }

  /**
   * Size of the feedback image. The picture so far is resampled to the new size, so a resize
   * does not restart the preset.
   */
  setFeedbackSize(texsizeX, texsizeY) {
    if (texsizeX === this.texsizeX && texsizeY === this.texsizeY) {
      return;
    }
    this.texsizeX = texsizeX;
    this.texsizeY = texsizeY;
    this.updateAspect();
    this.rebuildFeedbackTargets();
  }

  /**
   * Storage of the feedback, in-between and blur images: "rgba8" or "float16". The picture so
   * far is carried over.
   * @throws {Error} When the context cannot render into such targets; nothing changes then.
   */
  setPrecision(precision) {
    if (precision === this.precision) {
      return;
    }
    if (!supportsPrecision(this.gl, precision)) {
      throw new Error(
        `This WebGL2 context cannot render "${precision}" targets.`
      );
    }
    this.precision = precision;
    this.feedbackClamp.setEnabled(precision === "float16");
    this.rebuildFeedbackTargets();
    this.updateCompTarget();
  }

  /**
   * Recreates every image that depends on the feedback size or the precision. The last tick's
   * image is resampled into the new target, because the next tick reads it as its input.
   */
  rebuildFeedbackTargets() {
    const oldTargetTexture = this.targetTexture;
    this.targetTexture = this.gl.createTexture();
    this.setupFeedbackTarget(this.targetFrameBuffer, this.targetTexture);
    this.bindFrambufferAndSetViewport(
      this.targetFrameBuffer,
      this.texsizeX,
      this.texsizeY
    );
    this.resampleShader.renderQuadTexture(oldTargetTexture);
    this.gl.deleteTexture(oldTargetTexture);
    this.targetMipsFresh = !this.defects.staleMips;
    if (this.targetMipsFresh) {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.targetTexture);
      this.gl.generateMipmap(this.gl.TEXTURE_2D);
    }

    this.setupFeedbackTarget(this.prevFrameBuffer, this.prevTexture);

    // The image before the last one is gone; the next tick leaves a new pair.
    this.interpolationReady = false;
    if (this.interpTexture) {
      this.setupInterpolationTarget();
    }

    this.updateGlobals();
  }

  /**
   * Smooth motion on or off. While it is on, every tick keeps what presentInterpolated() needs.
   */
  setInterpolation(enabled) {
    if (enabled === this.interpolationEnabled) {
      return;
    }
    this.interpolationEnabled = enabled;
    this.interpolationReady = false;
    if (!enabled && this.interpTexture) {
      this.gl.deleteFramebuffer(this.interpFrameBuffer);
      this.gl.deleteTexture(this.interpTexture);
      this.interpFrameBuffer = null;
      this.interpTexture = null;
    }
  }

  setupInterpolationTarget() {
    if (!this.interpTexture) {
      this.interpFrameBuffer = this.gl.createFramebuffer();
      this.interpTexture = this.gl.createTexture();
    }
    this.setupFeedbackTarget(this.interpFrameBuffer, this.interpTexture);
  }

  /** Tells every draw into the feedback image how many reference steps one step covers. */
  setMotionScale(k) {
    this.motionScale = k;
    this.basicWaveform.setMotionScale(k);
    this.customWaveforms.forEach((wave) => wave.setMotionScale(k));
    this.customShapes.forEach((shape) => shape.setMotionScale(k));
    this.prevCustomWaveforms.forEach((wave) => wave.setMotionScale(k));
    this.prevCustomShapes.forEach((shape) => shape.setMotionScale(k));
    this.darkenCenter.setMotionScale(k);
    this.motionVectors.setMotionScale(k);
  }

  setInternalMeshSize(width, height) {
    if (width === this.mesh_width && height === this.mesh_height) {
      return;
    }
    this.mesh_width = width;
    this.mesh_height = height;

    this.updateGlobals();
  }

  setOutputAA(useAA) {
    this.outputFXAA = !!useAA;
    this.updateCompTarget();
  }

  setupFeedbackTarget(framebuffer, texture) {
    setupRenderTarget(
      this.gl,
      this.anisotropy,
      framebuffer,
      texture,
      this.precision,
      this.texsizeX,
      this.texsizeY
    );
  }

  updateCompTarget() {
    if (!this.outputFXAA) {
      if (this.compTexture) {
        this.gl.deleteFramebuffer(this.compFrameBuffer);
        this.gl.deleteTexture(this.compTexture);
        this.compFrameBuffer = null;
        this.compTexture = null;
      }
      return;
    }

    if (!this.compTexture) {
      this.compFrameBuffer = this.gl.createFramebuffer();
      this.compTexture = this.gl.createTexture();
    }
    // Same precision as the feedback image, so that a floating-point picture is only rounded
    // to 8 bits once, by the dithered write of the FXAA pass.
    setupRenderTarget(
      this.gl,
      this.anisotropy,
      this.compFrameBuffer,
      this.compTexture,
      this.precision,
      this.width,
      this.height
    );
  }

  updateGlobals() {
    const params = this.getParams();
    this.presetEquationRunner.updateGlobals(params);
    this.prevPresetEquationRunner.updateGlobals(params);
    this.waitingPresets().forEach((waiting) => {
      waiting.runner.updateGlobals(params);
    });
    this.warpShader.updateGlobals(params);
    this.prevWarpShader.updateGlobals(params);
    this.compShader.updateGlobals(params);
    this.prevCompShader.updateGlobals(params);
    this.blurShader1.updateGlobals(params);
    this.blurShader2.updateGlobals(params);
    this.blurShader3.updateGlobals(params);
    this.basicWaveform.updateGlobals(params);
    this.customWaveforms.forEach((wave) => wave.updateGlobals(params));
    this.customShapes.forEach((shape) => shape.updateGlobals(params));
    this.prevCustomWaveforms.forEach((wave) => wave.updateGlobals(params));
    this.prevCustomShapes.forEach((shape) => shape.updateGlobals(params));
    this.darkenCenter.updateGlobals(params);
    this.innerBorder.updateGlobals(params);
    this.outerBorder.updateGlobals(params);
    this.motionVectors.updateGlobals(params);
    this.blendPattern.updateGlobals(params);

    const vertCount = (this.mesh_width + 1) * (this.mesh_height + 1);
    if (this.warpUVs.length !== vertCount * 2) {
      this.warpUVs = new Float32Array(vertCount * 2);
      this.warpColor = new Float32Array(vertCount * 4);

      this.preset.pixel_eqs_initialize_array(this.mesh_width, this.mesh_height);
      if (this.prevPreset !== this.preset) {
        this.prevPreset.pixel_eqs_initialize_array(
          this.mesh_width,
          this.mesh_height
        );
      }
      this.waitingPresets().forEach((waiting) => {
        waiting.preset.pixel_eqs_initialize_array(
          this.mesh_width,
          this.mesh_height
        );
      });
      // The mesh the last tick drew no longer matches the buffers.
      if (this.tickState) {
        this.tickState.warpColor = this.warpColor;
        this.warpColor.fill(1);
      }
    }
  }

  runPixelEquations(presetEquationRunner, mdVSFrame, globalVars, blending) {
    const gridX1 = this.mesh_width + 1;
    const gridZ1 = this.mesh_height + 1;

    const varPool = presetEquationRunner.preset.globalPools.perVertex;

    // The standard warp reads only the ten lens parameters below. Only an
    // EEL pixel function can read the frame globals and the shared qs.
    if (presetEquationRunner.runVertEQs) {
      Utils.setWasm(varPool, globalVars, presetEquationRunner.globalKeys);
      Utils.setWasm(
        varPool,
        presetEquationRunner.mdVSQAfterFrame,
        presetEquationRunner.qs
      );
    }

    varPool.zoom.value = mdVSFrame.zoom;
    varPool.zoomexp.value = mdVSFrame.zoomexp;
    varPool.rot.value = mdVSFrame.rot;
    varPool.warp.value = mdVSFrame.warp;
    varPool.cx.value = mdVSFrame.cx;
    varPool.cy.value = mdVSFrame.cy;
    varPool.dx.value = mdVSFrame.dx;
    varPool.dy.value = mdVSFrame.dy;
    varPool.sx.value = mdVSFrame.sx;
    varPool.sy.value = mdVSFrame.sy;

    presetEquationRunner.preset.pixel_eqs_wasm(
      presetEquationRunner.runVertEQs,
      this.mesh_width,
      this.mesh_height,
      this.time,
      mdVSFrame.warpanimspeed,
      mdVSFrame.warpscale,
      this.aspectx,
      this.aspecty
    );

    if (!blending) {
      this.warpUVs = presetEquationRunner.preset.pixel_eqs_get_array();
      this.warpColor.fill(1);
    } else {
      const newWarpUVs = presetEquationRunner.preset.pixel_eqs_get_array();

      let offset = 0;
      let offsetColor = 0;
      for (let iz = 0; iz < gridZ1; iz++) {
        for (let ix = 0; ix < gridX1; ix++) {
          const u = newWarpUVs[offset];
          const v = newWarpUVs[offset + 1];

          let mix2 =
            this.blendPattern.vertInfoA[offset / 2] * this.blendProgress +
            this.blendPattern.vertInfoC[offset / 2];
          mix2 = Utils.clamp(mix2, 0, 1);

          this.warpUVs[offset] = this.warpUVs[offset] * mix2 + u * (1 - mix2);
          this.warpUVs[offset + 1] =
            this.warpUVs[offset + 1] * mix2 + v * (1 - mix2);

          this.warpColor[offsetColor + 0] = 1;
          this.warpColor[offsetColor + 1] = 1;
          this.warpColor[offsetColor + 2] = 1;
          this.warpColor[offsetColor + 3] = mix2;

          offset += 2;
          offsetColor += 4;
        }
      }
    }
  }

  static mixFrameEquations(blendProgress, mdVSFrame, mdVSFramePrev) {
    const mix = 0.5 - 0.5 * Math.cos(blendProgress * Math.PI);
    const mix2 = 1 - mix;
    const snapPoint = 0.5;

    const mixedFrame = Utils.cloneVars(mdVSFrame);

    mixedFrame.decay = mix * mdVSFrame.decay + mix2 * mdVSFramePrev.decay;
    mixedFrame.wave_a = mix * mdVSFrame.wave_a + mix2 * mdVSFramePrev.wave_a;
    mixedFrame.wave_r = mix * mdVSFrame.wave_r + mix2 * mdVSFramePrev.wave_r;
    mixedFrame.wave_g = mix * mdVSFrame.wave_g + mix2 * mdVSFramePrev.wave_g;
    mixedFrame.wave_b = mix * mdVSFrame.wave_b + mix2 * mdVSFramePrev.wave_b;
    mixedFrame.wave_x = mix * mdVSFrame.wave_x + mix2 * mdVSFramePrev.wave_x;
    mixedFrame.wave_y = mix * mdVSFrame.wave_y + mix2 * mdVSFramePrev.wave_y;
    mixedFrame.wave_mystery =
      mix * mdVSFrame.wave_mystery + mix2 * mdVSFramePrev.wave_mystery;
    mixedFrame.ob_size = mix * mdVSFrame.ob_size + mix2 * mdVSFramePrev.ob_size;
    mixedFrame.ob_r = mix * mdVSFrame.ob_r + mix2 * mdVSFramePrev.ob_r;
    mixedFrame.ob_g = mix * mdVSFrame.ob_g + mix2 * mdVSFramePrev.ob_g;
    mixedFrame.ob_b = mix * mdVSFrame.ob_b + mix2 * mdVSFramePrev.ob_b;
    mixedFrame.ob_a = mix * mdVSFrame.ob_a + mix2 * mdVSFramePrev.ob_a;
    mixedFrame.ib_size = mix * mdVSFrame.ib_size + mix2 * mdVSFramePrev.ib_size;
    mixedFrame.ib_r = mix * mdVSFrame.ib_r + mix2 * mdVSFramePrev.ib_r;
    mixedFrame.ib_g = mix * mdVSFrame.ib_g + mix2 * mdVSFramePrev.ib_g;
    mixedFrame.ib_b = mix * mdVSFrame.ib_b + mix2 * mdVSFramePrev.ib_b;
    mixedFrame.ib_a = mix * mdVSFrame.ib_a + mix2 * mdVSFramePrev.ib_a;
    mixedFrame.mv_x = mix * mdVSFrame.mv_x + mix2 * mdVSFramePrev.mv_x;
    mixedFrame.mv_y = mix * mdVSFrame.mv_y + mix2 * mdVSFramePrev.mv_y;
    mixedFrame.mv_dx = mix * mdVSFrame.mv_dx + mix2 * mdVSFramePrev.mv_dx;
    mixedFrame.mv_dy = mix * mdVSFrame.mv_dy + mix2 * mdVSFramePrev.mv_dy;
    mixedFrame.mv_l = mix * mdVSFrame.mv_l + mix2 * mdVSFramePrev.mv_l;
    mixedFrame.mv_r = mix * mdVSFrame.mv_r + mix2 * mdVSFramePrev.mv_r;
    mixedFrame.mv_g = mix * mdVSFrame.mv_g + mix2 * mdVSFramePrev.mv_g;
    mixedFrame.mv_b = mix * mdVSFrame.mv_b + mix2 * mdVSFramePrev.mv_b;
    mixedFrame.mv_a = mix * mdVSFrame.mv_a + mix2 * mdVSFramePrev.mv_a;
    mixedFrame.echo_zoom =
      mix * mdVSFrame.echo_zoom + mix2 * mdVSFramePrev.echo_zoom;
    mixedFrame.echo_alpha =
      mix * mdVSFrame.echo_alpha + mix2 * mdVSFramePrev.echo_alpha;
    mixedFrame.echo_orient =
      mix * mdVSFrame.echo_orient + mix2 * mdVSFramePrev.echo_orient;
    mixedFrame.wave_dots =
      mix < snapPoint ? mdVSFramePrev.wave_dots : mdVSFrame.wave_dots;
    mixedFrame.wave_thick =
      mix < snapPoint ? mdVSFramePrev.wave_thick : mdVSFrame.wave_thick;
    mixedFrame.additivewave =
      mix < snapPoint ? mdVSFramePrev.additivewave : mdVSFrame.additivewave;
    mixedFrame.wave_brighten =
      mix < snapPoint ? mdVSFramePrev.wave_brighten : mdVSFrame.wave_brighten;
    mixedFrame.darken_center =
      mix < snapPoint ? mdVSFramePrev.darken_center : mdVSFrame.darken_center;
    mixedFrame.gammaadj =
      mix < snapPoint ? mdVSFramePrev.gammaadj : mdVSFrame.gammaadj;
    mixedFrame.wrap = mix < snapPoint ? mdVSFramePrev.wrap : mdVSFrame.wrap;
    mixedFrame.invert =
      mix < snapPoint ? mdVSFramePrev.invert : mdVSFrame.invert;
    mixedFrame.brighten =
      mix < snapPoint ? mdVSFramePrev.brighten : mdVSFrame.brighten;
    mixedFrame.darken =
      mix < snapPoint ? mdVSFramePrev.darken : mdVSFrame.darken;
    mixedFrame.solarize =
      mix < snapPoint ? mdVSFramePrev.solarize : mdVSFrame.solarize;
    mixedFrame.b1n = mix * mdVSFrame.b1n + mix2 * mdVSFramePrev.b1n;
    mixedFrame.b2n = mix * mdVSFrame.b2n + mix2 * mdVSFramePrev.b2n;
    mixedFrame.b3n = mix * mdVSFrame.b3n + mix2 * mdVSFramePrev.b3n;
    mixedFrame.b1x = mix * mdVSFrame.b1x + mix2 * mdVSFramePrev.b1x;
    mixedFrame.b2x = mix * mdVSFrame.b2x + mix2 * mdVSFramePrev.b2x;
    mixedFrame.b3x = mix * mdVSFrame.b3x + mix2 * mdVSFramePrev.b3x;
    mixedFrame.b1ed = mix * mdVSFrame.b1ed + mix2 * mdVSFramePrev.b1ed;

    return mixedFrame;
  }

  /**
   * The value ranges the three blur levels are stored in. A range narrower than 0.1 is widened
   * around its middle, so that the blur passes never divide by zero.
   * @param {object} mdVSFrame
   * @param {boolean} upstreamDefects Keeps the upstream behaviour, which collapses a narrow
   *   range to a single value (MilkDrop's GetSafeBlurMinMax has the same slip).
   */
  static getBlurValues(mdVSFrame, upstreamDefects) {
    let blurMin1 = mdVSFrame.b1n;
    let blurMin2 = mdVSFrame.b2n;
    let blurMin3 = mdVSFrame.b3n;
    let blurMax1 = mdVSFrame.b1x;
    let blurMax2 = mdVSFrame.b2x;
    let blurMax3 = mdVSFrame.b3x;

    const fMinDist = 0.1;
    const upper = upstreamDefects ? -fMinDist * 0.5 : fMinDist * 0.5;
    if (blurMax1 - blurMin1 < fMinDist) {
      const avg = (blurMin1 + blurMax1) * 0.5;
      blurMin1 = avg - fMinDist * 0.5;
      blurMax1 = avg + upper;
    }
    blurMax2 = Math.min(blurMax1, blurMax2);
    blurMin2 = Math.max(blurMin1, blurMin2);
    if (blurMax2 - blurMin2 < fMinDist) {
      const avg = (blurMin2 + blurMax2) * 0.5;
      blurMin2 = avg - fMinDist * 0.5;
      blurMax2 = avg + upper;
    }
    blurMax3 = Math.min(blurMax2, blurMax3);
    blurMin3 = Math.max(blurMin2, blurMin3);
    if (blurMax3 - blurMin3 < fMinDist) {
      const avg = (blurMin3 + blurMax3) * 0.5;
      blurMin3 = avg - fMinDist * 0.5;
      blurMax3 = avg + upper;
    }

    return {
      blurMins: [blurMin1, blurMin2, blurMin3],
      blurMaxs: [blurMax1, blurMax2, blurMax3],
    };
  }

  bindFrambufferAndSetViewport(fb, width, height) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fb);
    this.gl.viewport(0, 0, width, height);
  }

  /**
   * One simulation step. The host has already put this step's audio into the AudioProcessor.
   * @param {number} dtSeconds How far the engine clock advances.
   * @param {number} fps The rate presets are told they run at, and the rate the audio level
   *   smoothing is converted to.
   * @param {number} motionScale Reference steps this step covers. 1 runs the frame exactly as
   *   MilkDrop does. Any other value is native motion: mesh displacement, decay and the
   *   opacity of everything drawn into the feedback image are scaled to it.
   */
  tick(dtSeconds, fps, motionScale = 1) {
    if (this.pendingPreset) {
      this.commitPendingPreset();
    }
    if (motionScale !== this.motionScale) {
      this.setMotionScale(motionScale);
    }

    this.fps = fps;
    this.time += dtSeconds;

    if (this.blending) {
      this.blendProgress =
        (this.time - this.blendStartTime) / this.blendDuration;
      if (this.blendProgress > 1.0) {
        this.blending = false;
      }
    }

    this.frameNum += 1;

    this.audioLevels.updateAudioLevels(this.fps, this.frameNum);

    const globalVars = this.getGlobalVars();
    const prevGlobalVars = Object.assign({}, globalVars);

    const mdVSFrame = this.presetEquationRunner.runFrameEquations(globalVars);

    this.runPixelEquations(
      this.presetEquationRunner,
      mdVSFrame,
      globalVars,
      false
    );

    let mdVSFrameMixed;
    let prevMDVSFrame = null;
    if (this.blending) {
      prevMDVSFrame = this.prevPresetEquationRunner.runFrameEquations(
        prevGlobalVars
      );
      this.runPixelEquations(
        this.prevPresetEquationRunner,
        prevMDVSFrame,
        prevGlobalVars,
        true
      );

      mdVSFrameMixed = Renderer.mixFrameEquations(
        this.blendProgress,
        mdVSFrame,
        prevMDVSFrame
      );
    } else {
      mdVSFrameMixed = mdVSFrame;
    }

    const swapTexture = this.targetTexture;
    this.targetTexture = this.prevTexture;
    this.prevTexture = swapTexture;

    const swapFrameBuffer = this.targetFrameBuffer;
    this.targetFrameBuffer = this.prevFrameBuffer;
    this.prevFrameBuffer = swapFrameBuffer;

    // The warp pass samples the previous image through its mip levels. They were made at the
    // end of its tick, unless the upstream order is kept or the image was just resampled.
    if (!this.targetMipsFresh) {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.prevTexture);
      this.gl.generateMipmap(this.gl.TEXTURE_2D);
    }
    this.targetMipsFresh = false;

    this.bindFrambufferAndSetViewport(
      this.targetFrameBuffer,
      this.texsizeX,
      this.texsizeY
    );

    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.gl.enable(this.gl.BLEND);
    this.gl.blendEquation(this.gl.FUNC_ADD);
    this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);

    const { blurMins, blurMaxs } = Renderer.getBlurValues(
      mdVSFrameMixed,
      this.defects.blurRange
    );

    // Native motion moves the picture by the share of a reference step this step covers. The
    // motion vectors below still show the full step.
    let warpUVs = this.warpUVs;
    if (motionScale !== 1) {
      if (this.scaledWarpUVs.length !== warpUVs.length) {
        this.scaledWarpUVs = new Float32Array(warpUVs.length);
      }
      scaleMeshMotion(
        warpUVs,
        this.scaledWarpUVs,
        this.mesh_width,
        this.mesh_height,
        motionScale
      );
      warpUVs = this.scaledWarpUVs;
    }
    const withScaledDecay = (frame) =>
      motionScale === 1
        ? frame
        : Object.assign({}, frame, {
            decay: scaleDecay(frame.decay, motionScale),
          });

    if (!this.blending) {
      this.warpShader.renderQuadTexture(
        false,
        this.prevTexture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        blurMins,
        blurMaxs,
        withScaledDecay(mdVSFrame),
        this.presetEquationRunner.mdVSQAfterFrame,
        warpUVs,
        this.warpColor,
        this.randomVec4()
      );
    } else {
      this.prevWarpShader.renderQuadTexture(
        false,
        this.prevTexture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        blurMins,
        blurMaxs,
        withScaledDecay(prevMDVSFrame),
        this.prevPresetEquationRunner.mdVSQAfterFrame,
        warpUVs,
        this.warpColor,
        this.randomVec4()
      );

      this.warpShader.renderQuadTexture(
        true,
        this.prevTexture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        blurMins,
        blurMaxs,
        withScaledDecay(mdVSFrameMixed),
        this.presetEquationRunner.mdVSQAfterFrame,
        warpUVs,
        this.warpColor,
        this.randomVec4()
      );
    }

    // While two presets blend, the outgoing one may still sample a blur level the new one
    // does not use.
    const numBlurPasses =
      this.blending && !this.defects.blendBlur
        ? Math.max(this.numBlurPasses, this.prevNumBlurPasses)
        : this.numBlurPasses;

    if (numBlurPasses > 0) {
      this.drawBlurLevels(numBlurPasses, mdVSFrame, blurMins, blurMaxs);

      // rebind target texture framebuffer
      this.bindFrambufferAndSetViewport(
        this.targetFrameBuffer,
        this.texsizeX,
        this.texsizeY
      );
    }

    this.motionVectors.drawMotionVectors(mdVSFrameMixed, this.warpUVs);

    this.customShapes.forEach((shape, i) => {
      shape.drawCustomShape(
        this.blending ? this.blendProgress : 1,
        globalVars,
        this.presetEquationRunner,
        this.preset.shapes[i],
        this.prevTexture
      );
    });

    this.customWaveforms.forEach((waveform, i) => {
      waveform.drawCustomWaveform(
        this.blending ? this.blendProgress : 1,
        this.audio.timeArrayL,
        this.audio.timeArrayR,
        this.audio.freqArrayL,
        this.audio.freqArrayR,
        globalVars,
        this.presetEquationRunner,
        this.preset.waves[i]
      );
    });

    if (this.blending) {
      this.prevCustomShapes.forEach((shape, i) => {
        shape.drawCustomShape(
          1.0 - this.blendProgress,
          prevGlobalVars,
          this.prevPresetEquationRunner,
          this.prevPreset.shapes[i],
          this.prevTexture
        );
      });

      this.prevCustomWaveforms.forEach((waveform, i) => {
        waveform.drawCustomWaveform(
          1.0 - this.blendProgress,
          this.audio.timeArrayL,
          this.audio.timeArrayR,
          this.audio.freqArrayL,
          this.audio.freqArrayR,
          prevGlobalVars,
          this.prevPresetEquationRunner,
          this.prevPreset.waves[i]
        );
      });
    }

    this.basicWaveform.drawBasicWaveform(
      this.blending,
      this.blendProgress,
      this.audio.timeArrayL,
      this.audio.timeArrayR,
      mdVSFrameMixed
    );

    this.darkenCenter.drawDarkenCenter(mdVSFrameMixed);

    const outerColor = [
      mdVSFrameMixed.ob_r,
      mdVSFrameMixed.ob_g,
      mdVSFrameMixed.ob_b,
      scaleOpacity(mdVSFrameMixed.ob_a, motionScale, false),
    ];
    this.outerBorder.drawBorder(outerColor, mdVSFrameMixed.ob_size, 0);

    const innerColor = [
      mdVSFrameMixed.ib_r,
      mdVSFrameMixed.ib_g,
      mdVSFrameMixed.ib_b,
      scaleOpacity(mdVSFrameMixed.ib_a, motionScale, false),
    ];
    this.innerBorder.drawBorder(
      innerColor,
      mdVSFrameMixed.ib_size,
      mdVSFrameMixed.ob_size
    );

    // Additive draws may have left values above 1 in a floating-point image.
    this.feedbackClamp.finish();

    // The composite pass and the next warp pass read this image through its mip levels.
    // Upstream makes them one tick later, so its composite pass sees levels that are two ticks
    // old wherever a composite shader shrinks the picture.
    if (!this.defects.staleMips) {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.targetTexture);
      this.gl.generateMipmap(this.gl.TEXTURE_2D);
      this.targetMipsFresh = true;
    }

    if (this.interpolationEnabled) {
      this.interpolation.setMesh(
        this.warpShader.vertices,
        this.warpShader.indices,
        warpUVs
      );
      this.interpolationReady = true;
    }

    // Everything the presentation needs, held until the next tick. The composite shaders get
    // their rand_frame here so that it does not change between presentations of one tick.
    this.tickState = {
      blending: this.blending,
      mdVSFrame,
      mdVSFrameMixed,
      prevMDVSFrame,
      qs: this.presetEquationRunner.mdVSQAfterFrame,
      prevQs: this.prevPresetEquationRunner.mdVSQAfterFrame,
      blurMins,
      blurMaxs,
      warpColor: this.warpColor,
      prevCompRandFrame: this.blending ? this.randomVec4() : null,
      compRandFrame: this.randomVec4(),
      time: this.time,
      stepSeconds: dtSeconds,
      // The mesh only describes the motion of one preset's picture.
      followFlow: this.flowInterpolation && !this.blending,
      wrap: mdVSFrameMixed.wrap !== 0,
    };
  }

  drawBlurLevels(passes, frame, mins, maxs) {
    this.blurShader1.renderBlurTexture(this.targetTexture, frame, mins, maxs);
    if (passes > 1) {
      this.blurShader2.renderBlurTexture(this.blurTexture1, frame, mins, maxs);
    }
    if (passes > 2) {
      this.blurShader3.renderBlurTexture(this.blurTexture2, frame, mins, maxs);
    }
  }

  /** Before the first tick, smooth motion shows the seed without the old composite. */
  present() {
    const state = this.tickState;
    if (!state) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.targetFrameBuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(
        0, this.texsizeY, this.texsizeX, 0,
        0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.LINEAR
      );
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      return;
    }
    this.composite(this.targetTexture, state.time);
  }

  /**
   * Smooth motion: presents the moment `phase` of the way from the tick before the last (0) to
   * the last tick (1). The in-between image is built from the two feedback images and the
   * last tick's warp mesh, then composited with the composite state of the last tick and the
   * time of the presented moment. Phase 1 is the last tick itself, exactly as present() shows
   * it. Needs setInterpolation(true); until a tick has run since, it presents the last tick.
   */
  presentInterpolated(phase) {
    const state = this.tickState;
    if (!state || !this.interpolationReady || !(phase < 1)) {
      this.present();
      return;
    }

    if (!this.interpTexture) {
      this.setupInterpolationTarget();
    }
    this.bindFrambufferAndSetViewport(
      this.interpFrameBuffer,
      this.texsizeX,
      this.texsizeY
    );
    this.interpolation.render(
      this.prevTexture,
      this.targetTexture,
      Math.max(0, phase),
      state.followFlow,
      state.wrap
    );
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.interpTexture);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);

    this.composite(
      this.interpTexture,
      state.time - (1 - Math.max(0, phase)) * state.stepSeconds
    );
  }

  /**
   * Composite pass.
   * @param {WebGLTexture} texture The image the composite shader reads as sampler_main.
   * @param {number} time The moment being presented, in seconds of engine time.
   */
  composite(texture, time) {
    const state = this.tickState;
    const ditherStep = this.defects.noDither ? 0 : DITHER_STEP;

    if (this.outputFXAA) {
      this.bindFrambufferAndSetViewport(
        this.compFrameBuffer,
        this.width,
        this.height
      );
    } else {
      this.bindFrambufferAndSetViewport(null, this.width, this.height);
    }

    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.gl.enable(this.gl.BLEND);
    this.gl.blendEquation(this.gl.FUNC_ADD);
    this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);

    // The pass that writes the canvas dithers; with anti-aliasing that is the FXAA pass.
    const compDither = this.outputFXAA ? 0 : ditherStep;

    if (!state.blending) {
      this.compShader.renderQuadTexture(
        false,
        texture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        state.blurMins,
        state.blurMaxs,
        state.mdVSFrame,
        state.qs,
        state.warpColor,
        state.compRandFrame,
        time,
        compDither
      );
    } else {
      this.prevCompShader.renderQuadTexture(
        false,
        texture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        state.blurMins,
        state.blurMaxs,
        state.prevMDVSFrame,
        state.prevQs,
        state.warpColor,
        state.prevCompRandFrame,
        time,
        compDither
      );

      this.compShader.renderQuadTexture(
        true,
        texture,
        this.blurTexture1,
        this.blurTexture2,
        this.blurTexture3,
        state.blurMins,
        state.blurMaxs,
        state.mdVSFrameMixed,
        state.qs,
        state.warpColor,
        state.compRandFrame,
        time,
        compDither
      );
    }

    if (this.outputFXAA) {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.compTexture);
      this.gl.generateMipmap(this.gl.TEXTURE_2D);

      this.bindFrambufferAndSetViewport(null, this.width, this.height);
      this.outputShader.renderQuadTexture(
        this.compTexture,
        this.width,
        this.height,
        ditherStep
      );
    }
  }

  /**
   * Diagnostics: the feedback image of the last tick as floats, r, g, b, a per pixel, bottom
   * row first. An 8-bit image is returned as value / 255.
   * @returns {{ width: number, height: number, pixels: Float32Array }}
   */
  readFeedback() {
    const gl = this.gl;
    const width = this.texsizeX;
    const height = this.texsizeY;
    const pixels = new Float32Array(width * height * 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFrameBuffer);
    if (this.precision === "float16") {
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
    } else {
      const bytes = new Uint8Array(pixels.length);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      for (let i = 0; i < bytes.length; i++) {
        pixels[i] = bytes[i] / 255;
      }
    }
    return { width, height, pixels };
  }

  /** Deletes every GL object the renderer created. The renderer must not be used afterwards. */
  dispose() {
    const gl = this.gl;

    this.cancelPresetLoad();
    this.discardPendingPreset();
    this.tickState = null;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(this.prevFrameBuffer);
    gl.deleteFramebuffer(this.targetFrameBuffer);
    gl.deleteTexture(this.prevTexture);
    gl.deleteTexture(this.targetTexture);
    if (this.compTexture) {
      gl.deleteFramebuffer(this.compFrameBuffer);
      gl.deleteTexture(this.compTexture);
    }
    if (this.interpTexture) {
      gl.deleteFramebuffer(this.interpFrameBuffer);
      gl.deleteTexture(this.interpTexture);
    }

    this.noise.dispose();
    this.image.dispose();
    this.warpShader.dispose();
    this.compShader.dispose();
    this.prevWarpShader.dispose();
    this.prevCompShader.dispose();
    this.outputShader.dispose();
    this.blurShader1.dispose();
    this.blurShader2.dispose();
    this.blurShader3.dispose();
    this.basicWaveform.dispose();
    this.customWaveforms.forEach((wave) => wave.dispose());
    this.customShapes.forEach((shape) => shape.dispose());
    this.prevCustomWaveforms.forEach((wave) => wave.dispose());
    this.prevCustomShapes.forEach((shape) => shape.dispose());
    this.darkenCenter.dispose();
    this.innerBorder.dispose();
    this.outerBorder.dispose();
    this.motionVectors.dispose();
    this.resampleShader.dispose();
    this.interpolation.dispose();
    this.feedbackClamp.dispose();
    this.wideLines.dispose();
  }
}
