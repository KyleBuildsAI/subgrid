/**
 * Timing helpers for a display that runs faster than the interface needs to.
 * Nothing here touches the DOM except frameTime(), so the classes can be tested in Node.
 */

/**
 * Timestamp of the animation frame being produced, in milliseconds on the performance clock.
 * It steps in exact refresh intervals, unlike performance.now() read inside the callback.
 */
export function frameTime(): number {
  const time = document.timeline.currentTime;
  return typeof time === 'number' ? time : performance.now();
}

/** Frames may land a fraction of a millisecond before their slot; they still count as on time. */
const SLOT_TOLERANCE_MS = 1;

/**
 * Lets work through at a fixed rate below the display rate. The due times sit on an even grid,
 * so 240 Hz frames give exactly 60 passes per second (testing "elapsed >= interval" would drift
 * to about 52).
 */
export class RateGate {
  private readonly intervalMs: number;
  private nextDue = Number.NEGATIVE_INFINITY;

  constructor(hz: number) {
    this.intervalMs = 1000 / hz;
  }

  due(nowMs: number): boolean {
    if (nowMs < this.nextDue - SLOT_TOLERANCE_MS) return false;
    this.nextDue += this.intervalMs;
    // First call, or the grid fell behind after a stall: start a new grid from here.
    if (!(this.nextDue > nowMs - this.intervalMs)) this.nextDue = nowMs + this.intervalMs;
    return true;
  }
}

export interface FrameStats {
  /** Presented frames per second over the capture. */
  fps: number;
  /** 95th percentile of the time between two frames, in milliseconds. */
  p95Ms: number;
  frames: number;
  seconds: number;
}

/** Room for one second of frames at 480 Hz. */
const RECENT_FRAMES = 512;
const ROLLING_WINDOW_MS = 1000;

/** Measures the presented frame rate from animation-frame timestamps. */
export class FrameMeter {
  private readonly recent = new Float64Array(RECENT_FRAMES);
  private count = 0;
  private last = 0;
  private capture: number[] | null = null;

  /** Call once per presented frame with its timestamp. */
  mark(timeMs: number): void {
    if (this.capture && this.count > 0) this.capture.push(timeMs - this.last);
    this.recent[this.count % RECENT_FRAMES] = timeMs;
    this.count++;
    this.last = timeMs;
  }

  /** Frames per second over the last second, 0 until two frames have arrived in it. */
  rollingFps(): number {
    const filled = Math.min(this.count, RECENT_FRAMES);
    if (filled < 2) return 0;
    let frames = 0;
    let oldest = this.last;
    for (let back = 0; back < filled; back++) {
      const time = this.recent[(this.count - 1 - back) % RECENT_FRAMES];
      if (this.last - time > ROLLING_WINDOW_MS) break;
      oldest = time;
      frames++;
    }
    return frames > 1 && this.last > oldest ? ((frames - 1) * 1000) / (this.last - oldest) : 0;
  }

  /** Starts recording every frame interval until endCapture(). */
  beginCapture(): void {
    this.capture = [];
  }

  endCapture(): FrameStats {
    const intervals = this.capture ?? [];
    this.capture = null;
    if (intervals.length === 0) return { fps: 0, p95Ms: 0, frames: 0, seconds: 0 };
    const total = intervals.reduce((sum, value) => sum + value, 0);
    const sorted = [...intervals].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    return { fps: total > 0 ? (intervals.length * 1000) / total : 0, p95Ms: p95, frames: intervals.length, seconds: total / 1000 };
  }
}

/** A gap this long between animation frames means the window is not being painted. */
const STARVED_AFTER_MS = 50;
/** Frames that must arrive back to back before the timer hands the feed back to them. */
const RECOVERY_FRAMES = 3;
/** Feed period while starved. Timers keep this pace in a minimised window; animation frames drop to one per second there. */
const FEED_INTERVAL_MS = 8;

/**
 * Keeps a per-frame job going when animation frames stop arriving.
 *
 * A minimised window gets one animation frame per second while document.hidden stays false
 * (background throttling is off), so visibility events cannot tell that the frame loop stalled.
 * This watches the frames themselves and, while they are missing, calls `feed` from a timer.
 */
export class FeedWatchdog {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastFrame = 0;
  private steadyFrames = 0;
  private starved = false;

  constructor(
    private readonly feed: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get isStarved(): boolean {
    return this.starved;
  }

  start(): void {
    if (this.timer !== null) return;
    this.lastFrame = this.now();
    this.steadyFrames = 0;
    this.starved = false;
    this.timer = setInterval(() => this.tick(), FEED_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.starved = false;
  }

  /** Call from every animation frame. */
  frame(): void {
    const now = this.now();
    this.steadyFrames = now - this.lastFrame < STARVED_AFTER_MS ? this.steadyFrames + 1 : 0;
    this.lastFrame = now;
    if (this.starved && this.steadyFrames >= RECOVERY_FRAMES) this.starved = false;
  }

  /** Timer body: feeds while the frame loop is stalled. */
  tick(): void {
    if (!this.starved && this.now() - this.lastFrame > STARVED_AFTER_MS) {
      this.starved = true;
      this.steadyFrames = 0;
    }
    if (this.starved) this.feed();
  }
}
