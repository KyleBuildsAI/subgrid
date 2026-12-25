import type { TrackAnalysis } from '../audio/analysis-core';
import type { GridOverride } from '../audio/features';
import { cssVar, h } from './dom';

type Mode = 'empty' | 'loading' | 'analysed' | 'live';

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [157, 255, 30];
}

/** Length of the cover's animation timeline. Any length works: the animation never runs, its time is set. */
const TRAVEL_MS = 1000;

/**
 * Track overview: band-coloured peaks, bar grid, drop markers, playhead and scrubbing.
 *
 * The waveform is drawn once, bright, and stays untouched while the track plays. The part that
 * has not been played lies under a cover in the strip's own colour, which dims it; the cover's
 * left edge carries the playhead line. Playback moves that one layer and repaints nothing.
 *
 * The cover is moved by setting the time of a paused animation, not by writing its transform:
 * Chromium rebuilds its whole layer list after a style write to transform (about a millisecond
 * here), while a change that comes from an animation goes straight to the compositor.
 */
export class WaveformView {
  private readonly canvas = h('canvas');
  private readonly ahead = h('div', { class: 'wave-ahead' });
  private readonly cueMark = h('i', { class: 'wave-cue' });
  private readonly label = h('div', { class: 'wave-label' }, 'NO TRACK');
  private readonly travel: Animation;
  /** Container size in CSS px, kept current by the ResizeObserver so update() never asks for layout. */
  private width = 0;
  private height = 0;
  private analysis: TrackAnalysis | null = null;
  private grid: GridOverride | null = null;
  private duration = 0;
  private cue: number | null = null;
  private mode: Mode = 'empty';
  /** Playhead position in device pixels at the last move. */
  private lastX = -1;
  private dirty = true;
  onSeek: ((seconds: number) => void) | null = null;

  constructor(private readonly container: HTMLElement) {
    this.cueMark.hidden = true;
    container.classList.add('is-empty');
    container.append(this.canvas, h('div', { class: 'wave-overlay' }, this.ahead, this.cueMark), this.label);
    this.travel = this.ahead.animate([{ transform: 'translateX(0%)' }, { transform: 'translateX(100%)' }], { duration: TRAVEL_MS, fill: 'both' });
    this.travel.pause();
    new ResizeObserver((entries) => {
      const box = entries[entries.length - 1].contentRect;
      this.width = box.width;
      this.height = box.height;
      this.markDirty();
    }).observe(container);
    this.bindSeek();
  }

  setLoading(duration: number): void {
    this.setMode('loading');
    this.analysis = null;
    this.duration = duration;
    this.cue = null;
    this.label.textContent = 'ANALYSING';
    this.markDirty();
  }

  setAnalysis(analysis: TrackAnalysis, duration: number, grid: GridOverride | null): void {
    this.setMode('analysed');
    this.analysis = analysis;
    this.duration = duration || analysis.duration;
    this.grid = grid;
    this.label.textContent = '';
    this.markDirty();
  }

  setLive(duration: number, reason: string): void {
    this.setMode('live');
    this.analysis = null;
    this.duration = duration;
    this.label.textContent = reason;
    this.markDirty();
  }

  setDuration(duration: number): void {
    if (duration > 0 && Math.abs(duration - this.duration) > 0.01) {
      this.duration = duration;
      this.markDirty();
    }
  }

  setGrid(grid: GridOverride | null): void {
    this.grid = grid;
    this.markDirty();
  }

  setCue(seconds: number | null): void {
    this.cue = seconds;
    this.placeCue();
  }

  clear(): void {
    this.setMode('empty');
    this.analysis = null;
    this.duration = 0;
    this.cue = null;
    this.label.textContent = 'NO TRACK';
    this.markDirty();
  }

  /** Call after a theme change. */
  markDirty(): void {
    this.dirty = true;
    this.lastX = -1;
  }

  /** Moves the playhead. Cheap to call often: it only acts when the playhead reaches a new device pixel. */
  update(position: number): void {
    const { width, height } = this;
    if (width < 2 || height < 2) return;
    if (this.dirty) this.redraw(width, height);
    const deviceWidth = this.canvas.width;
    const x = this.duration > 0 ? Math.round(Math.max(0, Math.min(1, position / this.duration)) * deviceWidth) : 0;
    if (x === this.lastX) return;
    this.lastX = x;
    this.travel.currentTime = (x / deviceWidth) * TRAVEL_MS;
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.container.classList.toggle('is-empty', mode === 'empty');
  }

  private placeCue(): void {
    const visible = this.cue !== null && this.duration > 0 && this.width > 0;
    this.cueMark.hidden = !visible;
    if (visible) this.cueMark.style.transform = `translateX(${(((this.cue as number) / this.duration) * this.width).toFixed(2)}px)`;
  }

