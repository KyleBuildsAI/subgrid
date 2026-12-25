import { compileModule, shims } from "../../../eel-wasm/index.js";
import { instantiate } from "@assemblyscript/loader";
import Utils from "../utils";
import { LOOP_BUDGET_VAR, limitLoops } from "./loopBudget";
import { PRESET_FUNCTIONS_WASM_BASE64 } from "../assemblyscript/presetFunctions.wasm";

const SHAPE_COUNT = 4;
const WAVE_COUNT = 4;

// One worker per window, including across graphics resets. The first deck's blank
// preset starts it. No engine, equation globals or random state cross this boundary.
let worker = null;
let workerUnavailable = false;
let nextId = 0;
const jobs = new Map();

function compileBinary(source) {
  if (typeof Worker === "undefined" || workerUnavailable) return compileModule(source);
  if (!worker) {
    try {
      worker = new Worker(new URL("./equation.worker.js", import.meta.url), { type: "module" });
    } catch {
      // A host without module workers can run the same compiler locally.
      workerUnavailable = true;
      return compileModule(source);
    }
    worker.onmessage = ({ data: { id, binary, error } }) => {
      const job = jobs.get(id);
      if (!job) return;
      jobs.delete(id);
      if (binary) job.resolve(binary);
      else job.reject(new Error(error));
    };
    worker.onerror = (event) => {
      // Failure to start the worker says nothing about the submitted presets.
      event.preventDefault();
      worker.terminate();
      worker = null;
      workerUnavailable = true;
      for (const job of jobs.values()) job.resolve(null);
      jobs.clear();
    };
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    worker.postMessage({ id, source });
    jobs.set(id, { resolve, reject });
  }).then((binary) => binary ?? compileModule(source));
}

const BASE_VALS_DEFAULTS = {
  decay: 0.98,
  gammaadj: 2,
  echo_zoom: 2,
  echo_alpha: 0,
  echo_orient: 0,
  red_blue: 0,
  brighten: 0,
  darken: 0,
  wrap: 1,
  darken_center: 0,
  solarize: 0,
  invert: 0,
  bmotionvectorson: 1,
  fshader: 0,
  b1n: 0,
  b2n: 0,
  b3n: 0,
  b1x: 1,
  b2x: 1,
  b3x: 1,
  b1ed: 0.25,
  wave_mode: 0,
  additivewave: 0,
  wave_dots: 0,
  wave_thick: 0,
  wave_a: 0.8,
  wave_scale: 1,
  wave_smoothing: 0.75,
  wave_mystery: 0,
  modwavealphabyvolume: 0,
  modwavealphastart: 0.75,
  modwavealphaend: 0.95,
  wave_r: 1,
  wave_g: 1,
  wave_b: 1,
  wave_x: 0.5,
  wave_y: 0.5,
  wave_brighten: 1,
  mv_x: 12,
  mv_y: 9,
  mv_dx: 0,
  mv_dy: 0,
  mv_l: 0.9,
  mv_r: 1,
  mv_g: 1,
  mv_b: 1,
  mv_a: 1,
  warpanimspeed: 1,
  warpscale: 1,
  zoomexp: 1,
  zoom: 1,
  rot: 0,
  cx: 0.5,
  cy: 0.5,
  dx: 0,
  dy: 0,
  warp: 1,
  sx: 1,
  sy: 1,
  ob_size: 0.01,
  ob_r: 0,
  ob_g: 0,
  ob_b: 0,
  ob_a: 0,
  ib_size: 0.01,
  ib_r: 0.25,
  ib_g: 0.25,
  ib_b: 0.25,
  ib_a: 0,
};

const SHAPE_BASE_VALS_DEFAULTS = {
  enabled: 0,
  sides: 4,
  additive: 0,
  thickoutline: 0,
  textured: 0,
  num_inst: 1,
  tex_zoom: 1,
  tex_ang: 0,
  x: 0.5,
  y: 0.5,
  rad: 0.1,
  ang: 0,
  r: 1,
  g: 0,
  b: 0,
  a: 1,
  r2: 0,
  g2: 1,
  b2: 0,
  a2: 0,
  border_r: 1,
  border_g: 1,
  border_b: 1,
  border_a: 0.1,
};

