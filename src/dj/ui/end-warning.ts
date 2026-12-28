import type { DeckState } from '../dj-types';

/** Ignore small corrections between clock reports. */
const CLOCK_JITTER = 0.1;
const PERIOD_MS = 1000;

/** The ring stays lit. During the second half of each second, highlight its four corners. */
export class EndWarning {
  private start: number | null = null;
  private previous = 0;
  private left = 0;

  lit(state: Readonly<DeckState>, nowMs: number): boolean {
    const remaining = state.duration - state.audiblePosition;
    if (!state.loaded || !state.playing || state.previewing || state.loop?.active || remaining >= 30) {
      this.start = null;
      return true;
    }
    const soughtBack = !state.reverse && remaining > this.left + CLOCK_JITTER;
    if (this.start === null || nowMs < this.previous || soughtBack) this.start = nowMs;
    this.previous = nowMs;
    this.left = remaining;
    return (nowMs - this.start) % PERIOD_MS < PERIOD_MS / 2;
  }
}
