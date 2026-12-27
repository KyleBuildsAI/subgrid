import type { VizFrame } from '../viz/frame';
import { h, layerOpacity, trackNumber } from './dom';
import { icon } from './icons';

// Milliseconds on screen, including the short fade at the end.
const VISUAL_NAME_MS = 1600;
// LEDs in the row at the bottom right of the picture.
const DOT_COUNT = 9;

/** The frameless window needs a drag handle, but a stationary pointer should never cover the picture. */
export function wireOutputBar(shell: HTMLElement): void {
  let idle = 0;
  window.addEventListener('mousemove', () => {
    shell.classList.add('is-awake');
    window.clearTimeout(idle);
    idle = window.setTimeout(() => shell.classList.remove('is-awake'), 2000);
  });
}

/** Title and tempo information for the stage. */
export interface NowPlaying {
  number: number;
  title: string;
  artist: string;
  bpm: number;
}

/** "→ → ⇢ SUBGRID ⇠ ← ←" with arrows lighting outside-in on each beat of the bar. */
export class BeatArrows {
  readonly el: HTMLElement;
  private readonly left: SVGSVGElement[];
  private readonly right: SVGSVGElement[];
  private readonly glow: HTMLElement;
  private lastKey = '';
  private glowOpacity = '0';

  constructor() {
    this.left = [icon('arrowRight', 'arrow'), icon('arrowRight', 'arrow'), icon('arrowRightOutline', 'arrow outline')];
    this.right = [icon('arrowLeftOutline', 'arrow outline'), icon('arrowLeft', 'arrow'), icon('arrowLeft', 'arrow')];
    this.glow = h('span', { class: 'wordmark-glow', 'aria-hidden': 'true' }, 'SUBGRID');
    this.el = h('div', { class: 'arrows' }, ...this.left, h('span', { class: 'wordmark' }, 'SUBGRID', this.glow), ...this.right);
  }

  update(f: VizFrame): void {
    const active = f.playing && f.beatPhase < 0.55 ? f.barBeat : -1;
    const key = `${active}`;
    // The downbeat glow is a layer painted once; only its opacity changes.
    const glowOpacity = layerOpacity(f.playing && f.barBeat === 0 ? 1 - f.beatPhase * 1.6 : 0);
    if (glowOpacity !== this.glowOpacity) {
      this.glowOpacity = glowOpacity;
      this.glow.style.opacity = glowOpacity;
    }
    if (key === this.lastKey) return;
    this.lastKey = key;
    for (let i = 0; i < 3; i++) {
      const lit = active === 3 || active === i;
      this.left[i].classList.toggle('is-lit', lit);
      this.right[2 - i].classList.toggle('is-lit', lit);
    }
  }
}

export interface HudOptions {
  chip: boolean;
}

/** Overlay on top of the visuals: title bar, FX pills, visual dots, top arrows, BPM chip. */
export class Hud {
  readonly el: HTMLElement;
  private readonly arrows = new BeatArrows();
  private readonly np: HTMLElement;
  private readonly npNum: HTMLElement;
  private readonly npTitle: HTMLElement;
  private readonly npMeta: HTMLElement;
  private readonly npGlow: HTMLElement;
  private readonly reverb: HTMLElement;
  private readonly delay: HTMLElement;
  private readonly dots = Array.from({ length: DOT_COUNT }, () => h('i'));
  private dot = 0;
  private visual: string | null = null;
  private readonly name = h('div', { class: 'visual-name' });
  private fade: Animation | null = null;
  private readonly chip: HTMLElement | null;
  private readonly hint: HTMLElement;
  private current: NowPlaying | null = null;
  private chipText = '';
  private glowOpacity = '0';

