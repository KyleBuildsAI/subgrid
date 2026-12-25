/**
 * Scale factors of native motion, where one simulation step covers `k` reference steps
 * (k = reference rate x step length, 0.25 at 240 steps per second against 60). With k = 1 every
 * function returns its input unchanged, bit for bit, so the fixed-tick modes are not affected.
 */

/** Line width in pixels on a feedback image whose shorter side is `shorterSide` pixels. */
export function lineWidthFor(shorterSide) {
  return Math.max(1, Math.round(shorterSide / 1080));
}

/**
 * Opacity of a draw into the feedback image that happens 1/k times as often as the preset
 * expects. An alpha-blended draw converges on the same value at a fixed pixel with
 * 1 - (1 - a)^k; an additive one deposits the same energy per second with k * a.
 * @param {number} alpha Opacity for one reference step. Clamped to 0..1 as the target would.
 * @param {number} k
 * @param {boolean} additive
 */
export function scaleOpacity(alpha, k, additive) {
  if (k === 1) {
    return alpha;
  }
  const a = Math.min(1, Math.max(0, alpha));
  return additive ? a * k : 1 - (1 - a) ** k;
}

/** Per-step decay that leaves the same share of the image after one reference step. */
export function scaleDecay(decay, k) {
  if (k === 1) {
    return decay;
  }
  return Math.max(0, decay) ** k;
}

/**
 * Shortens the displacement of every warp mesh vertex to the share `k` of a reference step:
 * uv = mix(identity, uv, k). The identity coordinate of vertex (ix, iy) is (ix / meshWidth,
 * 1 - iy / meshHeight).
 * @param {Float32Array} warpUVs u, v per vertex, row by row, (meshWidth + 1) per row.
 * @param {Float32Array} target Receives the scaled coordinates; same length.
 * @param {number} meshWidth Cells per row.
 * @param {number} meshHeight Rows of cells.
 * @param {number} k
 */
export function scaleMeshMotion(warpUVs, target, meshWidth, meshHeight, k) {
  let offset = 0;
  for (let iy = 0; iy <= meshHeight; iy++) {
    const restV = 1 - iy / meshHeight;
    for (let ix = 0; ix <= meshWidth; ix++) {
      const restU = ix / meshWidth;
      target[offset] = restU + (warpUVs[offset] - restU) * k;
      target[offset + 1] = restV + (warpUVs[offset + 1] - restV) * k;
      offset += 2;
    }
  }
}
