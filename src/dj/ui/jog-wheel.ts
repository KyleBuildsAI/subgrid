import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { SECONDS_PER_TURN, type DeckState, type DjDeck, type Touch } from '../dj-types';
import { finishHold, holdScratch, moveScratch, watchHold } from './holds';
import { showText } from './readout';

export function touchZone(radius: number): Touch | null {
  if (!(radius >= 0.42 && radius <= 1)) return null;
  return radius >= 0.78 ? 'lip' : 'ring';
}

const FULL_TURN = 2 * Math.PI;

export function angleToSeconds(radians: number): number {
  return radians * SECONDS_PER_TURN / FULL_TURN;
}

/** atan2 jumps at the left edge. The finger always takes the shorter path between samples. */
export function turnDelta(previous: number, next: number): number {
  const delta = next - previous;
  return delta > Math.PI ? delta - FULL_TURN : delta < -Math.PI ? delta + FULL_TURN : delta;
}

export function turnPhase(seconds: number): number {
  const turns = seconds / SECONDS_PER_TURN;
  return turns - Math.floor(turns);
}

const DIVOTS = 18;

/** Shallow oval dishes for a fingertip, stretched along the rim. They turn, so their shading has no up or down. */
function rim(): HTMLElement {
  const ring = h('div', { class: 'dj-divots' });
  for (let index = 0; index < DIVOTS; index++) {
    ring.append(h('i', { style: `transform:rotate(${index * 360 / DIVOTS}deg) translateY(-119px)` }));
  }
  return ring;
}

/** A paused animation lets the deck clock drive the compositor, including when running backwards. */
function rotation(layer: HTMLElement, degrees: number): Animation {
  const animation = layer.animate([{ transform: 'rotate(0deg)' }, { transform: `rotate(${degrees}deg)` }], { duration: 1000, fill: 'both' });
  animation.pause();
  return animation;
}

export class JogWheel {
  readonly el: HTMLElement;
  private readonly record: Animation;
  private readonly marker: Animation;
  private readonly right: Animation;
  private readonly left: Animation;
  private readonly warning = h('div', { class: 'dj-warning', 'aria-hidden': 'true' });
  private readonly cue = h('div', { class: 'dj-hub-cue' });
  private readonly bpm = h('span', { class: 'dj-hub-value' });
  private readonly status = h('span', { class: 'dj-hub-status' });
  private readonly load: HTMLButtonElement;
  private readonly loadLabel = h('span', null, 'LOAD');
  private lastPosition = -1;
  private lastCue = -1;
  private loaded?: boolean;
  private running?: boolean;
  private scratching?: boolean;

  constructor(deck: DjDeck, onLoad: () => void) {
    const letter = deck.id.toUpperCase();
    const title = 'Turn the lip to bend speed or the ring to scratch. The centre only loads an empty deck. Left and Right scratch, Up and Down bend.';
    const rotor = h('div', { class: 'dj-rotor' }, rim(), h('div', { class: 'dj-needle' }), h('div', { class: 'dj-trail' }));
    const right = h('i');
    const left = h('i');
    const marker = h('div', { class: 'dj-hub-marker' });
    const display = h('div', { class: 'dj-hub-display' },
      h('div', { class: 'dj-turn-right' }, right), h('div', { class: 'dj-turn-left' }, left),
      this.cue, marker, h('b', null, letter), this.bpm, this.status,
    );
    const loadTitle = `Load a track on deck ${letter}`;
    this.load = h('button', { type: 'button', class: 'dj-hub-load', title: loadTitle, 'aria-label': loadTitle }, icon('plus'), this.loadLabel);
    this.load.addEventListener('click', (event) => {
      if (event.detail > 1) return;
      onLoad();
    });
    this.el = h('div', { class: 'dj-wheel', role: 'group', 'aria-label': `Deck ${letter}. ${title}`, title },
      h('div', { class: 'dj-platter' }), h('div', { class: 'dj-light-pipe' }), rotor, h('div', { class: 'dj-loading-light' }),
      h('div', { class: 'dj-reflection' }), this.warning, h('div', { class: 'dj-hub' }, display, this.load),
    );
    this.record = rotation(rotor, 360);
    this.marker = rotation(marker, 360);
    // Each half turns out of its own window. The arc shortens without repainting a path.
    this.right = rotation(right, 180);
    this.left = rotation(left, 180);
    this.bind(deck);
    this.update(deck.state);
  }

  setLoading(busy: boolean): void {
    showText(this.loadLabel, busy ? 'LOADING' : 'LOAD');
  }

