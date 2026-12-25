// .milk text -> butterchurn 3 raw-EEL preset plus the facts the engine needs about it.
// Pure JavaScript and WebAssembly: no compiler, no native addon, no network.
import presetUtils from 'milkdrop-preset-utils';
import { shimEel } from './eel-shim.mjs';
import { textureNameOf } from './preset-keys.mjs';
import { convertShader, readsMeshUv } from './shader-convert.mjs';

const PRESET_SECTION = '[preset00]';

/** Values MilkDrop could not parse come out of the INI split as NaN; leaving them out lets the engine default apply. */
function finiteValues(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => Number.isFinite(value)));
}

function splitPreset(text) {
  if (typeof text !== 'string' || !text.includes(PRESET_SECTION)) throw new Error(`Not a MilkDrop preset: the ${PRESET_SECTION} section is missing.`);
  try {
    return presetUtils.splitPreset(text);
  } catch (error) {
    throw new Error(`The preset could not be read: ${error.message}`);
  }
}

/**
 * Converts the text of a .milk file (decoded as latin1) into a MilkPresetBody.
 * Throws an Error with a short message when the preset or one of its shaders cannot be converted.
 * @param {string} text
 * @param {{ textureSizes?: Record<string, readonly [number, number]> }} [options]
 */
export async function convertMilk(text, options = {}) {
  const parts = splitPreset(text);
  const textureSizes = options.textureSizes ?? {};
  const warp = await convertShader(parts.warp, 'warp', textureSizes);
  const comp = await convertShader(parts.comp, 'comp', textureSizes);

  const preset = {
    version: parts.presetVersion,
    baseVals: finiteValues(parts.baseVals),
    init_eqs_eel: shimEel(parts.presetInit.trim()),
    frame_eqs_eel: shimEel(parts.perFrame.trim()),
    pixel_eqs_eel: shimEel(parts.perVertex.trim()),
    shapes: parts.shapes.map((shape) => ({
      baseVals: finiteValues(shape.baseVals),
      init_eqs_eel: shimEel(shape.init_eqs_str),
      frame_eqs_eel: shimEel(shape.frame_eqs_str),
    })),
    waves: parts.waves.map((wave) => ({
      baseVals: finiteValues(wave.baseVals),
      init_eqs_eel: shimEel(wave.init_eqs_str),
      frame_eqs_eel: shimEel(wave.frame_eqs_str),
      point_eqs_eel: shimEel(wave.point_eqs_str),
    })),
    warp: warp.glsl,
    comp: comp.glsl,
  };
  const hasWarpShader = warp.glsl !== '';
  return {
    preset,
    flags: {
      hasWarpShader,
      hasCompShader: comp.glsl !== '',
      warpIgnoresMeshUv: hasWarpShader && !readsMeshUv(parts.warp),
    },
    textures: [...new Set([...warp.samplers, ...comp.samplers].map(textureNameOf))].sort(),
  };
}
