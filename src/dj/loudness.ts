// Loud bass music sits near this level already and stays as it is.
const target = 10 ** (-9 / 20);
const ceiling = 10 ** (3 / 20);

/** Measure the loud passages so that a long intro or fade cannot turn up the drop. */
export function songGain(left: Float32Array, right: Float32Array, sampleRate: number): number {
  const block = Math.round(sampleRate * 0.4);
  const length = Math.min(left.length, right.length);
  if (!(block > 0) || length < block) return 1;

  // The peak guard needs every frame, including transients between energy samples.
  let peak = 0;
  const stride = 8;
  const pole = Math.tan(Math.PI * 80 * stride / sampleRate);
  const scale = 1 / (1 + pole);
  let bassLeft = 0;
  let bassRight = 0;
  const energies: number[] = [];
  // In a whole song every third block says as much about the loud part, in a third of the time.
  const step = length > 60 * sampleRate ? 3 * block : block;
  for (let start = 0; start < length; start += step) {
    const end = Math.min(start + block, length);
    let energy = 0;
    // Rotate the sampling phase to avoid always hitting the zeroes of a high tone.
    let count = 0;
    let i = start;
    for (; i <= end - stride; i += stride) {
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]),
        Math.abs(left[i + 1]), Math.abs(right[i + 1]),
        Math.abs(left[i + 2]), Math.abs(right[i + 2]),
        Math.abs(left[i + 3]), Math.abs(right[i + 3]),
        Math.abs(left[i + 4]), Math.abs(right[i + 4]),
        Math.abs(left[i + 5]), Math.abs(right[i + 5]),
        Math.abs(left[i + 6]), Math.abs(right[i + 6]),
        Math.abs(left[i + 7]), Math.abs(right[i + 7]));
      const index = i + (count & 7);
      const highLeft = (left[index] - bassLeft) * scale;
      const highRight = (right[index] - bassRight) * scale;
      bassLeft += 2 * pole * highLeft;
      bassRight += 2 * pole * highRight;
      energy += highLeft * highLeft + highRight * highRight;
      count++;
    }
    for (; i < end; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    // Pad a partial final block with silence instead of promoting a single last sample.
    energies.push(energy * stride / (2 * block));
  }
  if (!(peak > 0)) return 1;
  energies.sort((first, second) => second - first);
  const count = Math.ceil(energies.length * 0.3);
  let sum = 0;
  for (let i = 0; i < count; i++) sum += energies[i];
  const gain = target / Math.sqrt(sum / count);
  return Math.max(10 ** (-9 / 20), Math.min(10 ** (6 / 20), gain, ceiling / peak));
}
