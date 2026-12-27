import { h } from '../../ui/dom';
import { finishHold, watchHold } from './holds';

interface FaderScale {
  min: number;
  max: number;
  horizontal?: boolean;
  tempo?: boolean;
}

interface FaderOptions extends FaderScale {
  label: string;
  defaultValue: number;
  format: (value: number) => string;
  onInput: (value: number) => void;
}

function limit(position: number): number {
  return Math.max(0, Math.min(1, position));
}

/** The first stop is the top or left. Only a channel opens towards the top. */
export function faderPosition(value: number, scale: FaderScale): number {
  const fraction = limit((value - scale.min) / (scale.max - scale.min));
  return scale.horizontal || scale.tempo ? fraction : 1 - fraction;
}

export function faderValue(position: number, scale: FaderScale, detent = 0): number {
  if (scale.tempo && Math.abs(position - 0.5) <= detent) return 0;
  const fraction = scale.horizontal || scale.tempo ? position : 1 - position;
  return scale.min + limit(fraction) * (scale.max - scale.min);
}

/** Like the waveform cover, the cap rides a paused animation of the length of its slot. */
export class Fader {
  readonly el: HTMLElement;
  private readonly travel: Animation;
  private readonly scale: FaderScale;
  private value: number;
  private dragging = false;
  private pendingUntil = 0;

  constructor(private readonly options: FaderOptions) {
    const { horizontal, tempo, label } = options;
    this.scale = { ...options };
    this.value = options.defaultValue;
    const ticks = Array.from({ length: 21 }, () => h('i'));
    const cap = h('div', { class: 'dj-fader-cap' });
    const slide = h('div', { class: 'dj-fader-slide' }, cap);
    const slot = h('div', { class: 'dj-fader-slot', 'aria-hidden': 'true' }, h('div', { class: 'dj-fader-ticks' }, ...ticks), slide);
    this.el = h('div', {
      class: `dj-fader${horizontal ? ' is-horizontal' : ''}${tempo ? ' is-tempo' : ''}`,
      role: 'slider', tabindex: 0, 'aria-label': label, 'aria-orientation': horizontal ? 'horizontal' : 'vertical',
      'aria-valuemin': options.min, 'aria-valuemax': options.max,
    }, slot);
    const move = horizontal ? 'translateX' : 'translateY';
    this.travel = slide.animate([{ transform: move + '(0%)' }, { transform: move + '(100%)' }], { duration: 1000, fill: 'both' });
    this.travel.pause();
    this.render();
    this.bind(slot, cap);
  }

  setRange(min: number, max: number): void {
    if (min === this.scale.min && max === this.scale.max) return;
    this.scale.min = min;
    this.scale.max = max;
    this.el.setAttribute('aria-valuemin', String(min));
    this.el.setAttribute('aria-valuemax', String(max));
    this.render();
  }

  setValue(value: number): void {
    // A report can still describe an earlier wheel step, even after the hand has lifted.
    if (this.pendingUntil) {
      if (Math.abs(value - this.value) < 1e-8 || performance.now() >= this.pendingUntil) this.pendingUntil = 0;
      else return;
    }
    if (this.dragging || this.value === value) return;
    this.value = value;
    this.render();
  }

  private bounded(value: number): number {
    return Math.max(this.scale.min, Math.min(this.scale.max, value));
  }

  private render(): void {
    this.travel.currentTime = faderPosition(this.value, this.scale) * 1000;
    const text = this.options.format(this.value);
    // Sync can run beyond either stop. Only the cap and its slider coordinate are bounded.
    this.el.setAttribute('aria-valuenow', String(this.bounded(this.value)));
    this.el.setAttribute('aria-valuetext', text);
    this.el.title = `${this.options.label} ${text} · Shift for fine control · Double-click to reset`;
  }

  private input(value: number): void {
    const next = this.bounded(value);
    if (next === this.value) return;
    this.value = next;
    if (this.scale.tempo) this.pendingUntil = performance.now() + 200;
    this.render();
    this.options.onInput(next);
  }

  private bind(slot: HTMLElement, cap: HTMLElement): void {
    const { el, scale } = this;
    let pointer: number | null = null;
    let last = 0;
    let position = 0;
    let length = 0;
    const coordinate = (event: PointerEvent) => scale.horizontal ? event.clientX : event.clientY;
    const drag = (event: PointerEvent) => {
      const next = coordinate(event);
      // Keep the continuous position through the centre click so even a slow drag can leave it.
      position = limit(position + (next - last) / length / (event.shiftKey ? 10 : 1));
      last = next;
      this.input(faderValue(position, scale, event.shiftKey ? 0 : 0.018));
    };
    const release = () => {
      if (!finishHold(el)) return;
      const captured = pointer;
      pointer = null;
      this.dragging = false;
      el.classList.remove('is-dragging');
      if (captured !== null && el.hasPointerCapture(captured)) el.releasePointerCapture(captured);
    };
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || pointer !== null) return;
      const bounds = slot.getBoundingClientRect();
      length = scale.horizontal ? bounds.width : bounds.height;
      if (length <= 0) return;
      pointer = event.pointerId;
      el.setPointerCapture(pointer);
      this.dragging = true;
      watchHold(el, release);
      el.focus({ focusVisible: false } as FocusOptions);
      el.classList.add('is-dragging');
      last = coordinate(event);
      position = faderPosition(this.value, scale);
      if (event.target !== cap && !event.shiftKey) {
        position = (last - (scale.horizontal ? bounds.left : bounds.top)) / length;
        drag(event);
      }
    });
    el.addEventListener('pointermove', (event) => {
      if (event.pointerId === pointer) drag(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      el.addEventListener(type, (event) => {
        if (event.pointerId === pointer) release();
      });
    }
    const step = (direction: number, fine: boolean) => {
      const increment = scale.tempo ? 0.001 : (scale.max - scale.min) * 0.01;
      this.input(Number((this.bounded(this.value) + direction * increment / (fine ? 10 : 1)).toFixed(6)));
    };
    const up = scale.tempo ? -1 : 1;
    el.addEventListener('wheel', (event) => {
      event.preventDefault();
      const delta = event.shiftKey && !event.deltaY ? event.deltaX : event.deltaY;
      step(-Math.sign(delta) * up, event.shiftKey);
    }, { passive: false });
    el.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowUp') step(up, event.shiftKey);
      else if (event.key === 'ArrowDown') step(-up, event.shiftKey);
      else if (event.key === 'ArrowRight') step(1, event.shiftKey);
      else if (event.key === 'ArrowLeft') step(-1, event.shiftKey);
      else if (event.key === 'Home') this.input(scale.min);
      else if (event.key === 'End') this.input(scale.max);
      else if (event.key === 'Delete') this.input(this.options.defaultValue);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    el.addEventListener('dblclick', () => this.input(this.options.defaultValue));
  }
}
