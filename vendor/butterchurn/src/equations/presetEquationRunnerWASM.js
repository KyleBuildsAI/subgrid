import Utils from "../utils";
import { LOOPS_AT_INIT, LOOPS_PER_TICK } from "./loopBudget";

export default class PresetEquationRunnerWASM {
  /**
   * Runs the preset's init code once. Throws when that code traps; the caller must not have
   * switched to the preset yet.
   * @param {object} preset A preset prepared by PresetCompiler.
   * @param {object} globalVars
   * @param {object} opts Mesh and texture sizes.
   * @param {{ random: () => number }} rng
   */
  constructor(preset, globalVars, opts, rng) {
    this.rng = rng;
    this.preset = preset;

    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

    this.qs = Utils.range(1, 33).map((x) => `q${x}`);
    this.ts = Utils.range(1, 9).map((x) => `t${x}`);

    this.globalKeys = [
      "frame",
      "time",
      "fps",
      "bass",
      "bass_att",
      "mid",
      "mid_att",
      "treb",
      "treb_att",
      "meshx",
      "meshy",
      "aspectx",
      "aspecty",
      "pixelsx",
      "pixelsy",
    ];

    this.frameKeys = [
      "decay",
      "wave_a",
      "wave_r",
      "wave_g",
      "wave_b",
      "wave_x",
      "wave_y",
      "wave_scale",
      "wave_smoothing",
      "wave_mode",
      "old_wave_mode",
      "wave_mystery",
      "ob_size",
      "ob_r",
      "ob_g",
      "ob_b",
      "ob_a",
      "ib_size",
      "ib_r",
      "ib_g",
      "ib_b",
      "ib_a",
      "mv_x",
      "mv_y",
      "mv_dx",
      "mv_dy",
      "mv_l",
      "mv_r",
      "mv_g",
      "mv_b",
      "mv_a",
      "echo_zoom",
      "echo_alpha",
      "echo_orient",
      "wave_dots",
      "wave_thick",
      "additivewave",
      "wave_brighten",
      "modwavealphabyvolume",
      "modwavealphastart",
      "modwavealphaend",
      "darken_center",
      "gammaadj",
      "warp",
      "warpanimspeed",
      "warpscale",
      "zoom",
      "zoomexp",
      "rot",
      "cx",
      "cy",
      "dx",
      "dy",
      "sx",
      "sy",
      "fshader",
      "wrap",
      "invert",
      "brighten",
      "darken",
      "solarize",
      "bmotionvectorson",
      "b1n",
      "b2n",
      "b3n",
      "b1x",
      "b2x",
      "b3x",
      "b1ed",
    ];

    this.waveFrameKeys = [
      "samples",
      "sep",
      "scaling",
      "spectrum",
      "smoothing",
      "r",
      "g",
      "b",
      "a",
    ];

    this.waveFrameInputKeys = ["samples", "r", "g", "b", "a"];
    this.resultKeys = [...this.frameKeys, ...this.globalKeys];

    this.initializeEquations(globalVars);
  }

  getQVars(pool) {
    return Utils.pickWasm(this.preset.globalPools[pool], this.qs);
  }

  getTVars(pool) {
    return Utils.pickWasm(this.preset.globalPools[pool], this.ts);
  }

