import { h, layerOpacity, svg, type Child } from './dom';
import { icon, type IconName } from './icons';

/**
 * The control set: LED toggles, round and mini buttons, the play button, step LEDs, pills, the
 * level meter and the window buttons. Everything is static vector art that is painted once; state
 * changes are class toggles, and the two audio-driven parts (play glow, meter) change by opacity
 * alone. Knobs live in knob.ts and share the paint servers installed here.
 */

const DEFS_ID = 'control-paint-servers';

interface GradientStop {
  offset: number;
  /** A colour, or a CSS variable so the gradient follows the palette. */
  color: string;
  opacity?: number;
}

function gradientStops(stops: GradientStop[]): SVGStopElement[] {
  return stops.map((stop) => {
    const el = svg('stop', { offset: stop.offset, 'stop-opacity': stop.opacity });
    // Set through the style object so var() resolves against the document theme.
    el.style.setProperty('stop-color', stop.color);
    return el;
  });
}

function verticalGradient(id: string, stops: GradientStop[]): SVGLinearGradientElement {
  const el = svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  el.append(...gradientStops(stops));
  return el;
}

/**
 * Adds the gradients that knobs, buttons and LEDs reference by id. They use bounding-box units,
 * so one definition serves every size. Their colours are the material properties of controls.css
 * (--skirt-*, --face-*, --lip), the same ones the CSS caps are painted with, so a knob and a pill
 * cannot drift apart. Ids are document-wide: call this once, before building controls.
 */
export function installDefs(): void {
  if (document.getElementById(DEFS_ID)) return;
  const lens = svg('radialGradient', { id: 'kLens', cx: 0.5, cy: 0.45, r: 0.6 });
  lens.append(...gradientStops([{ offset: 0, color: 'var(--acid-hot)' }, { offset: 0.75, color: 'var(--acid)' }, { offset: 1, color: 'var(--acid)' }]));
  // Unlit lens of an LED: the caps' material as a dome, with the light's reflection near its top.
  // The scene dots of the stage are painted with the same stops (controls.css).
  const dome = svg('radialGradient', { id: 'kDome', cx: 0.5, cy: 0.3, r: 0.7 });
  dome.append(
    ...gradientStops([
      { offset: 0, color: 'var(--lens-hi)' },
      { offset: 0.14, color: 'var(--skirt-0)' },
      { offset: 0.38, color: 'var(--skirt-2)' },
      { offset: 0.64, color: 'var(--skirt-3)' },
      { offset: 1, color: 'var(--skirt-5)' },
    ]),
  );
  const defs = svg('defs');
  defs.append(
    // Cone lit from above.
    verticalGradient('kSkirt', [
      { offset: 0, color: 'var(--skirt-0)' },
      { offset: 0.07, color: 'var(--skirt-1)' },
      { offset: 0.2, color: 'var(--skirt-2)' },
      { offset: 0.5, color: 'var(--skirt-3)' },
      { offset: 0.8, color: 'var(--skirt-4)' },
      { offset: 1, color: 'var(--skirt-5)' },
    ]),
    // Dished cap: darker at the top, the reverse of the skirt.
    verticalGradient('kCap', [{ offset: 0, color: 'var(--face-0)' }, { offset: 1, color: 'var(--face-1)' }]),
    // A cap pushed below the rim of its seat: the rim shades its upper half, the light reaches the lower half.
    verticalGradient('kSkirtIn', [
      { offset: 0, color: 'var(--skirt-in-0)' },
      { offset: 0.25, color: 'var(--skirt-in-1)' },
      { offset: 0.6, color: 'var(--skirt-in-2)' },
      { offset: 0.88, color: 'var(--skirt-in-3)' },
      { offset: 1, color: 'var(--skirt-in-4)' },
    ]),
    verticalGradient('kCapIn', [{ offset: 0, color: 'var(--face-in-0)' }, { offset: 1, color: 'var(--face-in-1)' }]),
    // Light caught by the lower outer wall of a groove.
    verticalGradient('kLip', [{ offset: 0, color: '#fff', opacity: 0 }, { offset: 0.55, color: '#fff', opacity: 0 }, { offset: 1, color: 'var(--lip)' }]),
    dome,
    lens,
  );
  const sprite = svg('svg', { id: DEFS_ID, width: 0, height: 0, 'aria-hidden': 'true', class: 'control-defs' });
  sprite.append(defs);
  document.body.prepend(sprite);
}

