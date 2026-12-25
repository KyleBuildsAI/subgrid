import type { OperatorRefs } from '../app/operator-dom';
import type { Show, Upcoming } from '../app/show';
import { SHOW_PACES, type ShowSettings } from '../app/visual';
import { setPressed } from './controls';

/** Eight discrete lights cover the interval to the next musical change. */
export const PIP_COUNT = 8;

type Controls = Pick<OperatorRefs, 'autoButton' | 'paceButton' | 'lockButton' | 'presetIndex' | 'presetName' | 'presetPrev' | 'presetNext' | 'nextWell' | 'nextName' | 'nextPips' | 'hud'>;

/** The lab and the real deck use the same controls and countdown. */
export class VisualDisplay {
  private lit = 0;
  private counting = false;

  constructor(private readonly refs: Controls) {}

  bind(show: Pick<Show, 'settings' | 'setSettings' | 'next' | 'back'>): void {
    const r = this.refs;
    r.autoButton.addEventListener('click', () => show.setSettings({ auto: !show.settings.auto }));
    r.lockButton.addEventListener('click', () => show.setSettings({ locked: !show.settings.locked }));
    r.paceButton.addEventListener('click', () => {
      const index = SHOW_PACES.indexOf(show.settings.pace);
      show.setSettings({ pace: SHOW_PACES[(index + 1) % SHOW_PACES.length] });
    });
    r.presetPrev.addEventListener('click', () => show.back());
    r.presetNext.addEventListener('click', () => show.next());
    r.nextWell.addEventListener('click', () => show.next());
  }

  settings(settings: Readonly<ShowSettings>, progress: number): void {
    const r = this.refs;
    setPressed(r.autoButton, settings.auto);
    setPressed(r.lockButton, settings.locked);
    r.paceButton.classList.toggle('is-on', settings.auto);
    r.paceButton.textContent = settings.pace.toUpperCase();
    this.counting = settings.auto && !settings.locked;
    r.nextPips.hidden = !this.counting;
    this.countdown(progress);
  }

  current(id: string, name: string, place: number, total: number, direction: 1 | -1 = 1): void {
    this.rail(name, place, total);
    this.refs.hud.setVisual(id, null, direction);
  }

  /** Folder refreshes change the denominator without interrupting a name fade. */
  rail(name: string, place: number, total: number): void {
    this.refs.presetIndex.textContent = (place || '-') + '/' + total;
    this.refs.presetName.textContent = name;
  }

  upcoming(next: Upcoming | null): void {
    this.refs.nextName.textContent = next?.name ?? 'Choosing…';
    this.refs.nextName.classList.toggle('is-dim', !next?.ready);
  }

  /** No DOM work between steps, even on a 240 Hz display. */
  countdown(progress: number): void {
    if (!this.counting) return;
    const lit = Math.ceil((1 - progress) * PIP_COUNT);
    if (lit === this.lit) return;
    const pips = this.refs.nextPips.children;
    while (this.lit < lit) pips[this.lit++].classList.add('is-on');
    while (this.lit > lit) pips[--this.lit].classList.remove('is-on');
  }
}