const WAVE_BASE_VALS_DEFAULTS = {
  enabled: 0,
  samples: 512,
  sep: 0,
  scaling: 1,
  smoothing: 0.5,
  r: 1,
  g: 1,
  b: 1,
  a: 1,
  spectrum: 0,
  usedots: 0,
  thick: 0,
  additive: 0,
};

const GLOBAL_VARS = [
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
  "rand_start",
  "rand_preset",
];

const PER_FRAME_VARS = ["old_wave_mode", ...GLOBAL_VARS];
const PER_PIXEL_VARS = [...GLOBAL_VARS, "x", "y", "rad", "ang"];
const SHAPE_VARS = [...GLOBAL_VARS, "instance"];
const WAVE_VARS = [...GLOBAL_VARS, "x", "y", "sample", "value1", "value2"];

const SHAPE_RESET_VARS = [
  "x",
  "y",
  "rad",
  "ang",
  "r",
  "g",
  "b",
  "a",
  "r2",
  "g2",
  "b2",
  "a2",
  "border_r",
  "border_g",
  "border_b",
  "border_a",
  "thickoutline",
  "textured",
  "tex_zoom",
  "tex_ang",
  "additive",
];

const Q_VARS = Utils.range(1, 33).map((x) => `q${x}`);
const T_VARS = Utils.range(1, 9).map((x) => `t${x}`);

const noop = () => {};
// eel-wasm exports nothing for a function whose code is empty.
const orNoop = (f) => f || noop;

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value : "";
}

// Override defaults, but only include variables in the default map.
function overrideDefaultVars(defaults, baseVals) {
  const combined = {};
  const given = isRecord(baseVals) ? baseVals : {};
  Object.keys(defaults).forEach((key) => {
    combined[key] = Object.prototype.hasOwnProperty.call(given, key)
      ? given[key]
      : defaults[key];
  });
  return combined;
}

function createGlobal(value) {
  return new WebAssembly.Global({ value: "f64", mutable: true }, value);
}

function createPool(defaults, baseVals, extraVars) {
  const pool = {};
  Object.keys(defaults).forEach((key) => {
    pool[key] = createGlobal(baseVals[key]);
  });
  extraVars.forEach((key) => {
    pool[key] = createGlobal(0);
  });
  return pool;
}

function createNamedGlobals(names) {
  const pool = {};
  names.forEach((key) => {
    pool[key] = createGlobal(0);
  });
  return pool;
}

function makeShapeResetPool(pool, idx, unused) {
  const resetPool = {};
  SHAPE_RESET_VARS.forEach((variable) => {
    // The helper always imports all four shapes. Disabled shapes never invoke it.
    resetPool[`${variable}_${idx}`] = pool ? pool[variable] : unused;
  });
  return resetPool;
}

function decodeBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizePreset(presetMap) {
  if (!isRecord(presetMap) || !isRecord(presetMap.baseVals)) {
    throw new Error("A preset must be an object with baseVals.");
  }

  // All mutable subobjects are replaced below. Do not serialize large shader strings twice.
  const preset = { ...presetMap };
  preset.baseVals = overrideDefaultVars(BASE_VALS_DEFAULTS, preset.baseVals);
  preset.init_eqs_eel = text(preset.init_eqs_eel);
  preset.frame_eqs_eel = text(preset.frame_eqs_eel);
  preset.pixel_eqs_eel = text(preset.pixel_eqs_eel);
  preset.warp = text(preset.warp);
  preset.comp = text(preset.comp);

  const shapes = Array.isArray(preset.shapes) ? preset.shapes : [];
  preset.shapes = Utils.range(SHAPE_COUNT).map((i) => {
    const shape = isRecord(shapes[i]) ? shapes[i] : {};
    return {
      baseVals: overrideDefaultVars(SHAPE_BASE_VALS_DEFAULTS, shape.baseVals),
      init_eqs_eel: text(shape.init_eqs_eel),
      frame_eqs_eel: text(shape.frame_eqs_eel),
    };
  });

  const waves = Array.isArray(preset.waves) ? preset.waves : [];
  preset.waves = Utils.range(WAVE_COUNT).map((i) => {
    const wave = isRecord(waves[i]) ? waves[i] : {};
    return {
      baseVals: overrideDefaultVars(WAVE_BASE_VALS_DEFAULTS, wave.baseVals),
      init_eqs_eel: text(wave.init_eqs_eel),
      frame_eqs_eel: text(wave.frame_eqs_eel),
      point_eqs_eel: text(wave.point_eqs_eel),
    };
  });

  return preset;
}

