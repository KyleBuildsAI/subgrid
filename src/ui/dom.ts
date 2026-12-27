type Attr = string | number | boolean | null | undefined;
export type Child = Node | string | null | undefined | false;

/** Tiny element builder: h('div', { class: 'x', title: 'y' }, child, 'text'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, Attr> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === false || value === null || value === undefined) continue;
      if (key === 'class') el.className = String(value);
      else el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, Attr> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    el.setAttribute(key, String(value));
  }
  return el;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const remaining = (tenths % 600) / 10;
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(1).padStart(4, '0')}`;
}

export function trackNumber(n: number): string {
  return `#${String(n).padStart(3, '0')}`;
}

/** The most a layer whose opacity follows the audio is ever shown at. */
const LAYER_OPACITY_MAX = 0.99;

/**
 * Opacity value for a layer that changes at audio rate, from a level 0..1.
 * Chromium applies an opacity change on the compositor alone unless it goes to or from exactly 1:
 * that can add or remove a render surface, so the whole layer list is rebuilt (about a
 * millisecond here). Stopping at 0.99 looks the same and never pays that.
 */
export function layerOpacity(level: number): string {
  return ((level > 0 ? Math.min(1, level) : 0) * LAYER_OPACITY_MAX).toFixed(2);
}

/** Reads a CSS custom property from the document root. */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