  initializeEquations(globalVars) {
    this.runVertEQs = !!this.preset.pixel_eqs;

    this.mdVSQAfterFrame = null;

    const mdVSBase = {
      frame: globalVars.frame,
      time: globalVars.time,
      fps: globalVars.fps,
      bass: globalVars.bass,
      bass_att: globalVars.bass_att,
      mid: globalVars.mid,
      mid_att: globalVars.mid_att,
      treb: globalVars.treb,
      treb_att: globalVars.treb_att,
      meshx: this.mesh_width,
      meshy: this.mesh_height,
      aspectx: this.invAspectx,
      aspecty: this.invAspecty,
      pixelsx: this.texsizeX,
      pixelsy: this.texsizeY,
    };

    // The compiler already initialized every base global. Only the blank preset
    // gets a second runner, which needs the original values restored.
    const framePool = this.preset.globalPools.perFrame;
    const base = this.preset.baseVals;
    const reused = this.preset.initialized;
    this.preset.initialized = true;
    if (reused) Utils.setWasm(framePool, base, Object.keys(base));
    Utils.setWasm(framePool, mdVSBase, this.globalKeys);

    this.rand_start = new Float32Array([
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
    ]);
    this.rand_preset = new Float32Array([
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
      this.rng.random(),
    ]);

    this.preset.loopBudget.value = LOOPS_AT_INIT;
    this.preset.init_eqs();

    // Bind these once. Neither the destination handles nor the reset values
    // change over the lifetime of this runner.
    const resetKeys = [...this.frameKeys, ...this.qs];
    this.resetGlobals = resetKeys.map((key) => framePool[key]);
    this.resetValues = resetKeys.map((key, index) =>
      index < this.frameKeys.length ? base[key] : framePool[key].value
    );

    this.preset.frame_eqs();

    this.mdVSQAfterFrame = this.getQVars("perFrame");

    this.mdVSTWaveInits = [];
    if (this.preset.waves && this.preset.waves.length > 0) {
      for (let i = 0; i < this.preset.waves.length; i++) {
        const wave = this.preset.waves[i];
        const baseVals = wave.baseVals;
        if (baseVals.enabled !== 0) {
          const pool = this.preset.globalPools[`wavePerFrame${i}`];
          if (reused) Utils.setWasm(pool, baseVals, Object.keys(baseVals));
          if (wave.init_eqs_eel) {
            wave.init_eqs();
            Utils.setWasm(pool, baseVals, Object.keys(baseVals));
          }
          this.mdVSTWaveInits.push(this.getTVars(`wavePerFrame${i}`));
        } else {
          this.mdVSTWaveInits.push({});
        }
      }
    }

    this.mdVSTShapeInits = [];
    if (this.preset.shapes && this.preset.shapes.length > 0) {
      for (let i = 0; i < this.preset.shapes.length; i++) {
        const shape = this.preset.shapes[i];
        const baseVals = shape.baseVals;
        if (baseVals.enabled !== 0) {
          const pool = this.preset.globalPools[`shapePerFrame${i}`];
          if (reused) Utils.setWasm(pool, baseVals, Object.keys(baseVals));
          if (shape.init_eqs_eel) {
            shape.init_eqs();
            Utils.setWasm(pool, baseVals, Object.keys(baseVals));
          }
          this.mdVSTShapeInits.push(this.getTVars(`shapePerFrame${i}`));
        } else {
          this.mdVSTShapeInits.push({});
        }
      }
    }
  }

  updatePreset(preset, globalVars) {
    this.preset = preset;
    this.initializeEquations(globalVars);
  }

  updateGlobals(opts) {
    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;
  }

  runFrameEquations(globalVars) {
    // Frame, vertex, wave and shape equations of one tick all follow this call.
    this.preset.loopBudget.value = LOOPS_PER_TICK;
    for (let i = 0; i < this.resetGlobals.length; i++) {
      this.resetGlobals[i].value = this.resetValues[i];
    }
    Utils.setWasm(
      this.preset.globalPools.perFrame,
      globalVars,
      this.globalKeys
    );

    this.preset.frame_eqs();
    this.preset.save_qs();

    this.mdVSQAfterFrame = this.getQVars("perFrame");

    const mdVSFrame = Utils.pickWasm(this.preset.globalPools.perFrame, this.resultKeys);
    mdVSFrame.rand_preset = this.rand_preset;
    mdVSFrame.rand_start = this.rand_start;

    return mdVSFrame;
  }

  /* eslint-disable max-len */
  runWaveFrameEquations(waveIdx, globalVars) {
    const baseVals = this.preset.waves[waveIdx].baseVals;
    Utils.setWasm(
      this.preset.globalPools[`wavePerFrame${waveIdx}`],
      baseVals,
      this.waveFrameInputKeys
    );
    Utils.setWasm(
      this.preset.globalPools[`wavePerFrame${waveIdx}`],
      this.mdVSQAfterFrame,
      this.qs
    );
    Utils.setWasm(
      this.preset.globalPools[`wavePerFrame${waveIdx}`],
      this.mdVSTWaveInits[waveIdx],
      this.ts
    );
    Utils.setWasm(
      this.preset.globalPools[`wavePerFrame${waveIdx}`],
      globalVars,
      this.globalKeys
    );
    this.preset.waves[waveIdx].frame_eqs();
    return Utils.pickWasm(
      this.preset.globalPools[`wavePerFrame${waveIdx}`],
      this.waveFrameKeys
    );
  }
  /* eslint-enable max-len */
}
