/** A finite moving average preserves distance, and comes to a complete stop. */
class Average {
  private readonly history: Float64Array;
  private cursor = 0;
  private sum = 0;
  private width: number;

  constructor(size: number) {
    this.width = size;
    this.history = new Float64Array(size);
  }

  reset(width: number): void {
    this.width = width;
    this.history.fill(0, 0, width);
    this.cursor = this.sum = 0;
  }

  step(value: number): number {
    this.sum += value - this.history[this.cursor];
    this.history[this.cursor] = value;
    if (++this.cursor === this.width) this.cursor = 0;
    return this.sum / this.width;
  }
}

/** Distances and times are both in frames. Replay the sender's intervals on the audio clock. */
export class Hand {
  private readonly speeds: Float64Array;
  private readonly first: Average;
  private readonly second: Average;
  private readonly third: Average;
  private tail = 0;
  private lastInterval = 0;
  private cursor = 0;
  private queued = 0;
  private remaining = 0;
  private age = 0;
  private fraction = 0;

  constructor(private readonly rate: number) {
    // Enough for a delayed batch, including the time of the last movement.
    this.speeds = new Float64Array(Math.ceil(rate * 0.08));
    const maxWidth = Math.max(1, Math.ceil(rate * 0.022));
    this.first = new Average(2 * maxWidth);
    this.second = new Average(maxWidth);
    this.third = new Average(maxWidth);
  }

  reset(): void {
    this.lastInterval = 0;
    this.cursor = this.queued = this.remaining = this.age = this.fraction = 0;
  }

  get moving(): boolean {
    return this.remaining > 0;
  }

  push(distance: number, elapsed?: number): void {
    // Several coalesced points can share a clock tick. They belong to the same stroke.
    if (elapsed !== undefined && elapsed <= 0 && this.lastInterval && this.queued) {
      this.spread(distance, Math.min(this.queued, this.lastInterval));
      return;
    }
    const timed = elapsed !== undefined && elapsed > 0 && Number.isFinite(elapsed);
    const interval = timed ? elapsed : this.age;
    // After a rest, the time spent standing still says nothing about the next stroke.
    const duration = timed ? Math.min(interval, this.rate * 0.045)
      : interval > 0 && interval <= this.rate * 0.04 ? interval : this.rate * 0.01;
    if (!this.moving) {
      // A whole pixel on a 70 px radius is about 4 ms of the record. Give these
      // steps longer to blend. A large flick needs the shorter response. Choose
      // once per stroke so changing the window cannot shift the needle.
      const span = 1000 * duration / this.rate;
      const travel = 1000 * Math.abs(distance) / this.rate;
      const ms = timed ? Math.max(8, Math.min(22, 24 - travel, 15 + span / 2)) : 8;
      const width = Math.max(1, Math.round(this.rate * ms / 1000));
      // A broader first pass averages over more than one pixel at low speed.
      // Shorten the last by exactly as much to keep the same delay and stop time.
      const offset = timed ? Math.floor(width * 7 / 8) : 0;
      this.first.reset(width + offset);
      this.second.reset(width);
      this.third.reset(width - offset);
      this.tail = 3 * width;
    }
    if (!this.queued && timed) {
      // Allow 4 ms of jitter; the windows bridge what is left. Measure from the press so a late
      // first packet does not add its own delay to every subsequent movement.
      const lead = Math.max(0, Math.min(this.rate * 0.004 + duration - this.age, this.rate * 0.008));
      this.append(0, Math.round(lead));
    }
    this.age = 0;
    const frames = Math.max(1, Math.round(duration + this.fraction));
    this.fraction += duration - frames;
    this.lastInterval = frames;
    this.append(distance, frames);
    this.remaining = this.queued + this.tail;
  }

  private spread(distance: number, frames: number): void {
    let index = (this.cursor + this.queued - frames) % this.speeds.length;
    const speed = distance / frames;
    for (let i = 0; i < frames; i++) {
      this.speeds[index] += speed;
      if (++index === this.speeds.length) index = 0;
    }
  }

  private append(distance: number, frames: number): void {
    const count = Math.min(frames, this.speeds.length - this.queued);
    if (!frames) return;
    // A delayed burst can overfill the queue. Distribute excess travel across
    // its tail instead of putting an impulse in the last sample.
    const speed = distance / frames;
    let index = (this.cursor + this.queued) % this.speeds.length;
    for (let frame = 0; frame < count; frame++) {
      this.speeds[index] = speed;
      if (++index === this.speeds.length) index = 0;
    }
    this.queued += count;
    if (count < frames) this.spread(speed * (frames - count), Math.max(1, Math.round(this.rate * 0.025)));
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
    // Three finite windows turn the steps into a curve with a continuous slope.
    const result = this.third.step(this.second.step(this.first.step(speed)));
    if (!--this.remaining) return 0;
    return result;
  }
}
