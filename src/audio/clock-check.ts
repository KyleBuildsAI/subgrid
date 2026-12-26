/**
 * Keeps the visuals on the beat after a jump inside an MP3. The media element's clock can be wrong
 * after a seek, by 25 ms with a constant bit rate and by more with a variable one, where the place is
 * estimated from a table. Nothing tells the page.
 * So the samples that are playing are looked up in the decoded track, which is what the beat grid and
 * the hits were found in.
 */

/** What plays right now, and where the media clock says the newest sample lies. */
export interface LiveSnippet {
  samples: Float32Array;
  sampleRate: number;
  /** Track time of the end of `samples` by the media clock, in seconds. */
  position: number;
}

/** Search distance around the media clock, in seconds: near finds the usual errors, far those of a variable bit rate. */
export const NEAR_SECONDS = 0.095;
export const FAR_SECONDS = 1.5;
/** Every so many samples of the snippet are compared. */
const STRIDE = 3;
/** A match must be this good, and this much better than any other place. Steady tones and loops of silence are not. */
const MIN_MATCH = 0.7;
const MIN_LEAD_OVER_RIVALS = 0.05;
/** Places closer than this to the best one belong to the same peak. */
const PEAK_SECONDS = 0.002;

/** Brings the snippet to the track's rate: the mean of the input samples each output sample covers. */
function resample(input: Float32Array, from: number, to: number): Float32Array {
  const step = from / to;
  const out = new Float32Array(Math.floor(input.length / step));
  for (let i = 0; i < out.length; i++) {
    // Aligned to the end, whose track time is known.
    const end = input.length - (out.length - 1 - i) * step;
    const first = Math.max(0, Math.round(end - step));
    const last = Math.max(first + 1, Math.round(end));
    let sum = 0;
    for (let k = first; k < last; k++) sum += input[k];
    out[i] = sum / (last - first);
  }
  return out;
}

/** Slope of the slightly smoothed signal. Attacks stand out in it, a long bass note does not. */
function edges(input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 3; i < input.length; i++) out[i] = input[i] + input[i - 1] - input[i - 2] - input[i - 3];
  return out;
}

/**
 * How far the media clock is ahead of the samples it plays, in seconds. Null when the place cannot be
 * told for sure: silence, a steady tone, or a part that is not in the track.
 */
export function findClockLead(track: Float32Array, trackRate: number, snippet: LiveSnippet, searchSeconds = NEAR_SECONDS): number | null {
  const live = edges(resample(snippet.samples, snippet.sampleRate, trackRate));
  const reach = Math.round(searchSeconds * trackRate);
  const start = Math.round(snippet.position * trackRate) - live.length;
  // Silence around the track, so that its first and last seconds can be searched as well.
  const padded = new Float32Array(live.length + 2 * reach);
  const from = start - reach;
  const inside = track.subarray(Math.max(0, from), Math.max(0, from + padded.length));
  padded.set(inside, Math.max(0, -from));
  const region = edges(padded);
  let liveEnergy = 0;
  for (const v of live) liveEnergy += v * v;
  if (liveEnergy < 1e-6 * live.length) return null;

  let energy = 0;
  for (let i = 0; i < live.length; i++) energy += region[i] * region[i];
  const match = new Float32Array(2 * reach + 1);
  let best = 0;
  for (let shift = 0; shift < match.length; shift++) {
    let sum = 0;
    for (let i = 0; i < live.length; i += STRIDE) sum += live[i] * region[shift + i];
    match[shift] = energy > 1e-9 ? (STRIDE * sum) / Math.sqrt(energy * liveEnergy) : 0;
    if (match[shift] > match[best]) best = shift;
    if (shift + 1 < match.length) energy += region[shift + live.length] ** 2 - region[shift] ** 2;
  }
  if (match[best] < MIN_MATCH) return null;
  const peak = Math.round(PEAK_SECONDS * trackRate);
  for (let shift = 0; shift < match.length; shift++) {
    if (Math.abs(shift - best) > peak && match[shift] > match[best] - MIN_LEAD_OVER_RIVALS) return null;
  }
  return (reach - best) / trackRate;
}

const TICK_MS = 100;
/** Ticks of playback after a jump until the snippet holds nothing from before it (0.68 s at 48 kHz). */
const TICKS = 9;
/** A quiet or steady part is tried again this often before the clock is left as it is. */
const ATTEMPTS = 12;
/** The media clock moves in steps, so smaller differences are noise. */
const NOISE_SECONDS = 0.008;

export interface CheckedEngine {
  readonly playing: boolean;
  /** Media clock minus the audio context's clock, in seconds: constant while a track plays. */
  readonly clockOffset: number;
  clockLead: number;
  /** The newest samples, with their place by the given clock offset. */
  snippet(clockOffset: number): LiveSnippet;
}

/** Measures the clock's error after each jump and gives it to the engine. */
export class ClockCheck {
  private timer: ReturnType<typeof setInterval> | undefined;
  private run = 0;

  /** @param locate findClockLead for the current track; null while the track is not decoded yet */
  constructor(
    private readonly engine: CheckedEngine,
    private readonly locate: (snippet: LiveSnippet, searchSeconds: number) => Promise<number | null>,
  ) {}

  stop(): void {
    clearInterval(this.timer);
    this.run++;
  }

  start(): void {
    this.stop();
    const run = this.run;
    let offsets: number[] = [];
    let attempts = 0;
    let busy = false;
    const measure = async (): Promise<void> => {
      busy = true;
      const middle = offsets.sort((a, b) => a - b)[offsets.length >> 1];
      offsets = [];
      attempts++;
      const lead = await this.locate(this.engine.snippet(middle), attempts === 1 ? NEAR_SECONDS : FAR_SECONDS);
      busy = false;
      if (run !== this.run) return;
      if (lead !== null) this.engine.clockLead = Math.abs(lead) > NOISE_SECONDS ? lead : 0;
      if (lead !== null || attempts >= ATTEMPTS) this.stop();
    };
    this.timer = setInterval(() => {
      if (busy) return;
      // After a pause the snippet has to fill up again.
      if (!this.engine.playing) offsets = [];
      else if (offsets.push(this.engine.clockOffset) >= TICKS) {
        measure().catch((error: unknown) => {
          console.error('[subgrid] could not check the clock after a jump', error);
          this.stop();
        });
      }
    }, TICK_MS);
  }
}
