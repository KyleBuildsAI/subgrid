// A Kaiser window with beta 8.6 and 24 zero crossings per side gives room for
// the transition band before the new Nyquist frequency at fast speeds.
const RADIUS = 24;
const STEPS = 512;
const BETA = 8.6;

function bessel(value: number): number {
  let sum = 1;
  let term = 1;
  for (let order = 1; term > 1e-15; order++) {
    term *= value * value / (4 * order * order);
    sum += term;
  }
  return sum;
}

function kernel(): Float32Array {
  const table = new Float32Array(RADIUS * STEPS + 2);
  const peak = bessel(BETA);
  table[0] = 1;
  for (let index = 1; index < RADIUS * STEPS; index++) {
    const distance = index / STEPS;
    const angle = Math.PI * distance;
    const window = bessel(BETA * Math.sqrt(1 - (distance / RADIUS) ** 2)) / peak;
    table[index] = window * Math.sin(angle) / angle;
  }
  return table;
}

const weights = kernel();
const MARGIN = 0.89;
// The old 4x cutoff let treble fold back into a whistle on a quick spin.
// Keep full level through 16x. Above that, fade out before the work bound.
const MAX_SPEED = 20;

export class Resampler {
  left = 0;
  right = 0;

  // A steady integer speed repeats exactly the same filter at every frame.
  private readonly taps = new Float64Array(2 * Math.ceil(RADIUS * MAX_SPEED / MARGIN) + 1);
  private phase = -1;
  private cutoff = 0;
  private count = 0;
  private start = 0;
  private total = 0;

  private prepare(phase: number, cutoff: number): void {
    this.phase = phase;
    this.cutoff = cutoff;
    const radius = RADIUS / cutoff;
    this.start = Math.ceil(phase - radius);
    this.count = Math.floor(phase + radius) - this.start + 1;
    const step = cutoff * STEPS;
    let offset = (this.start - phase) * step;
    let total = 0;
    for (let tap = 0; tap < this.count; tap++, offset += step) {
      const distance = Math.abs(offset);
      const index = Math.floor(distance);
      const weight = weights[index] + (distance - index) * (weights[index + 1] - weights[index]);
      this.taps[tap] = weight;
      total += weight;
    }
    this.total = total;
  }

  read(left: Float32Array, right: Float32Array, frame: number, speed: number): void {
    const last = left.length - 1;
    const magnitude = Math.abs(speed);
    if (magnitude >= MAX_SPEED) {
      this.left = this.right = 0;
      return;
    }
    if (magnitude === 1 && Number.isInteger(frame)) {
      const index = Math.max(0, Math.min(last, frame));
      this.left = left[index];
      this.right = right[index];
      return;
    }
    // Stretch the same kernel in source frames so the stop band follows the speed.
    // Ease in the margin near unity. A hard switch here clicks twice on each stroke.
    const amount = Math.min(1, Math.max(0, (magnitude - 1) / 0.03));
    const margin = 1 - (1 - MARGIN) * amount * amount * (3 - 2 * amount);
    const cutoff = margin / Math.max(1, magnitude);
    const whole = Math.floor(frame);
    const phase = frame - whole;
    if (phase !== this.phase || cutoff !== this.cutoff) this.prepare(phase, cutoff);
    const start = whole + this.start;
    const count = this.count;
    const taps = this.taps;
    let sumLeft = 0;
    let sumRight = 0;
    if (start >= 0 && start + count <= left.length) {
      for (let tap = 0; tap < count; tap++) {
        const weight = taps[tap];
        sumLeft += left[start + tap] * weight;
        sumRight += right[start + tap] * weight;
      }
    } else {
      // A join can ask for the outgoing sound beyond either end of the record.
      for (let tap = 0; tap < count; tap++) {
        const sample = Math.max(0, Math.min(last, start + tap));
        sumLeft += left[sample] * taps[tap];
        sumRight += right[sample] * taps[tap];
      }
    }
    const fade = Math.max(0, (magnitude - 16) / (MAX_SPEED - 16));
    const gain = (1 - fade * fade * (3 - 2 * fade)) / this.total;
    this.left = sumLeft * gain;
    this.right = sumRight * gain;
  }
}
