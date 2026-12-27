import { h } from '../../ui/dom';
import { HOT_CUES, type DeckId, type DeckState, type DjDeck, type DjEngine } from '../dj-types';
import type { DjTrackInfo } from './dj-console';
import { EndWarning } from './end-warning';
import { finishHold, holdScratch, watchHold } from './holds';
import { clockText } from './readout';
import { paintWave, waveInk, WaveTiles, type WaveInk } from './wave-art';
import { barOffset, overviewTime, scratchSeconds, waveWindow } from './wave-window';

const WIDTH = 1568;
const ZOOM_SECONDS = [2, 4, 8, 16, 32];

/** A paused transform, as in WaveformView. Advancing it leaves the layer tree alone. */
function travel(element: HTMLElement, distance: string) {
  const animation = element.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${distance})` }], { duration: 1000, fill: 'both' });
  animation.pause();
  let shown = -1;
  return (fraction: number): void => {
    if (fraction === shown) return;
    animation.currentTime = 1000 * fraction;
    shown = fraction;
  };
}

function slider(name: string, title: string): HTMLElement {
  return h('div', { class: name, title, role: 'slider', 'aria-label': title, 'aria-valuemin': 0, 'aria-valuemax': 0, 'aria-valuenow': 0, tabindex: -1 });
}

class Strip {
  readonly el: HTMLElement;
  private readonly warning = new EndWarning();
  private ink?: WaveInk;
  private readonly tiles = new WaveTiles();
  private readonly grid = h('div', { class: 'dj-wave-grid' });
  private readonly loop = h('div', { class: 'dj-wave-loop' });
  private readonly flags = Array.from({ length: HOT_CUES + 1 }, (_, index) => {
    const label = index ? String.fromCharCode(64 + index) : 'CUE';
    return { detail: h('i', { class: 'dj-wave-flag' }, h('b', null, label)), overview: h('i'), seconds: null as number | null };
  });
  private readonly page = h('div', { class: 'dj-wave-page' }, this.tiles.el, this.grid, this.loop, ...this.flags.map((flag) => flag.detail));
  private readonly song = h('canvas', { width: WIDTH * 2, height: 36 });
  private readonly ahead = h('div', { class: 'dj-wave-ahead' });
  private readonly detail: HTMLElement;
  private readonly overview: HTMLElement;
  private readonly scroll = travel(this.page, '-50%');
  private readonly progress = travel(this.ahead, '100%');
  private info: DjTrackInfo | null = null;
  private duration = -1;
  private position = -1;
  private pageStart = 0;
  private span = 0;
  private loopIn: number | null = null;
  private loopOut: number | null = null;
  private loopActive = false;
  private release: (() => void) | null = null;

  constructor(private readonly deck: DjDeck, private readonly zoom: (direction: number, wheel?: boolean) => void) {
    const letter = deck.id.toUpperCase();
    this.detail = slider('dj-wave-detail', `Deck ${letter} waveform. Drag or use Left and Right to scratch. Wheel or +/- zooms both decks.`);
    this.overview = slider('dj-wave-overview', `Deck ${letter} overview. Click or use the arrows, Home and End to seek.`);
    this.detail.append(this.page, h('div', { class: 'dj-wave-head' }), h('b', { class: 'dj-wave-letter' }, letter));
    this.overview.append(this.song, ...this.flags.map((flag) => flag.overview), this.ahead);
    this.el = h('section', { class: 'dj-wave is-empty', 'data-deck': deck.id }, this.detail, this.overview);
    this.bind();
  }

  setTrack(info: DjTrackInfo | null, heardSeconds: number, sameSong: boolean): void {
    if (!sameSong) this.release?.();
    this.info = info;
    this.markDirty(heardSeconds);
  }

  markDirty(heardSeconds: number): void {
    this.ink = undefined;
    this.duration = -1;
    this.tiles.clear();
    // Pay for the first page and the overview on load or palette change.
    if (this.el.isConnected) this.update(heardSeconds);
  }

  private drawSong(duration: number, ink: WaveInk): void {
    if (!duration) this.release?.();
    this.duration = duration;
    this.position = -1;
    this.span = 0;
    this.el.classList.toggle('is-empty', !duration);
    for (const control of [this.detail, this.overview]) {
      control.tabIndex = duration ? 0 : -1;
      control.setAttribute('aria-disabled', String(!duration));
      control.setAttribute('aria-valuemax', String(duration));
      if (!duration) {
        control.setAttribute('aria-valuenow', '0');
        control.removeAttribute('aria-valuetext');
      }
    }
    this.song.width = WIDTH * 2;
    const analysis = this.info?.analysis;
    if (analysis && duration) paintWave(this.song, ink, analysis, 0, duration * analysis.frameRate / this.song.width);
  }

  /** Two windows of song under one window of glass. Recentre only when the
   * glass reaches the page edge. In between, all that moves is the page. */
  private drawPage(centre: number, span: number, ink: WaveInk): void {
    this.span = span;
    this.pageStart = centre - span;
    const scale = WIDTH / span;
    const end = centre + span;
    const info = this.info;
    if (info?.analysis) this.tiles.show(info.analysis, ink, this.pageStart, end, scale);
    const grid = info?.grid;
    this.grid.hidden = !grid || !(grid.bpm > 0);
    if (grid && grid.bpm > 0) {
      this.grid.style.setProperty('--first', `${barOffset(grid, this.pageStart) * scale}px`);
      this.grid.style.setProperty('--beat', `${60 / grid.bpm * scale}px`);
      this.grid.style.clipPath = `inset(0 ${Math.max(0, end - this.duration) * scale}px 0 ${Math.max(0, -this.pageStart) * scale}px)`;
    }
  }

  private drawMarks(state: Readonly<DeckState>, newPage: boolean): void {
    const scale = WIDTH / this.span;
    const loop = state.loop;
    if (newPage || this.loopIn !== (loop?.start ?? null) || this.loopOut !== (loop?.end ?? null) || this.loopActive !== !!loop?.active) {
      this.loopIn = loop?.start ?? null;
      this.loopOut = loop?.end ?? null;
      this.loopActive = !!loop?.active;
      this.loop.hidden = !loop;
      if (loop) {
        // A long loop at low speed could otherwise make a shadow millions of pixels wide.
        const left = Math.max(-8, (loop.start - this.pageStart) * scale);
        const right = Math.min(2 * WIDTH + 8, (loop.end - this.pageStart) * scale);
        this.loop.hidden = right <= left;
        this.loop.classList.toggle('is-active', loop.active);
        this.loop.style.transform = `translateX(${left}px)`;
        this.loop.style.width = `${Math.max(0, right - left)}px`;
      }
    }
    for (let index = 0; index < this.flags.length; index++) {
      const flag = this.flags[index];
      const seconds = index ? state.hotCues[index - 1] : state.cue;
      if (!newPage && flag.seconds === seconds) continue;
      flag.seconds = seconds;
      flag.detail.hidden = flag.overview.hidden = seconds === null;
      if (seconds !== null) {
        flag.detail.style.transform = `translateX(${(seconds - this.pageStart) * scale}px)`;
        flag.overview.style.transform = `translateX(${seconds / this.duration * WIDTH}px)`;
      }
    }
  }

  update(heardSeconds: number, nowMs?: number): void {
    const state = this.deck.state;
    if (nowMs !== undefined) this.overview.classList.toggle('is-dark', !this.warning.lit(state, nowMs));
    // A track can be prepared before the strip is attached and inherits its theme.
    const ink = this.ink ??= waveInk(this.el);
    const duration = this.info && state.loaded ? state.duration : 0;
    if (duration !== this.duration) this.drawSong(duration, ink);
    if (!duration) return;
    const { start, span } = waveWindow(state, heardSeconds);
    const newPage = span !== this.span || start < this.pageStart || start > this.pageStart + span;
    if (newPage) this.drawPage(state.audiblePosition, span, ink);
    this.drawMarks(state, newPage);
    this.scroll((start - this.pageStart) / span);
    this.progress(Math.max(0, Math.min(1, state.audiblePosition / duration)));
    const position = Math.floor(Math.max(0, Math.min(duration, state.audiblePosition)) * 10) / 10;
    if (position === this.position) return;
    this.position = position;
    const text = clockText(position);
    for (const control of [this.detail, this.overview]) {
      control.setAttribute('aria-valuenow', String(position));
      control.setAttribute('aria-valuetext', text);
    }
  }

  private bind(): void {
    this.el.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.zoom(event.deltaY || event.deltaX, true);
    }, { passive: false });

    for (const control of [this.detail, this.overview]) {
      const scratch = control === this.detail;
      let pointer: number | null = null;
      let key = '';
      let endScratch: (() => void) | null = null;
      let width = 0;
      let previous = 0;
      let stamp = 0;
      const release = () => {
        if (this.release !== release) return;
        this.release = null;
        finishHold(control);
        if (pointer !== null && control.hasPointerCapture(pointer)) control.releasePointerCapture(pointer);
        pointer = null;
        key = '';
        endScratch?.();
        endScratch = null;
      };
      const begin = () => {
        this.release = release;
        watchHold(control, release);
        if (scratch) endScratch = holdScratch(this.deck, 'ring');
      };
      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointer) return;
        if (scratch) {
          this.deck.scratchBy(scratchSeconds(event.clientX - previous, width, this.span), (event.timeStamp - stamp) / 1000);
          stamp = event.timeStamp;
          previous = event.clientX;
        } else {
          this.deck.seek(overviewTime((event.clientX - previous) / width, this.duration));
        }
      };
      control.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || this.release || this.duration <= 0) return;
        const bounds = control.getBoundingClientRect();
        width = bounds.width;
        if (!width) return;
        pointer = event.pointerId;
        control.setPointerCapture(pointer);
        previous = scratch ? event.clientX : bounds.left;
        stamp = event.timeStamp;
        begin();
        if (!scratch) move(event);
      });
      control.addEventListener('pointermove', move);
      const end = (event: PointerEvent) => {
        if (event.pointerId === pointer) release();
      };
      control.addEventListener('pointerup', end);
      control.addEventListener('pointercancel', end);
      control.addEventListener('lostpointercapture', end);
      control.addEventListener('keydown', (event) => {
        if (this.duration <= 0 || event.ctrlKey || event.altKey || event.metaKey) return;
        const pressed = event.key;
        const direction = pressed === 'ArrowRight' || pressed === 'ArrowUp' ? 1 : pressed === 'ArrowLeft' || pressed === 'ArrowDown' ? -1 : 0;
        if (pressed === '+' || pressed === '=' || pressed === '-') {
          this.zoom(pressed === '-' ? 1 : -1);
        } else if (pressed === 'Home' || pressed === 'End') {
          if (!this.release) this.deck.seek(pressed === 'Home' ? 0 : this.duration);
        } else if (direction) {
          if (scratch && (!this.release || key === pressed)) {
            if (!key) begin();
            key = pressed;
            this.deck.scratchBy(direction * (event.shiftKey ? 0.005 : 0.05));
          } else if (!this.release) {
            this.deck.seek(Math.min(this.duration, Math.max(0, this.deck.state.audiblePosition + direction * (event.shiftKey ? 0.1 : 1))));
          }
        } else return;
        event.preventDefault();
        event.stopPropagation();
      });
      control.addEventListener('keyup', (event) => { if (event.key === key) release(); });
      control.addEventListener('blur', () => { if (key) release(); });
    }
  }
}

export class DjWaves {
  readonly el: HTMLElement;
  private readonly strips: Record<DeckId, Strip>;
  private zoomIndex = ZOOM_SECONDS.indexOf(8);

  constructor(engine: DjEngine) {
    let wheelDistance = 0;
    const zoom = (distance: number, wheel = false) => {
      let steps = distance;
      if (wheel) {
        wheelDistance += distance;
        steps = Math.trunc(wheelDistance / 100);
        wheelDistance -= steps * 100;
      }
      this.zoomIndex = Math.max(0, Math.min(ZOOM_SECONDS.length - 1, this.zoomIndex + steps));
    };
    this.strips = { a: new Strip(engine.decks.a, zoom), b: new Strip(engine.decks.b, zoom) };
    this.el = h('div', { class: 'dj-waves' }, this.strips.a.el, this.strips.b.el);
  }

  setTrack(id: DeckId, info: DjTrackInfo | null, sameSong = false): void {
    this.strips[id].setTrack(info, ZOOM_SECONDS[this.zoomIndex], sameSong);
  }

  markDirty(): void {
    this.strips.a.markDirty(ZOOM_SECONDS[this.zoomIndex]);
    this.strips.b.markDirty(ZOOM_SECONDS[this.zoomIndex]);
  }

  update(nowMs: number): void {
    const seconds = ZOOM_SECONDS[this.zoomIndex];
    this.strips.a.update(seconds, nowMs);
    this.strips.b.update(seconds, nowMs);
  }
}
