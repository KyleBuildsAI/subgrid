import type { DeckState } from '../dj-types';

/** Corrections of the clock between two reports are smaller than this. A seek is not. */
const CLOCK_JITTER = 0.1;

function stepMs(remaining: number): number {
  return 200 + 800 * Math.max(0, remaining) / 30;
}

/** The platter and overview run on the same frame clock, even when a frame is missed. */
export class EndWarning {
  private next = 0;
  private previous = 0;
  private left = 0;
  private on = true;

  lit(state: Readonly<DeckState>, nowMs: number): boolean {
    const remaining = state.duration - state.audiblePosition;
    if (!state.loaded || !state.playing || state.previewing || state.loop?.active || remaining >= 30) {
      this.next = 0;
      return true;
    }
    // In reverse the remaining time grows continuously without a seek.
    const soughtBack = !state.reverse && remaining > this.left + CLOCK_JITTER;
    if (!this.next || nowMs < this.previous || soughtBack) {
      this.on = true;
      this.next = nowMs + stepMs(remaining);
    }
    // Measure the length at the step boundary, interpolating the audible clock between reports.
    while (this.next <= nowMs) {
      this.on = !this.on;
      const fraction = (this.next - this.previous) / (nowMs - this.previous);
      this.next += stepMs(this.left + (remaining - this.left) * fraction);
    }
    this.previous = nowMs;
    this.left = remaining;
    return this.on;
  }
}
