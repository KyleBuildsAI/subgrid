// Ids and cache keys of presets. Kept free of the converter's dependencies so the shell's main
// thread can load it without paying for the shader parser.
import { createHash } from 'node:crypto';

/** Part of every cache key. Raise it whenever the converter's output for the same input changes. */
export const MILK_CONVERTER_VERSION = 1;

const ID_HASH_LENGTH = 16;
const SAMPLER_PREFIX = /^(?:fw|fc|pw|pc)_/;
/** texsize_* names the engine provides itself; they never depend on the texture folder. */
const ENGINE_TEXSIZE = /^(?:noise_lq|noise_mq|noise_hq|noise_lq_lite|noisevol_lq|noisevol_hq)$/;

function sha256(...chunks) {
  const hash = createHash('sha256');
  for (const chunk of chunks) hash.update(chunk, 'utf8');
  return hash.digest('hex');
}

/**
 * Texture a sampler name refers to: lower case, without the filter and wrap prefix (fw_, fc_, pw_, pc_).
 * @param {string} samplerName the part after `sampler_`
 */
export function textureNameOf(samplerName) {
  return samplerName.toLowerCase().replace(SAMPLER_PREFIX, '');
}

/**
 * Stable id of a library preset: 'lib:' plus a hash of its path relative to the preset folder.
 * Separators, letter case and Unicode composition do not change it.
 * @param {string} relativePath
 */
export function presetId(relativePath) {
  const normalised = relativePath.split(/[\\/]+/).filter(Boolean).join('/').normalize('NFC').toLowerCase();
  return `lib:${sha256(normalised).slice(0, ID_HASH_LENGTH)}`;
}

/** Names of the textures whose pixel size the preset bakes into its shaders through texsize_<name>. */
function sizedTextures(text) {
  const names = new Set();
  for (const match of text.matchAll(/\btexsize_(\w+)/g)) {
    const name = textureNameOf(match[1]);
    if (!ENGINE_TEXSIZE.test(name)) names.add(name);
  }
  return [...names].sort();
}

/**
 * Cache key of a conversion: the preset text, the converter version and the sizes of the textures
 * the conversion depends on. 64 hex characters, safe as a file name.
 * @param {string} text
 * @param {Record<string, readonly [number, number]>} [textureSizes]
 */
export function presetCacheKey(text, textureSizes = {}) {
  const sizes = sizedTextures(text).map((name) => `${name}=${(textureSizes[name] ?? []).join('x')}`);
  return sha256(`subgrid-milk-v${MILK_CONVERTER_VERSION}\n`, `${sizes.join(',')}\n`, text);
}
