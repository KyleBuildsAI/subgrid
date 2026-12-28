import '../styles/scene-browser.css';
import { DEFAULT_SHOW_SETTINGS, DEFAULT_VISUAL_SETTINGS, type ShowMix, type ShowPace, type ShowSettings, type VisualSettings, type FpsCap } from '../app/visual';
import { pillButton, setPressed } from './controls';
import { h } from './dom';

export interface VisualsMenuOptions {
  onChange(settings: VisualSettings): void;
  onShowChange(changes: Partial<ShowSettings>): void;
}

interface Choice<T> {
  value: T;
  label: string;
  /** What this choice does to the picture, in one short sentence. */
  note: string;
}

const PACE: Choice<ShowPace>[] = [
  { value: 'calm', label: 'Calm', note: 'Changes about every 25 seconds, and on every drop.' },
  { value: 'flow', label: 'Flow', note: 'Changes about every 12 seconds, and on every drop.' },
  { value: 'wild', label: 'Wild', note: 'Changes about every 6 seconds, and on every drop.' },
];

const MIX: Choice<ShowMix>[] = [
  { value: 'all', label: 'All', note: 'Match the full scene library to the music.' },
  { value: 'fast', label: 'Fast', note: 'Keep AUTO and the arrows on high-energy scenes.' },
  { value: 'calm', label: 'Calm', note: 'Keep AUTO and the arrows on slower scenes.' },
];

const FPS_CAP: Choice<FpsCap>[] = [
  { value: 0, label: 'Display', note: 'A new picture for every refresh of the display.' },
  { value: 120, label: '120', note: 'At most 120 frames per second in both windows.' },
  { value: 60, label: '60', note: 'Limit both windows to 60 frames per second.' },
];

/** One row of the menu: a title, a pill per choice with exactly one lit, and the lit choice's note. */
class OptionGroup<T> {
  readonly el: HTMLElement;
  private readonly note: HTMLElement;
  private readonly buttons: { choice: Choice<T>; button: HTMLButtonElement }[];

  constructor(title: string, choices: Choice<T>[], onPick: (value: T) => void) {
    this.note = h('p', { class: 'menu-note' });
    this.buttons = choices.map((choice) => {
      const button = pillButton(choice.label, choice.note);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => onPick(choice.value));
      return { choice, button };
    });
    this.el = h(
      'div',
      { class: 'vm-row', role: 'group', 'aria-label': title },
      h('div', { class: 'menu-title' }, title.toUpperCase()),
      h('div', null, h('div', { class: 'vm-options' }, ...this.buttons.map((entry) => entry.button)), this.note),
    );
  }

  set(value: T): void {
    for (const { choice, button } of this.buttons) {
      const isOn = choice.value === value;
      setPressed(button, isOn);
      if (isOn) this.note.textContent = choice.note;
    }
  }

}

export class VisualsMenu {
  private readonly pace: OptionGroup<ShowPace>;
  private readonly mix: OptionGroup<ShowMix>;
  private readonly fpsCap: OptionGroup<FpsCap>;

  constructor(panel: HTMLElement, options: VisualsMenuOptions) {
    this.pace = new OptionGroup('Pace', PACE, (pace) => options.onShowChange({ pace }));
    this.mix = new OptionGroup('Mix', MIX, (mix) => options.onShowChange({ mix }));
    this.fpsCap = new OptionGroup('FPS cap', FPS_CAP, (fpsCap) => {
      this.set({ fpsCap });
      options.onChange({ fpsCap });
    });
    const section = (title: string, ...rows: HTMLElement[]) =>
      h('section', { 'aria-label': title }, h('h3', { class: 'menu-title vm-heading' }, title), ...rows);
    panel.classList.add('visuals-panel');
    panel.replaceChildren(
      section('AUTO', this.pace.el, this.mix.el),
      section('PICTURE', this.fpsCap.el),
    );
    // Space or Enter on a focused pill presses that pill; it must not also reach the app's shortcuts.
    panel.addEventListener('keydown', (event) => {
      if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof HTMLButtonElement) event.stopPropagation();
    });
    this.setShow(DEFAULT_SHOW_SETTINGS);
    this.set(DEFAULT_VISUAL_SETTINGS);
  }

  /** Keep the highlighted choices in sync with the rail, even with AUTO off. */
  setShow(settings: Readonly<ShowSettings>): void {
    this.pace.set(settings.pace);
    this.mix.set(settings.mix);
  }

  /** Shows the given settings. Never calls onChange. */
  set(settings: VisualSettings): void {
    this.fpsCap.set(settings.fpsCap);
  }
}
