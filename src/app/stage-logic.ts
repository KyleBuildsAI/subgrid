import { MILK_TICK_RATE, type FpsCap } from '../milk/milk-types';
import { RateGate } from '../ui/frame-pacing';
import { NATIVE_SCENES } from '../viz/scene-info';
import type { StagePreset } from './link';
import type { CueLook, StageVisual, Transition, TransitionStyle } from './visual';

/** The selector and the output link still address scenes by index. */
export function nativeVisual(scene: number): StageVisual {
  const entry = NATIVE_SCENES[scene];
  return { kind: 'scene', id: `scene:${entry.slug}`, name: entry.name, scene };
}

/** Keep the transferred files with their preset, outside the stage readout. */
export function presetVisual(preset: StagePreset): StageVisual {
  return { kind: 'preset', id: preset.id, name: preset.name, preset };
}

/** Seconds for a direct selection in either window. */
export const PICK_SECONDS = 0.6;

/** Identical choices in both windows until the director sends transitions over the link. */
export function selection(seconds = PICK_SECONDS): Transition {
  return { style: seconds > PICK_SECONDS ? 'melt' : 'zoom', seconds, landing: 0.5, direction: 1, seed: 0.5 };
}

/** Protect B first. When B is native, keep a live preset in A moving too. */
export function idleDeck(incoming: number | undefined, outgoing?: number): 0 | 1 {
  return (incoming ?? outgoing) === 0 ? 1 : 0;
}

/** Overtaking resolves the old request immediately, even when a driver is still compiling. */
export class StageTicket<T> {
  resolve!: (value: T | false) => void;
  reject!: (error: Error) => void;
  readonly result = new Promise<T | false>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });
}

/** Elapsed wall time in a mix, independent of dropped frames and simulation caps. */
export function progressAt(startMs: number, nowMs: number, transition: Transition): number {
  const length = transition.seconds * 1000;
  if (transition.style === 'cut' || length <= 0 || nowMs + ROUNDING_MS >= startMs + length) return 1;
  const elapsed = nowMs - startMs;
  // The exact beat must be on B even when the frame timestamp rounded down a few ulps.
  if (Math.abs(elapsed - transition.landing * length) < ROUNDING_MS) return transition.landing;
  return Math.max(0, elapsed / length);
}

/** Fast attacks on rhythmic effects. The long dissolves ease at both ends. */
export function ease(style: TransitionStyle, p: number): number {
  switch (style) {
    case 'cut': return p > 0 ? 1 : 0;
    case 'slam':
    case 'whip':
    case 'shock':
    case 'slice': return 1 - (1 - p) ** 3;
    default: return p * p * (3 - 2 * p);
  }
}

/** Six time constants leave less than 0.25% of the impact at the end of the release. */
const RELEASE = 6;
const TAIL = Math.exp(-RELEASE);
/** Duration in seconds of the single hot accent on the drop. */
const FLASH_SECONDS = 0.09;

/** Strength of the lens pull on A or the settling lens on B, with exact endpoints. */
export function slamAmount(p: number, landing: number): number {
  if (p < landing) return (p / landing) ** 2;
  if (p >= 1) return 0;
  return (Math.exp(-RELEASE * (p - landing) / (1 - landing)) - TAIL) / (1 - TAIL);
}

/** Fraction of the palette's hot colour allowed on this frame. */
export function flashAt(p: number, transition: Transition): number {
  if (transition.style !== 'slam' || p < transition.landing || p <= 0 || p >= 1) return 0;
  const age = (p - transition.landing) * transition.seconds;
  return 0.5 * Math.max(0, 1 - age / FLASH_SECONDS) ** 2;
}

/** Seconds before the outgoing trails have decayed enough to judge a preset. */
export const WARM_SECONDS = 2.5;
/** Seconds a direct request must give the feedback loop before putting it on screen. */
export const QUICK_SECONDS = 0.25;
/** Delay between looks, in seconds. Start in the last 1.5 s, after the seed has faded. */
const GLANCE_INTERVAL = 0.25;
const FIRST_GLANCE = WARM_SECONDS - 6 * GLANCE_INTERVAL;
/** Timestamps in milliseconds can have sub-microsecond rounding error. */
const ROUNDING_MS = 0.00001;

/** Accumulate only time the engine can actually simulate, never a pause or a stalled tab. */
export class WarmClock {
  private readonly gate = new RateGate(MILK_TICK_RATE);
  private lastMs = Number.NaN;
  private elapsedMs = 0;
  private nextGlance = FIRST_GLANCE * 1000;