/**
 * Turns a converted preset (raw EEL equations, GLSL shaders) into one the renderer can run:
 * the equations become a WebAssembly module (eel-wasm), wired to the compiled AssemblyScript
 * helper that runs the per-vertex loop. Needs 'wasm-unsafe-eval' in the page's script-src and
 * nothing looser.
 */
export default class PresetCompiler {
  /** @param {{ random: () => number }} rng Source of the EEL rand() function. */
  constructor(rng) {
    this.shims = { ...shims, rand: (x) => rng.random() * x };
    this.presetFunctionsModule = null;
  }

  loadPresetFunctionsModule() {
    if (!this.presetFunctionsModule) {
      this.presetFunctionsModule = WebAssembly.compile(
        decodeBase64(PRESET_FUNCTIONS_WASM_BASE64)
      );
    }
    return this.presetFunctionsModule;
  }

  async compileEquations(pools, functions, eelVersion) {
    const poolVariables = {};
    Object.keys(pools).forEach((name) => {
      poolVariables[name] = new Set(Object.keys(pools[name]));
    });

    try {
      const binary = await compileBinary({
        pools: poolVariables,
        functions,
        eelVersion,
      });
      const module = await WebAssembly.compile(binary);
      return await WebAssembly.instantiate(module, {
        ...pools,
        shims: this.shims,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Preset equations did not compile: ${reason}`, {
        cause: error,
      });
    }
  }

  /**
   * @param {object} presetMap Converted preset: version, baseVals, *_eqs_eel, shapes, waves, warp, comp.
   * @returns {Promise<object>} The prepared preset. Rejects with an Error when the input is
   *   malformed or its equations do not compile.
   */
  async compile(presetMap) {
    const preset = normalizePreset(presetMap);

    const qVars = createNamedGlobals(Q_VARS);
    const tVars = createNamedGlobals(T_VARS);

    const pools = {
      perFrame: {
        ...qVars,
        ...createPool(BASE_VALS_DEFAULTS, preset.baseVals, PER_FRAME_VARS),
      },
      perVertex: {
        ...qVars,
        ...createPool(BASE_VALS_DEFAULTS, preset.baseVals, PER_PIXEL_VARS),
      },
    };

    const functions = {
      presetInit: { pool: "perFrame", code: preset.init_eqs_eel },
      perFrame: { pool: "perFrame", code: preset.frame_eqs_eel },
    };

    if (preset.pixel_eqs_eel !== "") {
      functions.perPixel = { pool: "perVertex", code: preset.pixel_eqs_eel };
    }

    preset.shapes.forEach((shape, i) => {
      if (shape.baseVals.enabled !== 0) {
        pools[`shapePerFrame${i}`] = {
          ...qVars,
          ...tVars,
          ...createPool(SHAPE_BASE_VALS_DEFAULTS, shape.baseVals, SHAPE_VARS),
        };
        functions[`shapes_${i}_init_eqs`] = {
          pool: `shapePerFrame${i}`,
          code: shape.init_eqs_eel,
        };
        functions[`shapes_${i}_frame_eqs`] = {
          pool: `shapePerFrame${i}`,
          code: shape.frame_eqs_eel,
        };
      }
    });

    preset.waves.forEach((wave, i) => {
      if (wave.baseVals.enabled !== 0) {
        pools[`wavePerFrame${i}`] = {
          ...qVars,
          ...tVars,
          ...createPool(WAVE_BASE_VALS_DEFAULTS, wave.baseVals, WAVE_VARS),
        };
        functions[`waves_${i}_init_eqs`] = {
          pool: `wavePerFrame${i}`,
          code: wave.init_eqs_eel,
        };
        functions[`waves_${i}_frame_eqs`] = {
          pool: `wavePerFrame${i}`,
          code: wave.frame_eqs_eel,
        };
        if (wave.point_eqs_eel !== "") {
          functions[`waves_${i}_point_eqs`] = {
            pool: `wavePerFrame${i}`,
            code: wave.point_eqs_eel,
          };
        }
      }
    });

    // One counter for every loop of the preset, whichever function it is in.
    const loopBudget = createGlobal(0);
    Object.values(pools).forEach((pool) => {
      pool[LOOP_BUDGET_VAR] = loopBudget;
    });
    Object.values(functions).forEach((entry) => {
      entry.code = limitLoops(entry.code);
    });

    const equations = await this.compileEquations(
      pools,
      functions,
      preset.version || 2
    );
    const eqs = equations.exports;

    const unused = createGlobal(0);
    const presetFunctions = await instantiate(
      await this.loadPresetFunctionsModule(),
      {
        pixelEqs: { perPixelEqs: orNoop(eqs.perPixel) },
        // For resetting pixel eq vars
        pixelVarPool: {
          warp: pools.perVertex.warp,
          zoom: pools.perVertex.zoom,
          zoomexp: pools.perVertex.zoomexp,
          cx: pools.perVertex.cx,
          cy: pools.perVertex.cy,
          sx: pools.perVertex.sx,
          sy: pools.perVertex.sy,
          dx: pools.perVertex.dx,
          dy: pools.perVertex.dy,
          rot: pools.perVertex.rot,
          x: pools.perVertex.x,
          y: pools.perVertex.y,
          ang: pools.perVertex.ang,
          rad: pools.perVertex.rad,
        },
        // For resetting qs/ts
        qVarPool: qVars,
        tVarPool: tVars,
        // For resetting shape vars
        shapePool0: makeShapeResetPool(pools.shapePerFrame0, 0, unused),
        shapePool1: makeShapeResetPool(pools.shapePerFrame1, 1, unused),
        shapePool2: makeShapeResetPool(pools.shapePerFrame2, 2, unused),
        shapePool3: makeShapeResetPool(pools.shapePerFrame3, 3, unused),
      }
    );
    const helpers = presetFunctions.exports;

    preset.globalPools = pools;
    preset.loopBudget = loopBudget;
    preset.init_eqs = orNoop(eqs.presetInit);
    preset.frame_eqs = orNoop(eqs.perFrame);
    preset.save_qs = helpers.saveQs;
    preset.restore_qs = helpers.restoreQs;
    preset.save_ts = helpers.saveTs;
    preset.restore_ts = helpers.restoreTs;
    if (eqs.perPixel) {
      preset.pixel_eqs = eqs.perPixel;
    }
    preset.pixel_eqs_initialize_array = (meshWidth, meshHeight) => {
      preset.pixel_eqs_array = helpers.createFloat32Array(
        (meshWidth + 1) * (meshHeight + 1) * 2
      );
    };
    preset.pixel_eqs_get_array = () =>
      helpers.__getFloat32ArrayView(preset.pixel_eqs_array);
    preset.pixel_eqs_wasm = (...args) =>
      helpers.runPixelEquations(preset.pixel_eqs_array, ...args);

    preset.shapes.forEach((shape, i) => {
      if (shape.baseVals.enabled !== 0) {
        shape.init_eqs = orNoop(eqs[`shapes_${i}_init_eqs`]);
        // Not wrapped: the shape renderer skips the per-instance work when there is no code.
        shape.frame_eqs = eqs[`shapes_${i}_frame_eqs`];
        shape.frame_eqs_save = () => helpers[`shape${i}_save`]();
        shape.frame_eqs_restore = () => helpers[`shape${i}_restore`]();
      }
    });

    preset.waves.forEach((wave, i) => {
      if (wave.baseVals.enabled !== 0) {
        wave.init_eqs = orNoop(eqs[`waves_${i}_init_eqs`]);
        wave.frame_eqs = orNoop(eqs[`waves_${i}_frame_eqs`]);
        // Not wrapped: the wave renderer skips the per-point call when there is no code.
        wave.point_eqs = eqs[`waves_${i}_point_eqs`];
      }
    });

    return preset;
  }
}
