/**
 * WSOLA. The transport owns time. Only the read heads within a grain run at
 * unit speed, and a good match never moves the centre of the next search.
 */
export class TimeStretch {
  left = 0;
  right = 0;

  private readonly hop: number;
  private readonly radius: number;
  private readonly stride: number;
  private readonly fade: Float32Array;
  private readonly reference: Float32Array;
  private readonly search: Float32Array;
  private cursor = -1;
  private previous = 0;
  private remaining = 0;
  private overlap = 0;
  private deferred = false;

  constructor(sampleRate: number) {
    // 80 ms sequences sharing 10 ms, with a 15 ms search about the target.
    this.hop = Math.round(sampleRate * 0.07);
    this.radius = Math.round(sampleRate * 0.0075);
    this.stride = Math.max(1, Math.round(sampleRate / 12000));
    this.fade = new Float32Array(Math.round(sampleRate * 0.01));
    this.reference = new Float32Array(this.fade.length);
    this.search = new Float32Array(this.fade.length + 2 * this.radius);
    for (let index = 0; index < this.fade.length; index++) {
      this.fade[index] = 0.5 - 0.5 * Math.cos(Math.PI * index / this.fade.length);
    }
  }

  reset(): void {
    this.cursor = -1;
    this.remaining = this.overlap = 0;
    this.deferred = false;
  }

  read(left: Float32Array, right: Float32Array, position: number, speed: number): void {
    if (!this.remaining) this.advance(left, right, position, speed);
    this.remaining--;
    // The transport still needs the outgoing tail for its stop fade.
    const index = Math.min(this.cursor++, left.length - 1);
    this.left = left[index];
    this.right = right[index];
    if (this.overlap) {
      const previous = Math.min(this.previous++, left.length - 1);
      const weight = this.fade[--this.overlap];
      this.left += (left[previous] - this.left) * weight;
      this.right += (right[previous] - this.right) * weight;
    }
  }

  private advance(left: Float32Array, right: Float32Array, position: number, speed: number): void {
    // At large bends, shorten the grain to limit how far it can leave the beat.
    const size = this.fade.length;
    const hop = Math.min(this.hop, Math.round(size * 1.2 * speed / Math.abs(speed - 1)));
    if (this.cursor < 0) {
      this.cursor = Math.round(position);
      // The first grain starts on the playhead instead of straddling it.
      this.remaining = Math.round(hop * 0.5);
      return;
    }
    // Aim for the true playhead at the middle of this grain.
    const target = Math.round(position + (speed - 1) * (hop + size) * 0.5);
    let first = Math.max(0, target - this.radius);
    let last = Math.min(left.length - size, target + this.radius);
    if (!this.deferred) {
      const start = Math.min(first, this.cursor);
      const end = Math.min(left.length, Math.max(last, this.cursor) + size);
      const attack = this.attack(left, right, start, end);
      if (attack >= this.cursor + size && attack >= position + speed * size) {
        // Still time for a whole overlap before the transient.
        last = Math.min(last, attack - size);
        first = Math.min(first, last);
      } else if (attack >= start) {
        // Let a sharp attack through just once, then splice behind it. Never
        // defer twice in succession or a busy passage could take over timing.
        this.remaining = Math.ceil((attack + 1 - Math.min(start, target)) / Math.min(1, speed));
        this.deferred = true;
        return;
      }
    }
    this.deferred = false;
    this.previous = this.cursor;
    this.cursor = first <= last && this.cursor + size <= left.length
      ? this.match(left, right, first, last, target)
      : Math.max(0, Math.round(position));
    this.overlap = size;
    this.remaining = hop;
  }

  /** Isolated peaks are easily lost between windows even with a good correlation score. */
  private attack(left: Float32Array, right: Float32Array, start: number, end: number): number {
    let energy = 0;
    let peak = 0;
    let at = -1;
    for (let index = start; index < end; index++) {
      const power = left[index] * left[index] + right[index] * right[index];
      energy += power;
      if (power > peak) {
        peak = power;
        at = index;
      }
    }
    return peak * (end - start) > 16 * energy ? at : -1;
  }

  /** One normalized cross-correlation on the stereo sum keeps both channels together. */
  private match(left: Float32Array, right: Float32Array, first: number, last: number, target: number): number {
    const reference = this.reference;
    const search = this.search;
    const size = reference.length;
    let cancelled = true;
    for (let index = 0; index < size; index++) {
      reference[index] = left[this.cursor + index] + right[this.cursor + index];
      if (reference[index]) cancelled = false;
    }
    // Opposite polarities can erase the whole sum. One channel still gives
    // both read heads a common reference in that case.
    if (cancelled) {
      for (let index = 0; index < size; index++) reference[index] = left[this.cursor + index];
    }
    for (let index = 0; index < last - first + size; index++) {
      search[index] = cancelled ? left[first + index] : left[first + index] + right[first + index];
    }
    // Only refine the strongest coarse match at full sample resolution.
    let best = target - first;
    let low = 0;
    let high = last - first;
    for (let stride = this.stride; ; stride = 1) {
      let power = 0;
      for (let index = 0; index < size; index += stride) power += reference[index] * reference[index];
      if (!power) return Math.min(last, Math.max(first, target));
      let bestScore = -Infinity;
      for (let offset = low; offset <= high; offset += stride) {
        let dot = 0;
        let energy = 0;
        for (let index = 0; index < size; index += stride) {
          const sample = search[offset + index];
          dot += reference[index] * sample;
          energy += sample * sample;
        }
        const distance = (first + offset - target) / this.radius;
        const score = dot / Math.sqrt(power * energy + 1e-20) - 0.03 * distance * distance;
        if (score > bestScore) {
          bestScore = score;
          best = offset;
        }
      }
      if (stride === 1) return first + best;
      low = Math.max(0, best - stride);
      high = Math.min(last - first, best + stride);
    }
  }
}