  private bindSeek(): void {
    const seekAt = (event: PointerEvent) => {
      if (this.duration <= 0) return;
      const rect = this.container.getBoundingClientRect();
      const u = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      this.onSeek?.(u * this.duration);
    };
    this.container.addEventListener('pointerdown', (event) => {
      this.container.setPointerCapture(event.pointerId);
      seekAt(event);
    });
    this.container.addEventListener('pointermove', (event) => {
      if (this.container.hasPointerCapture(event.pointerId)) seekAt(event);
    });
    const end = (event: PointerEvent) => {
      if (this.container.hasPointerCapture(event.pointerId)) this.container.releasePointerCapture(event.pointerId);
    };
    this.container.addEventListener('pointerup', end);
    this.container.addEventListener('pointercancel', end);
  }

  /** Draws the waveform. Runs after a resize, a new analysis or grid, or a palette change, never per frame. */
  private redraw(width: number, height: number): void {
    this.dirty = false;
    this.placeCue();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(width * dpr);
    const H = Math.round(height * dpr);
    this.canvas.width = W;
    this.canvas.height = H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const [r, g, b] = hexToRgb(cssVar('--acid') || '#9dff1e');
    ctx.clearRect(0, 0, W, H);
    const mid = H / 2;

    if (this.mode === 'analysed' && this.analysis) {
      this.drawPeaks(ctx, W, H, [r, g, b]);
      this.drawGrid(ctx, W, H, dpr, [r, g, b]);
    } else {
      ctx.fillStyle = `rgba(${r},${g},${b},0.35)`;
      ctx.fillRect(0, mid - dpr, W, 2 * dpr);
      if (this.mode === 'loading') {
        ctx.fillStyle = `rgba(${r},${g},${b},0.15)`;
        for (let x = 0; x < W; x += 6 * dpr) ctx.fillRect(x, mid - 10 * dpr, 2 * dpr, 20 * dpr);
      }
    }
  }

  private drawPeaks(ctx: CanvasRenderingContext2D, W: number, H: number, rgb: [number, number, number]): void {
    const a = this.analysis;
    if (!a) return;
    const frames = a.wavePeak.length;
    const mid = H / 2;
    const span = mid - 4;
    const [r, g, b] = rgb;
    const total = this.duration > 0 ? this.duration : a.duration;
    for (let x = 0; x < W; x++) {
      const f0 = Math.floor(((x / W) * total * a.frameRate));
      const f1 = Math.max(f0 + 1, Math.floor((((x + 1) / W) * total * a.frameRate)));
      let peak = 0;
      let low = 0;
      let high = 0;
      let count = 0;
      for (let f = f0; f < f1 && f < frames; f++) {
        if (a.wavePeak[f] > peak) peak = a.wavePeak[f];
        low += a.waveLow[f];
        high += a.waveHigh[f] + a.waveMid[f] * 0.5;
        count++;
      }
      if (count === 0) continue;
      low /= count;
      high = Math.min(1, high / count);
      const outer = peak * span;
      const inner = Math.min(outer, low * span * 0.95);
      const mix = 0.15 + high * 0.6;
      ctx.fillStyle = `rgba(${Math.round(r + (255 - r) * mix)},${Math.round(g + (255 - g) * mix)},${Math.round(b + (255 - b) * mix)},0.55)`;
      ctx.fillRect(x, mid - outer, 1, outer * 2);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, mid - inner, 1, inner * 2);
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D, W: number, H: number, dpr: number, rgb: [number, number, number]): void {
    const a = this.analysis;
    const total = this.duration > 0 ? this.duration : a?.duration ?? 0;
    if (!a || total <= 0) return;
    const [r, g, b] = rgb;
    const grid = this.grid;
    if (grid && grid.bpm > 0) {
      const beat = 60 / grid.bpm;
      const bar = beat * 4;
      let first = grid.offset + grid.downbeat * beat;
      first -= Math.ceil(first / bar) * bar;
      ctx.font = `${10 * dpr}px "Tektur Variable", sans-serif`;
      let index = 0;
      for (let t = first; t < total; t += bar, index++) {
        if (t < 0) continue;
        const x = Math.round((t / total) * W);
        const phrase = index % 16 === 0;
        ctx.fillStyle = phrase ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.14)';
        const tickH = phrase ? 10 * dpr : 5 * dpr;
        ctx.fillRect(x, 0, Math.max(1, dpr * 0.75), tickH);
        ctx.fillRect(x, H - tickH, Math.max(1, dpr * 0.75), tickH);
        if (phrase && index > 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.4)';
          ctx.fillText(String(index + 1), x + 3 * dpr, H - 4 * dpr);
        }
      }
    }
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.font = `600 ${10 * dpr}px "Tektur Variable", sans-serif`;
    for (const drop of a.drops) {
      const x = Math.round((drop / total) * W);
      ctx.beginPath();
      ctx.moveTo(x - 6 * dpr, 0);
      ctx.lineTo(x + 6 * dpr, 0);
      ctx.lineTo(x, 8 * dpr);
      ctx.closePath();
      ctx.fill();
      ctx.fillText('DROP', x + 8 * dpr, 10 * dpr);
    }
  }
}