  constructor(options: HudOptions) {
    this.npNum = h('div', { class: 'np-num' }, '#000');
    this.npTitle = h('div', { class: 'np-title' });
    this.npMeta = h('div', { class: 'np-meta' });
    this.npGlow = h('i', { class: 'np-glow' });
    this.np = h(
      'div',
      { class: 'np' },
      h('div', { class: 'np-row' }, this.npNum, h('div', { class: 'np-bar' }, this.npGlow, icon('triRight', 'tri'), this.npTitle, icon('triLeft', 'tri'))),
      this.npMeta,
    );
    this.reverb = h('div', { class: 'side-pill left' }, 'RVRB', icon('swirl'));
    this.delay = h('div', { class: 'side-pill right' }, 'DLY', icon('echo'));
    this.dots[0].classList.add('is-on');
    this.chip = options.chip ? h('div', { class: 'hud-chip' }) : null;
    const top = h('div', { class: 'hud-top' }, this.arrows.el);
    const dropArrows = h(
      'div',
      { class: 'arrows' },
      icon('arrowRight', 'arrow'),
      icon('arrowRight', 'arrow'),
      icon('arrowRightOutline', 'arrow'),
      icon('arrowLeftOutline', 'arrow'),
      icon('arrowLeft', 'arrow'),
      icon('arrowLeft', 'arrow'),
    );
    this.hint = h('div', { class: 'drop-hint' }, h('div', { class: 'drop-hint-card' }, dropArrows, h('h3', null, 'DROP TRACKS'), h('p', null, 'Drag files or folders here · or press Add')));
    this.hint.hidden = true;
    this.el = h(
      'div',
      { class: 'hud' },
      h('i', { class: 'corner tl' }),
      h('i', { class: 'corner tr' }),
      h('i', { class: 'corner bl' }),
      h('i', { class: 'corner br' }),
      top,
      this.hint,
      this.np,
      this.reverb,
      this.delay,
      h('div', { class: 'scene-dots' }, ...this.dots),
      this.name,
      this.chip,
    );
  }

  get visibleTitle(): string | null {
    return this.npTitle.checkVisibility({ opacityProperty: true }) ? this.npTitle.textContent : null;
  }

  setTrack(np: NowPlaying | null): void {
    this.current = np;
    this.np.classList.toggle('is-visible', !!np);
    if (!np) return;
    this.npNum.textContent = trackNumber(np.number);
    this.npTitle.textContent = np.title;
    this.setBpm(np.bpm);
  }

  setBpm(bpm: number): void {
    if (!this.current) return;
    this.current.bpm = bpm;
    const parts = [this.current.artist, bpm > 0 ? `${bpm.toFixed(bpm % 1 ? 1 : 0)} BPM` : ''].filter(Boolean);
    this.npMeta.textContent = parts.join('  ·  ');
  }

  setFx(reverb: boolean, delay: boolean): void {
    this.reverb.classList.toggle('is-on', reverb);
    this.delay.classList.toggle('is-on', delay);
  }

  /**
   * The light moves one LED on with every change and one back with Left, whatever the visual is: there are
   * far more visuals than LEDs.
   */
  setVisual(id: string, label: string | null = null, direction: 1 | -1 = 1): void {
    if (this.visual !== null && this.visual !== id) this.lightDot((this.dot + direction + DOT_COUNT) % DOT_COUNT);
    this.visual = id;
    this.showName(label);
  }

  /** Which LED is lit, for the output window to follow. */
  get litDot(): number {
    return this.dot;
  }

  lightDot(index: number): void {
    this.dots[this.dot].classList.remove('is-on');
    this.dot = index;
    this.dots[index].classList.add('is-on');
  }

  /** Shows a name for a moment; null takes the last one away. */
  showName(label: string | null): void {
    this.fade?.cancel();
    this.fade = null;
    if (!label) return;
    this.name.textContent = label;
    this.fade = this.name.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], VISUAL_NAME_MS);
  }

  showDropHint(visible: boolean): void {
    this.hint.hidden = !visible;
  }

  /** Call at interface rate (60 Hz is plenty), not once per presented frame. */
  update(f: VizFrame): void {
    this.arrows.update(f);
    const glowOpacity = layerOpacity(f.kick);
    if (glowOpacity !== this.glowOpacity) {
      this.glowOpacity = glowOpacity;
      this.npGlow.style.opacity = glowOpacity;
    }
    if (this.chip) {
      const text = f.hasGrid ? `${f.bpm.toFixed(f.bpm % 1 ? 1 : 0)} BPM · BAR ${String(Math.max(0, f.bar) + 1).padStart(3, '0')}` : 'LIVE';
      if (text !== this.chipText) {
        this.chipText = text;
        this.chip.replaceChildren(...text.split(/(\d+(?:\.\d)?)/).map((part, i) => (i % 2 ? h('b', null, part) : part)));
      }
    }
  }
}
