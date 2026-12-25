/**
 * Ordered dither for the final write to the 8-bit canvas. The picture is computed with more
 * precision than the canvas stores; adding half a step of an 8 x 8 Bayer pattern before the
 * canvas rounds turns the bands of a slow gradient into a fine, static texture.
 */

/** Amplitude that makes the pattern span one 8-bit step, from -0.5 to +0.5 of it. */
export const DITHER_STEP = 1 / 255;

function bayerMatrix(size) {
  if (size === 1) {
    return [0];
  }
  const half = size / 2;
  const quarter = bayerMatrix(half);
  const matrix = new Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const base = 4 * quarter[(y % half) * half + (x % half)];
      const quadrant = (y < half ? 0 : 3) ^ (x < half ? 0 : 2);
      matrix[y * size + x] = base + quadrant;
    }
  }
  return matrix;
}

const SIZE = 8;
const thresholds = bayerMatrix(SIZE)
  .map((value) => `${value}.0`)
  .join(", ");

/**
 * GLSL ES 3.00 source of `vec3 subgridDither()`: the pattern value of the current fragment in
 * -0.5..0.5, the same for the three channels. Multiply by DITHER_STEP (or 0 to switch it off).
 */
export const DITHER_GLSL = `
      const float subgridDitherMatrix[${SIZE * SIZE}] = float[${SIZE * SIZE}](${thresholds});
      vec3 subgridDither() {
        ivec2 cell = ivec2(gl_FragCoord.xy) & ${SIZE - 1};
        float threshold = subgridDitherMatrix[cell.y * ${SIZE} + cell.x];
        return vec3((threshold + 0.5) / ${SIZE * SIZE}.0 - 0.5);
      }
`;
