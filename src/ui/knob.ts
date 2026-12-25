import { h, svg } from './dom';

/** Sizes match the fixed positions on the deck. */
export type KnobSize = 'sm' | 'md' | 'lg';

/** The caller supplies both the scale and its readout. */
export interface KnobOptions {
  label: string;
  /** Shown after the label, dimmer, and read out with the value (for example "dB" or "%"). */
  unit?: string;
  value: number;
  defaultValue: number;
  min?: number;
  max?: number;
  /** sm 48 px for trim controls, md 72 px, lg 100 px for the controls that define the sound. */
  size?: KnobSize;
  /** Arc grows from 12 o'clock (EQ, filters, pan) instead of from the minimum. */
  bipolar?: boolean;
  /** Bipolar only: true while the value counts as neutral. The arc goes dark and the centre pip lights. */
  isCentre?: (value: number) => boolean;
  /** The neutral position means "off" (filter), so its text dims like a send at zero. */
  centreIsOff?: boolean;
  /** Ring of 27 LED dots around the knob (master volume). */
  dots?: boolean;
  /** Text on the cap: the number only, the unit belongs to the label. */
  format: (value: number) => string;
  onInput: (value: number) => void;
}

/** Geometry per size, in CSS px from the dial centre. */
interface KnobGeometry {
  dial: number;
  groove: number;
  grooveWidth: number;
  skirt: number;
  cap: number;
  tickFrom: number;
  tickTo: number;
  tickWidth: number;
  core: number;
}

const GEOMETRY: Record<KnobSize, KnobGeometry> = {
  sm: { dial: 48, groove: 22, grooveWidth: 2.5, skirt: 20.5, cap: 14.5, tickFrom: 16.25, tickTo: 19.25, tickWidth: 1, core: 1 },
  md: { dial: 72, groove: 34, grooveWidth: 3, skirt: 32.25, cap: 23.5, tickFrom: 25.5, tickTo: 30, tickWidth: 1.25, core: 1.25 },
  lg: { dial: 100, groove: 48, grooveWidth: 3.5, skirt: 46, cap: 36, tickFrom: 38.5, tickTo: 43.5, tickWidth: 1.5, core: 1.5 },
};

const KNOB_SWEEP = 270;
const KNOB_START = -135;
/** The volume dial spans 27 lights including both endpoints. */
export const KNOB_DOTS = 27;
/** The dot ring runs one dot past each end of the arc: 27 dots at 360 / 32 degrees. */
const DOT_PITCH = 11.25;
const DOT_START = -146.25;
/** Dot centres sit this far outside the groove centreline. */
const DOT_OFFSET = 8;
/** Room outside the dot centres for the dot radius and its halo. */
const DOT_MARGIN = 3;

function polar(centre: number, r: number, degrees: number): [number, number] {
  const a = (degrees * Math.PI) / 180;
  return [centre + r * Math.sin(a), centre - r * Math.cos(a)];
}

