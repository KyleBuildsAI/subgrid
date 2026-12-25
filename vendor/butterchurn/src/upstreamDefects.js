/**
 * Behaviours of upstream butterchurn that this copy corrected or improved, by name. A regression
 * run can keep any of them (or all, with `true`) so that the output can be compared image for
 * image with the published bundle. The app never sets any.
 *
 *   motionVectors  only the vertical component of a vector longer than one texel is drawn
 *   blurRange      a blur range narrower than 0.1 collapses to a single value
 *   samplers       sampler names are looked up as written: no fw_/fc_/pw_/pc_ prefixes, no randNN
 *   blendBlur      the outgoing preset's blur levels stop updating during a blend
 *   byteAudio      samples are quantised to 8 bits before the scopes and the spectrum see them
 *   staleMips      the composite pass reads mip levels of the feedback image that are two ticks old
 *   shapeOutline   the four draws of a thick shape outline all land on the same pixels
 *   waveDots       the basic wave drawn as dots is not drawn: its shader never sets a point size
 *   noDither       the final write to the canvas is not dithered
 *   thinLines      lines and dots keep their 1080-line thickness at any feedback size
 */
export const UPSTREAM_DEFECTS = Object.freeze([
  "motionVectors",
  "blurRange",
  "samplers",
  "blendBlur",
  "byteAudio",
  "staleMips",
  "shapeOutline",
  "waveDots",
  "noDither",
  "thinLines",
]);

/**
 * @param {boolean | readonly string[] | undefined} option `true` keeps every upstream behaviour,
 *   a list keeps the named ones.
 * @returns {Readonly<Record<string, boolean>>} One flag per name in UPSTREAM_DEFECTS.
 */
export function resolveUpstreamDefects(option) {
  const listed = Array.isArray(option) ? option : [];
  listed.forEach((name) => {
    if (!UPSTREAM_DEFECTS.includes(name)) {
      throw new Error(`Unknown upstream defect "${name}".`);
    }
  });
  const flags = {};
  UPSTREAM_DEFECTS.forEach((name) => {
    flags[name] = option === true || listed.includes(name);
  });
  return Object.freeze(flags);
}
