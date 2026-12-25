import type { Color } from 'three/webgpu';
import type { VizFrame } from '../frame';

// Seconds. Well beyond the tail of every event, but finite in shader arithmetic.
const EXPIRED = 99;
// The feature clock clamps a frame to 100 ms. A longer gap means the scene was away.
const MAX_GAP = 0.105;

/** Shift the palette in display space, keeping the new colour in the renderer's linear space. */
export function accent(out: Color, main: Color, degrees = 32): Color {
  return out.copy(main).convertLinearToSRGB().offsetHSL(degrees / 360, 0, 0).convertSRGBToLinear();
}

/** Only count hits witnessed by the scene. Ages are seconds on the visual clock. */
export class Reaction {
  kickAge = EXPIRED;
  snareAge = EXPIRED;
  dropAge = EXPIRED;
  kickCount = 0;
  snareCount = 0;
  dropCount = 0;
  private last = -Infinity;
  private kicks = 0;
  private snares = 0;
  private drops = 0;

  update(frame: VizFrame, time: number): void {
    const elapsed = time - this.last;
    if (elapsed < 0 || elapsed > MAX_GAP || elapsed > frame.dt * 2 + 0.001) {
      this.kickAge = this.snareAge = this.dropAge = EXPIRED;
    } else {
      this.kickAge = Math.min(EXPIRED, this.kickAge + elapsed);
      this.snareAge = Math.min(EXPIRED, this.snareAge + elapsed);
      this.dropAge = Math.min(EXPIRED, this.dropAge + elapsed);
      // Backdate a hit only if an eighth-note boundary actually crossed this frame.
      const sinceEighth = frame.hasGrid && frame.bpm > 0 ? (frame.beatPhase % 0.5) * 60 / frame.bpm : Infinity;
      const age = sinceEighth <= frame.dt + 1e-7 ? sinceEighth : 0;
      if (frame.playing && frame.kickCount > this.kicks) {
        this.kickAge = age;
        this.kickCount++;
      }
      if (frame.playing && frame.snareCount > this.snares) {
        this.snareAge = age;
        this.snareCount++;
      }
      if (frame.playing && frame.dropCount > this.drops) {
        this.dropAge = age;
        this.dropCount++;
      }
    }
    this.last = time;
    this.kicks = frame.kickCount;
    this.snares = frame.snareCount;
    this.drops = frame.dropCount;
  }
}
