import type { GridOverride } from '../../audio/features';
import type { DeckState } from '../dj-types';

/** Track seconds across one strip. Both strips cover the same time in the room.
 * At -100% there's no running clock, so keep the normal scale for hand cues. */
export function waveWindow(state: Pick<DeckState, 'audiblePosition' | 'tempo'>, heardSeconds: number) {
  const rate = 1 + state.tempo;
  const span = heardSeconds * (rate > 0 ? rate : 1);
  return { start: state.audiblePosition - span / 2, span };
}

/** The record travels with the hand, so dragging left brings later sound under the needle. */
export function scratchSeconds(travel: number, width: number, span: number): number {
  return width > 0 ? (-travel / width) * span : 0;
}

export function overviewTime(fraction: number, duration: number): number {
  return Math.max(0, Math.min(1, fraction)) * duration;
}

/** A page is two strips wide. At either edge we turn it by half a strip,
 * plus up to one frame of travel. Allow a little extra for a late frame. */
export function tileWindow(start: number, end: number, tileSeconds: number, duration: number) {
  const travel = (end - start) / 4 + 0.25;
  return {
    first: Math.max(0, Math.floor(start / tileSeconds)),
    limit: Math.ceil(Math.min(end, duration) / tileSeconds),
    warmFirst: Math.max(0, Math.floor((start - travel) / tileSeconds)),
    warmLimit: Math.ceil(Math.min(end + travel, duration) / tileSeconds),
  };
}

/** Seconds until the first 1 on this page, even when the reference beat comes later. */
export function barOffset(grid: GridOverride, start: number): number {
  const beat = 60 / grid.bpm;
  const bar = 4 * beat;
  const distance = grid.offset + grid.downbeat * beat - start;
  return distance - Math.floor(distance / bar) * bar;
}