function circle(c: number, r: number, attrs: Record<string, string | number | null> = {}, cy = c): SVGCircleElement {
  return svg('circle', { cx: c, cy, r, ...attrs });
}

/** Lit light pipe in a groove: soft halo, tinted band, hot hairline core. */
function litRing(className: string, c: number, r: number, haloWidth: number, bandWidth: number, coreWidth: number): SVGGElement {
  const group = svg('g', { class: className });
  group.append(
    circle(c, r, { class: 'l-halo', 'stroke-width': haloWidth }),
    circle(c, r, { class: 'l-band', 'stroke-width': bandWidth }),
    circle(c, r, { class: 'l-core', 'stroke-width': coreWidth }),
  );
  return group;
}

interface CapSpec {
  box: number;
  /** Centreline radius and width of the bezel: the black seat the cap sits in. */
  bezel: number;
  bezelWidth: number;
  /** Radius of the face. The skirt fills the seat. */
  face: number;
  /** How far the face's shadow falls down the skirt. */
  drop: number;
}

/** The knob's own proportions, at the three sizes of a round button. */
const ROUND_CAP: CapSpec = { box: 44, bezel: 19.5, bezelWidth: 2.5, face: 13, drop: 1.25 };
const MINI_CAP: CapSpec = { box: 26, bezel: 11, bezelWidth: 2, face: 7.25, drop: 1 };
const EYE_CAP: CapSpec = { box: 24, bezel: 9, bezelWidth: 2.25, face: 5.5, drop: 0.9 };

/**
 * Push-button body, built like a knob without a tick: the lip of the seat, the bezel, a skirt
 * lit from above and the face with its shadow on the skirt. More parts are painted with it and
 * shown by the stylesheet: two veils, one over the skirt (b-rim) and one over the face (b-lift),
 * that let the cap catch more light under the pointer, and the same cap as it looks pushed in
 * (group b-in, shown while pressed, on a backing of the bezel's black that hides the resting cap).
 */
function capArt(spec: CapSpec, className: string): SVGSVGElement {
  const c = spec.box / 2;
  const skirt = spec.bezel - spec.bezelWidth / 2 - 0.25;
  const art = svg('svg', { class: className, width: spec.box, height: spec.box, viewBox: `0 0 ${spec.box} ${spec.box}`, 'aria-hidden': 'true' });
  const pressed = svg('g', { class: 'b-in' });
  pressed.append(
    // A disc of the bezel's black out to the middle of the bezel lies under the pushed-in cap, and the cap reaches
    // the bezel's inner edge: nothing of the resting cap's lit upper edge, nor of the panel, shows round it.
    circle(c, spec.bezel, { class: 'b-back' }),
    circle(c, skirt + 0.25, { fill: 'url(#kSkirtIn)' }),
    circle(c, spec.face, { class: 'k-capshadow' }, c + 0.75 + spec.drop * 0.4),
    circle(c, spec.face, { class: 'k-cap', fill: 'url(#kCapIn)' }, c + 0.75),
  );
  art.append(
    circle(c, spec.bezel + spec.bezelWidth / 2 + 0.5, { class: 'k-lip', stroke: 'url(#kLip)', 'stroke-width': 1 }),
    circle(c, spec.bezel, { class: 'k-groove', 'stroke-width': spec.bezelWidth }),
    circle(c, skirt, { class: 'b-skirt', fill: 'url(#kSkirt)' }),
    circle(c, skirt, { class: 'b-rim' }),
    circle(c, spec.face, { class: 'k-capshadow' }, c + spec.drop),
    circle(c, spec.face, { class: 'k-cap', fill: 'url(#kCap)' }),
    circle(c, spec.face, { class: 'b-lift' }),
    pressed,
  );
  return art;
}

/** Shows a toggle as on or off, for sighted users and assistive technology alike. */
export function setPressed(button: HTMLElement, on: boolean): void {
  button.classList.toggle('is-on', on);
  button.setAttribute('aria-pressed', String(on));
}

export interface LedOptions {
  title?: string;
  /** Where the label sits relative to the eye. */
  label?: 'right' | 'below' | 'above';
}

