import type { DeckLoop } from '../dj-types';

/** Carry a rounded tenth across the minute boundary, including on the count down. */
export function clockText(seconds: number): string {
  const ticks = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 10)) : 0;
  const minutes = String(Math.floor(ticks / 600)).padStart(2, '0');
  const whole = String(Math.floor(ticks / 10) % 60).padStart(2, '0');
  return `${minutes}:${whole}.${ticks % 10}`;
}

export function tempoText(tempo: number): string {
  const amount = Math.round(Math.abs(tempo) * 10000);
  return `${tempo < 0 && amount ? '-' : '+'}${(amount / 100).toFixed(2)}%`;
}

export function beatText(beats: number): string {
  if (beats === 0.75) return '3/4';
  return beats < 1 ? `1/${1 / beats}` : String(beats);
}

export function loopText(loop: DeckLoop | null, nextBeats: number): string {
  if (!loop?.active) return beatText(nextBeats);
  if (loop.beats !== null) return beatText(loop.beats);
  // An IN/OUT pair can straddle any fraction of a beat, even on a track without a grid.
  const seconds = loop.end - loop.start;
  return seconds.toFixed(seconds < 10 ? 2 : seconds < 100 ? 1 : 0) + 's';
}

/** Peak level on a decibel scale, so equal steps of TRIM move the meter by equal steps. */
export function meterScale(peak: number): number {
  return peak > 0 ? Math.max(0, Math.min(1, 1 + 20 * Math.log10(peak) / 36)) : 0;
}

export function showText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
