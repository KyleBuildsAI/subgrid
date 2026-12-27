import type { TrackAnalysis } from '../../audio/analysis-core';
import { h } from '../../ui/dom';
import { tileWindow } from './wave-window';

const TILE_FRAMES = 1024;
const SHADE_COUNT = 32;

/** The same low core and pale treble as the main deck. Resolve the palette once, outside update. */
export function waveInk(strip: HTMLElement) {
  const style = getComputedStyle(strip);
  const cssVar = (name: string) => style.getPropertyValue(name).trim();
  const channels = cssVar('--acid-rgb').split(',').map(Number);
  const shades = Array.from({ length: SHADE_COUNT }, (_, index) => {
    const mix = 0.15 + 0.6 * index / (SHADE_COUNT - 1);
    const colour = channels.map((channel) => Math.round(channel + (255 - channel) * mix));
    return `rgba(${colour.join(',')},0.55)`;
  });
  return { bass: cssVar('--acid'), shades };
}

export type WaveInk = ReturnType<typeof waveInk>;

/** Detail tiles carry one column per analysis frame. The overview keeps the highest
 * peak of every column so that even a very short attack survives a long mix. */
export function paintWave(canvas: HTMLCanvasElement, ink: WaveInk, analysis: TrackAnalysis, first: number, framesPerPixel: number): void {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not draw the deck waveform.');
  const middle = canvas.height / 2;
  const height = middle - 2;
  const frames = analysis.wavePeak.length;
  for (let column = 0; column < canvas.width; column++) {
    const start = first + Math.floor(column * framesPerPixel);
    if (start >= frames) break;
    const end = Math.min(frames, Math.max(start + 1, first + Math.floor((column + 1) * framesPerPixel)));
    let peak = 0;
    let bass = 0;
    let treble = 0;
    for (let frame = start; frame < end; frame++) {
      peak = Math.max(peak, analysis.wavePeak[frame]);
      bass += analysis.waveLow[frame];
      treble += analysis.waveHigh[frame] + analysis.waveMid[frame] * 0.5;
    }
    const outer = height * peak;
    const inner = Math.min(outer, height * 0.95 * bass / (end - start));
    const shade = Math.round(Math.min(1, treble / (end - start)) * (SHADE_COUNT - 1));
    context.fillStyle = ink.shades[shade];
    context.fillRect(column, middle - outer, 1, outer * 2);
    context.fillStyle = ink.bass;
    context.fillRect(column, middle - inner, 1, inner * 2);
  }
}

/** Only the page around the needle lives in memory, even for an hour-long mix.
 * A tempo change stretches the same columns. The ink never needs the tempo. */
export class WaveTiles {
  readonly el = h('div', { class: 'dj-wave-tiles' });
  private readonly tiles = new Map<number, HTMLCanvasElement>();
  private pending = 0;

  clear(): void {
    window.cancelIdleCallback(this.pending);
    this.tiles.clear();
    this.el.replaceChildren();
  }

  private tile(index: number, analysis: TrackAnalysis, ink: WaveInk): HTMLCanvasElement {
    const existing = this.tiles.get(index);
    if (existing) return existing;
    // Keep a CSS pixel per frame before scaling even as the strip sets its own height.
    const canvas = h('canvas', { width: TILE_FRAMES, height: 124, style: `width:${TILE_FRAMES}px` });
    paintWave(canvas, ink, analysis, index * TILE_FRAMES, 1);
    this.tiles.set(index, canvas);
    return canvas;
  }

  show(analysis: TrackAnalysis, ink: WaveInk, start: number, end: number, pixelsPerSecond: number): void {
    const seconds = TILE_FRAMES / analysis.frameRate;
    const { first, limit, warmFirst, warmLimit } = tileWindow(start, end, seconds, analysis.duration);
    for (const [index, canvas] of this.tiles) {
      if (index < first || index >= limit) canvas.remove();
      if (index < warmFirst || index >= warmLimit) this.tiles.delete(index);
    }
    for (let index = first; index < limit; index++) {
      const canvas = this.tile(index, analysis, ink);
      if (!canvas.parentElement) this.el.append(canvas);
      const left = (index * seconds - start) * pixelsPerSecond;
      canvas.style.transform = `translateX(${left}px) scaleX(${pixelsPerSecond / analysis.frameRate})`;
    }
    // During normal play the next page should already be painted when the clock
    // reaches it. Use spare time between frames, one tile at a time.
    window.cancelIdleCallback(this.pending);
    let next = warmFirst;
    const prepare = () => {
      while (next < warmLimit && this.tiles.has(next)) next++;
      if (next < warmLimit) {
        this.pending = window.requestIdleCallback(() => {
          this.tile(next++, analysis, ink);
          prepare();
        }, { timeout: 200 });
      }
    };
    prepare();
  }
}
