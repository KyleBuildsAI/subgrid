/** A finite moving average preserves distance, and comes to a complete stop. */
class Average {
  private readonly history: Float64Array;
  private cursor = 0;
  private sum = 0;

  constructor(size: number) {
    this.history = new Float64Array(size);
  }

  reset(): void {
    this.history.fill(0);
    this.cursor = this.sum = 0;
  }

  step(value: number): number {
    this.sum += value - this.history[this.cursor];
    this.history[this.cursor] = value;
    if (++this.cursor === this.history.length) this.cursor = 0;
    return this.sum / this.history.length;
  }
}

/** Distances and times are both in frames. Replay the sender's intervals on the audio clock. */
export class Hand {
  private readonly speeds: Float64Array;
  private readonly first: Average;
  private readonly second: Average;
  private readonly third: Average;
  private readonly tail: number;
  private cursor = 0;
  private queued = 0;
  private remaining = 0;
  private age = 0;
  private fraction = 0;

  constructor(private readonly rate: number) {
    // Enough for a delayed batch, including the time of the last movement.
    this.speeds = new Float64Array(Math.ceil(rate * 0.08));
    // A mouse reports whole pixels, about 1 ms of the song each. Shorter windows let these steps through as a buzz,
    // longer ones make the record lag behind the hand.
    const width = Math.max(1, Math.round(rate * 0.008));
    this.first = new Average(width);
    this.second = new Average(width);
    this.third = new Average(width);
    this.tail = 3 * width;
  }

  reset(): void {
    this.first.reset();
    this.second.reset();
    this.third.reset();
    this.cursor = this.queued = this.remaining = this.age = this.fraction = 0;
  }

  get moving(): boolean {
    return this.remaining > 0;
  }

  push(distance: number, elapsed?: number): void {
    const timed = elapsed !== undefined && elapsed > 0 && Number.isFinite(elapsed);
    const interval = timed ? elapsed : this.age;
    // After a rest, the time spent standing still says nothing about the next stroke.
    const duration = interval > 0 && interval <= this.rate * 0.04 ? interval : this.rate * 0.01;
    if (!this.queued && timed) {
      // Allow 4 ms of jitter; the windows bridge what is left. Measure from the press so a late
      // first packet does not add its own delay to every subsequent movement.
      const lead = Math.max(0, Math.min(this.rate * 0.004 + duration - this.age, this.rate * 0.008));
      this.append(0, Math.round(lead));
    }
    this.age = 0;
    const frames = Math.max(1, Math.round(duration + this.fraction));
    this.fraction += duration - frames;
    this.append(distance, frames);
    this.remaining = this.queued + this.tail;
  }

  private append(distance: number, frames: number): void {
    const count = Math.min(frames, this.speeds.length - this.queued);
    if (!count) {
      // Even a burst longer than the buffer must leave the needle at the right spot.
      this.speeds[(this.cursor + this.queued - 1) % this.speeds.length] += distance;
      return;
    }
    const speed = distance / count;
    let index = (this.cursor + this.queued) % this.speeds.length;
    for (let frame = 0; frame < count; frame++) {
      this.speeds[index] = speed;
      if (++index === this.speeds.length) index = 0;
    }
    this.queued += count;
  }

  step(): number {
    this.age++;
    if (!this.remaining) return 0;
    let speed = 0;
    if (this.queued) {
      speed = this.speeds[this.cursor];
      if (++this.cursor === this.speeds.length) this.cursor = 0;
      this.queued--;
    }
    // Three equal windows turn the steps into a curve with a continuous slope.
    const result = this.third.step(this.second.step(this.first.step(speed)));
    if (!--this.remaining) return 0;
    return result;
  }
}