  get started(): boolean { return Number.isFinite(this.lastMs); }
  get quick(): boolean { return this.elapsedMs + ROUNDING_MS >= QUICK_SECONDS * 1000; }
  get done(): boolean { return this.elapsedMs + ROUNDING_MS >= WARM_SECONDS * 1000; }

  due(nowMs: number): boolean {
    return !this.done && this.gate.due(nowMs);
  }

  advance(nowMs: number): void {
    if (this.started) this.elapsedMs += Math.max(0, Math.min(nowMs - this.lastMs, 2000 / MILK_TICK_RATE));
    this.lastMs = nowMs;
  }

  sample(): boolean {
    if (this.elapsedMs + ROUNDING_MS < this.nextGlance) return false;
    this.nextGlance += GLANCE_INTERVAL * 1000;
    return true;
  }
}

/** All three channels must be within the top six percent to count as blown out. */
const WHITE_LEVEL = 240;

/** Mean absolute RGB change, ignoring alpha, in units of full scale. */
export function motionBetween(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.min(a.length, b.length);
  let total = 0;
  for (let i = 0; i < length; i += 4) {
    total += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return length ? total / (length / 4 * 3 * 255) : 0;
}

/** Keep peaks of light and motion, but count white only if it persists between beats. */
export function cueLook(glances: readonly Uint8Array[]): CueLook {
  let lit = 0;
  let white = glances.length ? 1 : 0;
  let motion = 0;
  for (let i = 0; i < glances.length; i++) {
    const rgba = glances[i];
    let blown = 0;
    for (let j = 0; j < rgba.length; j += 4) {
      if (Math.min(rgba[j], rgba[j + 1], rgba[j + 2]) >= WHITE_LEVEL) blown++;
    }
    lit = Math.max(lit, litShare(rgba));
    white = Math.min(white, rgba.length ? blown * 4 / rgba.length : 0);
    if (i > 0) motion = Math.max(motion, motionBetween(glances[i - 1], rgba));
  }
  return { lit, white, motion };
}

/**
 * Limit on presented frames per second as an accumulator frame-skip: the animation loop runs at
 * the display rate and frames that are not due are dropped whole. No timer is involved, so the
 * frames that are presented stay on the display's own cadence.
 */
export class FrameCap {
  private cap: FpsCap = 0;
  private gate: RateGate | null = null;

  /** 0 follows the display. */
  set(cap: FpsCap): void {
    if (cap === this.cap) return;
    this.cap = cap;
    this.gate = cap > 0 ? new RateGate(cap) : null;
  }

  get value(): FpsCap {
    return this.cap;
  }

  /** Whether the animation frame with this timestamp is presented. Call once per animation frame. */
  allows(nowMs: number): boolean {
    return this.gate ? this.gate.due(nowMs) : true;
  }
}

/** Backing dimensions of a canvas, in device pixels. */
export interface PixelSize {
  width: number;
  height: number;
}

/** The parts of a ResizeObserverEntry that size a canvas. */
export interface ObservedBox {
  devicePixelContentBoxSize?: ReadonlyArray<{ inlineSize: number; blockSize: number }>;
  contentRect: { width: number; height: number };
}

/**
 * Backing-store size of a canvas in device pixels. The browser's own device-pixel box is exact;
 * CSS size times the device pixel ratio is only right up to rounding, so it is the fallback.
 */
export function devicePixelSize(entry: ObservedBox, devicePixelRatio: number): PixelSize {
  const box = entry.devicePixelContentBoxSize?.[0];
  const ratio = devicePixelRatio > 0 && Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1;
  const width = box ? box.inlineSize : entry.contentRect.width * ratio;
  const height = box ? box.blockSize : entry.contentRect.height * ratio;
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

/** A pixel counts as lit when its brightest channel is above this (of 255). The stage background is 4. */
export const LIT_LEVEL = 24;

/** Share of the pixels of an RGBA image that are lit, 0..1. A black picture gives 0. */
export function litShare(rgba: ArrayLike<number>): number {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels === 0) return 0;
  let lit = 0;
  for (let i = 0; i < pixels * 4; i += 4) {
    if (rgba[i] > LIT_LEVEL || rgba[i + 1] > LIT_LEVEL || rgba[i + 2] > LIT_LEVEL) lit++;
  }
  return lit / pixels;
}
