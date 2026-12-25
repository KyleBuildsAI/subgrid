/**
 * How a `sampler_<name>` declared by a preset shader maps to a texture, following
 * CShaderParams::CacheParams in MilkDrop 2 (plugin.cpp): an optional two-letter prefix chooses
 * filtering and addressing, and `randNN` asks for a random texture from the library.
 */

const PREFIXES = {
  fw: { filter: "linear", wrap: "repeat" },
  fc: { filter: "linear", wrap: "clamp" },
  pw: { filter: "point", wrap: "repeat" },
  pc: { filter: "point", wrap: "clamp" },
  wf: { filter: "linear", wrap: "repeat" },
  cf: { filter: "linear", wrap: "clamp" },
  wp: { filter: "point", wrap: "repeat" },
  cp: { filter: "point", wrap: "clamp" },
};

const NOISE_TEXTURES = ["noise_lq", "noise_lq_lite", "noise_mq", "noise_hq"];
const RANDOM_TEXTURE = /^rand(\d\d)(?:_(.*))?$/;
const RANDOM_SLOTS = 16;

/**
 * @param {string} samplerName The part after `sampler_`, as written in the shader.
 * @returns {{
 *   kind: "image" | "random" | "noise",
 *   name: string,
 *   filter: "linear" | "point",
 *   wrap: "repeat" | "clamp",
 *   prefixed: boolean,
 *   slot: number,
 *   startsWith: string,
 * }} `name` is the lower-case texture name without prefix. For `kind: "random"` it is `randNN`,
 * `slot` is NN and `startsWith` the optional file name filter (`rand02_smalltiled`).
 */
export function resolveSamplerName(samplerName) {
  let name = String(samplerName).toLowerCase();
  let filter = "linear";
  let wrap = "repeat";
  let prefixed = false;

  if (name.length > 3 && name[2] === "_") {
    const prefix = PREFIXES[name.slice(0, 2)];
    if (prefix) {
      filter = prefix.filter;
      wrap = prefix.wrap;
      prefixed = true;
      name = name.slice(3);
    }
  }

  const random = RANDOM_TEXTURE.exec(name);
  if (random && Number(random[1]) < RANDOM_SLOTS) {
    return {
      kind: "random",
      name: `rand${random[1]}`,
      filter,
      wrap,
      prefixed,
      slot: Number(random[1]),
      startsWith: random[2] || "",
    };
  }

  const kind = NOISE_TEXTURES.includes(name) ? "noise" : "image";
  return { kind, name, filter, wrap, prefixed, slot: -1, startsWith: "" };
}

/**
 * Names of the `vec4 texsize_<name>` uniforms a shader header declares, as written.
 * @param {string} headerText
 * @returns {string[]}
 */
export function findTexsizeUniforms(headerText) {
  const names = [];
  const matcher = /uniform\s+vec4\s+texsize_(\w+)\s*;/g;
  let match = matcher.exec(headerText);
  while (match) {
    names.push(match[1]);
    match = matcher.exec(headerText);
  }
  return names;
}