  update(state: Readonly<DeckState>, lit = true): void {
    if (this.warning.hidden !== lit) this.warning.hidden = lit;
    if (this.loaded !== state.loaded) {
      this.loaded = state.loaded;
      this.el.classList.toggle('is-empty', !this.loaded);
      this.el.tabIndex = this.loaded ? 0 : -1;
      this.load.hidden = this.loaded;
    }
    const running = state.loaded && (state.playing || state.previewing || state.scratching);
    if (this.running !== running) {
      this.running = running;
      this.el.classList.toggle('is-running', running);
    }
    if (this.scratching !== state.scratching) {
      this.scratching = state.scratching;
      this.el.classList.toggle('is-scratching', state.scratching);
      showText(this.status, state.scratching ? 'SCRATCH' : 'BPM');
    }
    if (this.lastPosition !== state.position) {
      this.lastPosition = state.position;
      const phase = turnPhase(state.position);
      this.record.currentTime = phase * 1000;
      this.marker.currentTime = phase * 1000;
      this.right.currentTime = Math.min(1, phase * 2) * 1000;
      this.left.currentTime = Math.max(0, phase * 2 - 1) * 1000;
    }
    if (this.lastCue !== state.cue) {
      this.lastCue = state.cue;
      this.cue.style.transform = `rotate(${turnPhase(state.cue)}turn)`;
    }
    showText(this.bpm, state.bpm?.toFixed(1) ?? '--.-');
  }

  private bind(deck: DjDeck): void {
    const wheel = this.el;
    let pointer: number | null = null;
    let key = '';
    let endScratch: (() => void) | null = null;
    let zone: Touch | null = null;
    let timer = 0;
    let centreX = 0;
    let centreY = 0;
    let radius = 0;
    let angle: number | null = null;
    let stamp = 0;

    const release = () => {
      if (!finishHold(wheel)) return;
      window.clearTimeout(timer);
      const captured = pointer;
      pointer = null;
      key = '';
      timer = 0;
      if (captured !== null && wheel.hasPointerCapture(captured)) wheel.releasePointerCapture(captured);
      if (endScratch) endScratch();
      else deck.nudge(0);
      zone = null;
      endScratch = null;
    };
    const begin = (touch: Touch | null) => {
      watchHold(wheel, release);
      zone = touch;
      if (touch) endScratch = holdScratch(deck, touch);
    };
    // Close to the spindle, sub-pixel jitter can look like a half turn.
    const angleAt = (event: PointerEvent) => {
      const across = event.clientX - centreX;
      const down = event.clientY - centreY;
      return Math.hypot(across, down) < radius * 0.06 ? null : Math.atan2(down, across);
    };
    wheel.addEventListener('pointerdown', (event) => {
      if (!deck.state.loaded || event.button !== 0 || pointer !== null || key) return;
      const box = wheel.getBoundingClientRect();
      radius = box.width / 2;
      centreX = box.left + radius;
      centreY = box.top + box.height / 2;
      const touch = touchZone(Math.hypot(event.clientX - centreX, event.clientY - centreY) / radius);
      // A focusable wheel would otherwise take focus even on a press in the display.
      event.preventDefault();
      if (!touch) return;
      if (timer) release();
      angle = angleAt(event);
      stamp = event.timeStamp;
      pointer = event.pointerId;
      wheel.setPointerCapture(pointer);
      wheel.focus({ preventScroll: true });
      begin(touch);
    });
    const sample = (event: PointerEvent) => {
      const next = angleAt(event);
      if (zone && next !== null && angle !== null) {
        moveScratch(deck, zone, angleToSeconds(turnDelta(angle, next)), (event.timeStamp - stamp) / 1000);
      }
      angle = next;
      stamp = event.timeStamp;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      const samples = event.getCoalescedEvents?.();
      if (samples?.length) {
        for (const point of samples) sample(point);
      } else sample(event);
    };
    if ('onpointerrawupdate' in window) wheel.addEventListener('pointerrawupdate', move as EventListener);
    else wheel.addEventListener('pointermove', move);
    const endPointer = (event: PointerEvent) => {
      if (pointer === event.pointerId) release();
    };
    wheel.addEventListener('pointerup', endPointer);
    wheel.addEventListener('pointercancel', endPointer);
    wheel.addEventListener('lostpointercapture', endPointer);
    wheel.addEventListener('wheel', (event) => {
      if (!deck.state.loaded || pointer !== null || key) return;
      event.preventDefault();
      if (!event.deltaY && !event.deltaX) return;
      if (!timer) begin(null);
      deck.nudge(-Math.sign(event.deltaY || event.deltaX) * 0.2);
      window.clearTimeout(timer);
      timer = window.setTimeout(release, 110);
    }, { passive: false });
    wheel.addEventListener('keydown', (event) => {
      if (!deck.state.loaded || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (pointer !== null || (key && key !== event.key)) return;
      if (timer) release();
      if (!key) {
        key = event.key;
        begin(key === 'ArrowLeft' || key === 'ArrowRight' ? 'ring' : null);
      }
      if (endScratch) deck.scratchBy((key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 0.005 : 0.04));
      else deck.nudge((key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 0.05 : 0.25));
    });
    wheel.addEventListener('keyup', (event) => {
      if (key === event.key) release();
    });
    wheel.addEventListener('blur', () => {
      // A hand on the other wheel moves focus too. It must not end a pointer gesture here.
      if (key) release();
    });
  }
}