/** SVG path of the arc between two angles (degrees clockwise from 12 o'clock); empty when there is nothing to draw. */
export function arcPath(centre: number, r: number, from: number, to: number): string {
  const a0 = Math.min(from, to);
  const a1 = Math.max(from, to);
  if (a1 - a0 < 0.01) return '';
  const [x0, y0] = polar(centre, r, a0);
  const [x1, y1] = polar(centre, r, a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** Number of lit dots (0..KNOB_DOTS) for a normalised value. */
export function litDots(norm: number): number {
  return norm > 0.001 ? Math.round(norm * (KNOB_DOTS - 1)) + 1 : 0;
}

/**
 * Rotary control: drag vertically (Shift = fine), wheel, Up / Down, Home / Delete or
 * double-click to reset. The body is static art (groove, skirt, cap under one top light);
 * a change redraws the lit arc, the tick and the value at most once per animation frame.
 */
export class Knob {
  readonly el: HTMLDivElement;
  private value: number;
  private readonly min: number;
  private readonly max: number;
  private readonly centre: number;
  private readonly radius: number;
  private readonly arcs: SVGPathElement[];
  private readonly tick: SVGLineElement;
  private readonly text: HTMLElement;
  private readonly dotHalos: SVGCircleElement[] = [];
  private readonly dotCores: SVGCircleElement[] = [];
  private shownDots = -1;
  private renderQueued = false;

  constructor(private readonly options: KnobOptions) {
    this.min = options.min ?? 0;
    this.max = options.max ?? 1;
    this.value = options.value;
    const size = options.size ?? 'md';
    const g = GEOMETRY[size];
    const box = options.dots ? 2 * (g.groove + DOT_OFFSET + DOT_MARGIN) : g.dial;
    const c = box / 2;
    this.centre = c;
    this.radius = g.groove;

    const art = svg('svg', { width: box, height: box, viewBox: `0 0 ${box} ${box}`, 'aria-hidden': 'true' });
    this.tick = svg('line', { class: 'k-tick', x1: c, y1: c - g.tickTo, x2: c, y2: c - g.tickFrom, 'stroke-width': g.tickWidth });
    art.append(
      svg('circle', { class: 'k-lip', cx: c, cy: c, r: g.groove + g.grooveWidth / 2 + 0.5, stroke: 'url(#kLip)', 'stroke-width': 1 }),
      svg('circle', { class: 'k-groove', cx: c, cy: c, r: g.groove, 'stroke-width': g.grooveWidth }),
      svg('circle', { class: 'k-skirt', cx: c, cy: c, r: g.skirt, fill: 'url(#kSkirt)' }),
      svg('circle', { class: 'k-capshadow', cx: c, cy: c + 1.5, r: g.cap }),
      svg('circle', { class: 'k-cap', cx: c, cy: c, r: g.cap, fill: 'url(#kCap)' }),
      this.tick,
    );
    if (options.bipolar) art.append(svg('circle', { class: 'k-pip', cx: c, cy: c - (g.groove + g.grooveWidth / 2 + 4), r: 1 }));
    if (options.dots) art.append(...this.buildDots(c, g.groove + DOT_OFFSET));
    this.arcs = [
      svg('path', { class: 'k-halo', 'stroke-width': g.grooveWidth + 3.5 }),
      svg('path', { class: 'k-band', 'stroke-width': g.grooveWidth - 0.25 }),
      svg('path', { class: 'k-core', 'stroke-width': g.core }),
    ];
    art.append(...this.arcs);

    this.text = h('span', { class: 'knob-text' });
    const dial = h('div', { class: 'knob-dial', style: `width:${box}px;height:${box}px` }, art, this.text);
    // Shadow and light spill hug the knob body, which sits inside the dot ring.
    if (options.dots) dial.style.setProperty('--pad', `${(box - g.dial) / 2}px`);
    const label = h('div', { class: 'knob-label' }, options.label, options.unit ? h('span', { class: 'unit' }, options.unit) : null);
    this.el = h(
      'div',
      {
        class: `knob ${size}${options.dots ? ' has-dots' : ''}`,
        role: 'slider',
        tabindex: 0,
        'aria-label': options.label,
        'aria-orientation': 'vertical',
        'aria-valuemin': this.min,
        'aria-valuemax': this.max,
      },
      dial,
      label,
    );
    this.bind(dial);
    this.render();
  }

  get current(): number {
    return this.value;
  }

  setValue(value: number, emit = false): void {
    const v = Math.max(this.min, Math.min(this.max, value));
    if (v === this.value && !emit) return;
    this.value = v;
    this.queueRender();
    if (emit) this.options.onInput(v);
  }

  /** Holes, one blurred halo group and the cores: three groups, so the whole ring needs a single blur filter. */
  private buildDots(c: number, r: number): SVGGElement[] {
    const holes = svg('g', { class: 'k-holes' });
    const halos = svg('g', { class: 'k-dot-halos' });
    const cores = svg('g', { class: 'k-dot-cores' });
    for (let i = 0; i < KNOB_DOTS; i++) {
      const [x, y] = polar(c, r, DOT_START + DOT_PITCH * i);
      const cx = x.toFixed(2);
      const cy = y.toFixed(2);
      holes.append(svg('circle', { class: 'k-hole-lip', cx, cy: (y + 0.6).toFixed(2), r: 2 }), svg('circle', { class: 'k-hole', cx, cy, r: 2 }));
      const halo = svg('circle', { class: 'k-dot-halo', cx, cy, r: 2.9 });
      const core = svg('circle', { class: 'k-dot-core', cx, cy, r: 1.55 });
      this.dotHalos.push(halo);
      this.dotCores.push(core);
      halos.append(halo);
      cores.append(core);
    }
    return [holes, halos, cores];
  }

  private bind(dial: HTMLElement): void {
    let startY = 0;
    let startValue = 0;
    const range = this.max - this.min;
    dial.addEventListener('pointerdown', (event) => {
      dial.setPointerCapture(event.pointerId);
      startY = event.clientY;
      startValue = this.value;
      this.el.classList.add('is-dragging');
      // Keys go to the knob that was grabbed, but a grab is not keyboard use: no focus ring for it.
      // (The option is newer than TypeScript's DOM types.)
      this.el.focus({ focusVisible: false } as FocusOptions);
    });
    dial.addEventListener('pointermove', (event) => {
      if (!dial.hasPointerCapture(event.pointerId)) return;
      const scale = event.shiftKey ? 900 : 180;
      this.setValue(startValue + ((startY - event.clientY) / scale) * range, true);
    });
    const end = (event: PointerEvent) => {
      if (dial.hasPointerCapture(event.pointerId)) dial.releasePointerCapture(event.pointerId);
      this.el.classList.remove('is-dragging');
    };
    dial.addEventListener('pointerup', end);
    dial.addEventListener('pointercancel', end);
    dial.addEventListener('dblclick', () => this.setValue(this.options.defaultValue, true));
    dial.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        // Windows turns Shift + wheel into a horizontal scroll, so the fine step arrives on the other axis.
        const delta = event.shiftKey && event.deltaY === 0 ? event.deltaX : event.deltaY;
        this.setValue(this.value - Math.sign(delta) * range * (event.shiftKey ? 0.005 : 0.025), true);
      },
      { passive: false },
    );
    this.el.addEventListener('keydown', (event) => {
      const step = range * (event.shiftKey ? 0.005 : 0.025);
      if (event.key === 'ArrowUp') this.setValue(this.value + step, true);
      else if (event.key === 'ArrowDown') this.setValue(this.value - step, true);
      else if (event.key === 'Home' || event.key === 'Delete') this.setValue(this.options.defaultValue, true);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  /** Several input events can land in one frame; the art is redrawn once for all of them. */
  private queueRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private render(): void {
    const { options, centre } = this;
    const norm = (this.value - this.min) / (this.max - this.min);
    const angle = KNOB_START + KNOB_SWEEP * norm;
    const atCentre = !!options.bipolar && !!options.isCentre?.(this.value);
    const atMin = !options.bipolar && norm <= 0.001;
    const path = atCentre ? '' : arcPath(centre, this.radius, options.bipolar ? 0 : KNOB_START, angle);
    for (const arc of this.arcs) arc.setAttribute('d', path);
    this.tick.setAttribute('transform', `rotate(${angle.toFixed(2)} ${centre} ${centre})`);
    this.el.classList.toggle('is-centre', atCentre);
    this.el.classList.toggle('is-min', atMin || (atCentre && !!options.centreIsOff));

    const text = options.format(this.value);
    if (this.text.textContent !== text) this.text.textContent = text;
    this.el.setAttribute('aria-valuenow', this.value.toFixed(2));
    // Words such as OFF or KILL stand alone; a number is read with its unit.
    this.el.setAttribute('aria-valuetext', options.unit && /\d/.test(text) ? `${text} ${options.unit}` : text);

    if (options.dots) {
      const lit = litDots(norm);
      if (lit !== this.shownDots) {
        this.shownDots = lit;
        for (let i = 0; i < KNOB_DOTS; i++) {
          this.dotHalos[i].classList.toggle('is-on', i < lit);
          this.dotCores[i].classList.toggle('is-on', i < lit);
        }
      }
    }
  }
}