/** Toggle with a lit ring: off is a dark cap in its seat, on lights the bezel. Use setPressed() to switch it. */
export function ledButton(label: string, options: LedOptions = {}): HTMLButtonElement {
  const side = options.label ?? 'right';
  const art = capArt(EYE_CAP, 'art');
  art.append(litRing('l-on', 12, EYE_CAP.bezel, 4.75, 2.25, 1.15));
  const eye = h('span', { class: 'led-eye' }, art);
  const text = h('span', { class: 'led-label' }, label);
  const button = h('button', { class: `led${side === 'right' ? ' row' : ''}`, type: 'button', title: options.title, 'aria-pressed': 'false' });
  if (side === 'above') button.append(text, eye);
  else button.append(eye, text);
  return button;
}

/** 44 px transport button. Add the class is-on to light its ring. */
export function roundButton(iconName: IconName, title: string): HTMLButtonElement {
  const art = capArt(ROUND_CAP, 'art');
  art.append(litRing('l-on', 22, ROUND_CAP.bezel, 5, 2.5, 1.25));
  return h('button', { class: 'round', type: 'button', title, 'aria-label': title }, art, icon(iconName, 'ico'));
}

/** 26 px button for the scene and preset chevrons. */
export function miniButton(iconName: IconName, title: string): HTMLButtonElement {
  return h('button', { class: 'mini', type: 'button', title, 'aria-label': title }, capArt(MINI_CAP, 'art'), icon(iconName, 'ico'));
}

type WindowGlyph = 'minimise' | 'maximise' | 'restore' | 'close';

/** Window-button symbols on a 12 px grid, each centred on it. */
const WINDOW_GLYPHS: Record<WindowGlyph, string> = {
  minimise: 'M2.5 6h7',
  maximise: 'M2.75 2.75h6.5v6.5h-6.5z',
  restore: 'M2.5 4.5h5v5h-5zM4.5 4.5v-2h5v5h-2',
  close: 'M2.9 2.9l6.2 6.2M9.1 2.9l-6.2 6.2',
};

/** A symbol printed on a cap in the legend's ink, like the symbols and legends of every other button. */
function printedGlyph(glyph: WindowGlyph): SVGPathElement {
  return svg('path', { class: `g-${glyph}`, d: WINDOW_GLYPHS[glyph] });
}

function windowButton(className: string, title: string, glyphs: WindowGlyph[], isLit: boolean): HTMLButtonElement {
  const art = capArt(MINI_CAP, 'art');
  if (isLit) art.append(litRing('l-on', 13, MINI_CAP.bezel, 4.5, 2, 1.1));
  const symbol = svg('svg', { class: 'ico glyph', viewBox: '0 0 12 12', 'aria-hidden': 'true' });
  symbol.append(...glyphs.map(printedGlyph));
  return h('button', { class: `mini win-btn ${className}`, type: 'button', title, 'aria-label': title }, art, symbol);
}

export interface WindowButtons {
  /** The group of three, for the right end of the top bar. */
  el: HTMLElement;
  minimise: HTMLButtonElement;
  maximise: HTMLButtonElement;
  close: HTMLButtonElement;
  /** Shows the restore symbol while the window is maximised. */
  setMaximised(isMaximised: boolean): void;
}

/**
 * Minimise, maximise or restore, and close, as mini buttons with printed symbols. The close
 * button's ring lights warm red under the pointer. The caller wires the clicks to the shell.
 */
export function windowButtons(): WindowButtons {
  const minimise = windowButton('is-minimise', 'Minimise', ['minimise'], false);
  const maximise = windowButton('is-maximise', 'Maximise', ['maximise', 'restore'], false);
  const close = windowButton('is-close', 'Close', ['close'], true);
  const el = h('div', { class: 'window-buttons' }, minimise, maximise, close);
  const setMaximised = (isMaximised: boolean): void => {
    const title = isMaximised ? 'Restore' : 'Maximise';
    maximise.classList.toggle('is-maximised', isMaximised);
    maximise.title = title;
    maximise.setAttribute('aria-label', title);
  };
  return { el, minimise, maximise, close, setMaximised };
}

/** Raised action pill (TAP, half, double). */
export function pillButton(label: string, title: string): HTMLButtonElement {
  return h('button', { class: 'pill-btn', type: 'button', title }, label);
}

/** Recessed pill for a value, a name or a dropdown. */
export function pillWell<K extends 'div' | 'button'>(tag: K, className: string, ...children: Child[]): HTMLElementTagNameMap[K] {
  const attrs: Record<string, string> = { class: `pill-well ${className}`.trim() };
  if (tag === 'button') attrs.type = 'button';
  return h(tag, attrs, ...children);
}

