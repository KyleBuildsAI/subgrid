import type { TrackAnalysis } from './analysis-core';
import type { GridOverride } from './features';

/** The owner's own tempo for a track: tapped by hand, halved or doubled. */

export interface Tap {
  /** When, in milliseconds. */
  at: number;
  /** What was heard at that moment, in seconds into the track. Null while it does not play. */
  position: number | null;
}

export const TAPS_NEEDED = 4;
/** A longer wait starts a new row of taps. */
export const TAP_PAUSE_MS = 2000;
export const MIN_BPM = 40;
export const MAX_BPM = 400;

const MAX_TAPS = 16;
/** Between two taps the track cannot have moved much more or less than the clock, unless it jumped. */
const JUMP_SECONDS = 0.25;
/** Hands are a few percent off. That close to the detected tempo, the detected one is meant. */
const TEMPO_TOLERANCE = 0.04;
/** That close to a detected beat, in beats, that beat is meant. */
const BEAT_TOLERANCE = 0.25;

/** The beat grid the analysis found. */
export function analysedGrid(track: Pick<TrackAnalysis, 'bpm' | 'beatOffset' | 'downbeat'> | null): GridOverride | null {
  return track?.bpm ? { bpm: track.bpm, offset: track.beatOffset, downbeat: track.downbeat } : null;
}

/** The row of taps with one more, or a new row after a pause or a jump. */
export function addTap(taps: readonly Tap[], tap: Tap): Tap[] {
  const last = taps[taps.length - 1];
  if (!last || tap.at - last.at > TAP_PAUSE_MS) return [tap];
  if ((last.position === null) !== (tap.position === null)) return [tap];
  if (last.position !== null && tap.position !== null) {
    const drift = tap.position - last.position - (tap.at - last.at) / 1000;
    if (Math.abs(drift) > JUMP_SECONDS) return [tap];
  }
  // A whole bar leaves at once, so the row still begins on the 1.
  return [...(taps.length === MAX_TAPS ? taps.slice(4) : taps), tap];
}

/** The straight line through the taps: when the first beat was, and how long a beat is. */
function fitBeats(taps: readonly Tap[]): { start: number; period: number } {
  const gaps = taps.slice(1).map((tap, i) => tap.at - taps[i].at);
  const typical = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  // A beat left out makes one gap twice as long.
  const beats = [0];
  for (const gap of gaps) beats.push(beats[beats.length - 1] + Math.max(1, Math.round(gap / typical)));
  const meanBeat = beats.reduce((a, b) => a + b, 0) / beats.length;
  const meanAt = taps.reduce((sum, tap) => sum + tap.at, 0) / taps.length;
  let rise = 0;
  let run = 0;
  taps.forEach((tap, i) => {
    rise += (beats[i] - meanBeat) * (tap.at - meanAt);
    run += (beats[i] - meanBeat) ** 2;
  });
  const period = rise / run;
  return { start: meanAt - meanBeat * period, period };
}

/**
 * The beat grid the taps describe, with the first tap on the 1. Null while there are too few taps.
 * Where the taps agree with the detected grid, its exact tempo and beats are used.
 */
export function gridFromTaps(taps: readonly Tap[], detected: GridOverride | null): GridOverride | null {
  if (taps.length < TAPS_NEEDED) return null;
  const { start, period } = fitBeats(taps);
  const tapped = 60_000 / period;
  if (!(tapped >= MIN_BPM && tapped <= MAX_BPM)) return null;
  const known = detected && [detected.bpm, detected.bpm / 2, detected.bpm * 2].find((bpm) => Math.abs(tapped - bpm) / bpm < TEMPO_TOLERANCE);
  const bpm = known || Math.round(tapped * 10) / 10;

  const heard = taps.filter((tap): tap is { at: number; position: number } => tap.position !== null);
  if (!heard.length) return withTempo(detected, bpm);
  let one = heard.reduce((sum, tap) => sum + tap.position - (tap.at - start) / 1000, 0) / heard.length;
  if (known && detected) {
    const beat = 60 / Math.max(known, detected.bpm);
    const nearest = detected.offset + Math.round((one - detected.offset) / beat) * beat;
    if (Math.abs(one - nearest) < beat * BEAT_TOLERANCE) one = nearest;
  }
  const bar = 240 / bpm;
  return { bpm, offset: ((one % bar) + bar) % bar, downbeat: 0 };
}

/** When the first bar with a 1 at or after the offset starts, in seconds. */
function firstOne(grid: GridOverride): number {
  return grid.offset + (grid.downbeat * 60) / grid.bpm;
}

/** Another tempo with the 1 at the same moment. */
function withTempo(grid: GridOverride | null, bpm: number): GridOverride {
  if (grid?.bpm === bpm) return grid;
  return { bpm, offset: grid ? firstOne(grid) : 0, downbeat: 0 };
}

/** The same bars at half or double tempo. Null outside the limits. */
export function scaleGrid(grid: GridOverride, factor: number): GridOverride | null {
  const bpm = Math.round(grid.bpm * factor * 1000) / 1000;
  return bpm < MIN_BPM || bpm > MAX_BPM ? null : withTempo(grid, bpm);
}

/** True when both have their beats and their 1 at the same moments. */
export function sameGrid(a: GridOverride | null, b: GridOverride | null): boolean {
  if (!a || !b) return a === b;
  if (a.bpm !== b.bpm) return false;
  const bars = ((firstOne(a) - firstOne(b)) * a.bpm) / 240;
  return Math.abs(bars - Math.round(bars)) < 0.001;
}