/** One lens of the beat counter. The classes is-past and is-now light it. */
export function stepLed(label: string, barStart: boolean): HTMLElement {
  const c = 11;
  const art = svg('svg', { width: 22, height: 22, viewBox: '0 0 22 22', 'aria-hidden': 'true' });
  const past = litRing('s-past', c, 8.5, 3.5, 2.25, 1);
  const now = svg('g', { class: 's-now' });
  now.append(circle(c, 9.4, { fill: 'url(#kLens)' }), circle(c, 8.9, { class: 's-now-ring' }));
  art.append(
    circle(c, 10.1, { class: 'k-lip', stroke: 'url(#kLip)', 'stroke-width': 1 }),
    circle(c, 8.5, { class: 'k-groove', 'stroke-width': 2.25 }),
    circle(c, 7.4, { class: 's-dome', fill: 'url(#kDome)' }),
    past,
    now,
  );
  const eye = h('span', { class: 'step-eye' }, h('span', { class: 's-now s-nowglow' }), art);
  return h('div', { class: `step${barStart ? ' is-bar' : ''}` }, eye, h('span', { class: 'step-label' }, label));
}

const PLAY_KICK_FLOOR = 0.12;

/** The big play button: a large knob body without a tick whose groove lights up while playing. */
export class PlayButton {
  readonly el: HTMLButtonElement;
  private readonly kick: HTMLElement;
  private playing = false;
  private glow = '0';

  constructor(title: string) {
    const c = 60;
    const art = svg('svg', { class: 'art', width: 120, height: 120, viewBox: '0 0 120 120', 'aria-hidden': 'true' });
    art.append(
      circle(c, 58.75, { class: 'k-lip', stroke: 'url(#kLip)', 'stroke-width': 1 }),
      circle(c, 55.5, { class: 'k-groove', 'stroke-width': 5 }),
      circle(c, 52.75, { fill: 'url(#kSkirt)' }),
      circle(c, 42, { class: 'k-capshadow' }, c + 2),
      circle(c, 42, { class: 'k-cap', fill: 'url(#kCap)' }),
      litRing('p-lit', c, 55.5, 8, 4.5, 1.75),
    );
    this.kick = h('span', { class: 'play-kick' });
    this.el = h('button', { class: 'play', type: 'button', title, 'aria-label': 'Play' }, this.kick, art, icon('play', 'ico ico-play'), icon('pause', 'ico ico-pause'));
  }

  setPlaying(playing: boolean): void {
    if (playing === this.playing) return;
    this.playing = playing;
    this.el.classList.toggle('is-playing', playing);
    this.el.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  /** Kick envelope 0..1. The glow is painted once; only its opacity is written, and only when it changes. */
  setKick(level: number): void {
    const glow = this.playing ? layerOpacity(PLAY_KICK_FLOOR + (1 - PLAY_KICK_FLOOR) * Math.max(0, Math.min(1, level))) : '0';
    if (glow === this.glow) return;
    this.glow = glow;
    this.kick.style.opacity = glow;
  }
}

export const METER_SEGMENTS = 18;

/** Number of lit segments for a level 0..1 over the meter's range. */
export function meterSegments(level: number): number {
  if (!(level > 0)) return 0;
  return Math.min(METER_SEGMENTS, Math.round(level * METER_SEGMENTS));
}

/**
 * Output level meter. Every lit segment is painted once, glow included, on a layer of its own
 * and shown by opacity, so a level change repaints nothing and touches only the segments that
 * change. A single clipping window over a fully lit column would need fewer writes, but it cuts
 * the glow of the top lit segment flat and lets the glow of the hidden one above shine through.
 */
export class Meter {
  readonly el: HTMLElement;
  /** Lit segments, bottom one first. */
  private readonly lit: HTMLElement[];
  private shown = 0;

  constructor() {
    const column = () => Array.from({ length: METER_SEGMENTS }, () => h('i'));
    const lit = column();
    this.lit = lit.slice().reverse();
    this.el = h('div', { class: 'meter', 'aria-hidden': 'true' }, h('div', { class: 'meter-off' }, ...column()), h('div', { class: 'meter-lit' }, ...lit));
  }

  /** Level 0..1 over the meter's range. */
  setLevel(level: number): void {
    const count = meterSegments(level);
    for (let i = Math.min(count, this.shown); i < Math.max(count, this.shown); i++) this.lit[i].classList.toggle('is-on', i < count);
    this.shown = count;
  }
}
