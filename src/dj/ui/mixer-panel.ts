import { Meter, pillButton, roundButton } from '../../ui/controls';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { Knob } from '../../ui/knob';
import { BEAT_FX, COLOR_FX, FX_BEATS, type DeckId, type DjMixer, type FxTarget } from '../dj-types';
import type { DjConsoleHandlers } from './dj-console';
import { DEFAULT_DJ_SETTINGS, type MixerSettings } from './dj-settings';
import { Fader } from './fader';
import { releaseHolds } from './holds';
import { action, choice, light, roundLegend, well } from './panel-parts';
import { beatText, meterScale } from './readout';

const TARGETS: FxTarget[] = ['a', 'b', 'master'];

function percent(value: number): string {
  return Math.round(value * 100) + '%';
}

/** Keep the buttons on the same divisions as the menu. 3/4 falls between
 * two divisions after scaling, so take the closer one in ratio. */
export function effectLength(beats: number, factor: 0.5 | 2): number {
  const wanted = beats * factor;
  const distance = (length: number) => Math.abs(Math.log2(length / wanted));
  return FX_BEATS.reduce((best, length) => distance(length) < distance(best) ? length : best);
}

function knob(label: string, title: string, onInput: (value: number) => void, bipolar = false): Knob {
  const color = label === 'COLOR';
  const centre = color ? 0 : 0.5;
  const dial = new Knob({
    label, size: 'sm', min: color ? -1 : 0, value: centre, defaultValue: centre, onInput,
    bipolar, centreIsOff: color, isCentre: (value) => Math.abs(value - centre) < 0.001,
    // The mixer contract is normalised. Print distance from centre without guessing a dB scale.
    format(value) {
      if (!bipolar) return String(Math.round(value * 100));
      const amount = Math.round((value - centre) * (color ? 100 : 200));
      if (!amount && color) return 'OFF';
      return (amount > 0 ? '+' : '') + amount;
    },
  });
  dial.el.title = title + ' · Shift for fine control · Double-click to reset';
  dial.el.setAttribute('aria-label', title);
  return dial;
}

function latch(button: HTMLButtonElement, input: (on: boolean) => void): void {
  let on = false;
  light(button, on);
  button.addEventListener('click', () => {
    on = !on;
    input(on);
    light(button, on);
  });
}

function channel(id: DeckId, mixer: DjMixer, meter: Meter, onCue: (on: boolean) => void): HTMLElement {
  const letter = id.toUpperCase();
  const name = 'Channel ' + letter;
  const knobs = h('div', { class: 'dj-eq' },
    knob('TRIM', name + ' trim', (value) => mixer.setTrim(id, value), true).el,
    knob('HI', name + ' high EQ', (value) => mixer.setEq(id, 'high', value), true).el,
    knob('MID', name + ' middle EQ', (value) => mixer.setEq(id, 'mid', value), true).el,
    knob('LOW', name + ' low EQ', (value) => mixer.setEq(id, 'low', value), true).el,
    knob('COLOR', name + ' color effect', (value) => mixer.setColor(id, value), true).el,
  );
  const fader = new Fader({
    label: name + ' level', defaultValue: 1, min: 0, max: 1,
    format: percent, onInput: (value) => mixer.setFader(id, value),
  });
  const cue = roundButton('headphones', 'Listen to ' + name.toLowerCase() + ' in the headphones');
  latch(cue, onCue);
  const level = h('div', { class: 'dj-level' },
    h('b', null, letter), h('div', { class: 'dj-channel-fader' }, fader.el, meter.el), cue, h('span', null, 'CUE'),
  );
  return h('div', { class: 'dj-channel', 'data-channel': id, role: 'group', 'aria-label': name }, knobs, level);
}

function effectTime(select: HTMLSelectElement, change: (beats: number) => void): HTMLElement {
  const scale = (factor: 0.5 | 2) => {
    const beats = effectLength(FX_BEATS[select.selectedIndex], factor);
    change(beats);
  };
  return h('div', { class: 'dj-three' },
    action('½', 'Halve the effect length', () => scale(0.5)),
    well(select),
    action('×2', 'Double the effect length', () => scale(2)),
  );
}

function effectTargets(mixer: DjMixer): HTMLElement {
  const buttons = TARGETS.map((target) => {
    const button = action(target, 'Send the beat effect to ' + target.toUpperCase(), () => {
      mixer.setBeatFxTarget(target);
      for (const other of buttons) light(other, other === button);
    });
    light(button, target === 'master');
    return button;
  });
  return h('div', { class: 'dj-targets', role: 'group', 'aria-label': 'Beat effect target' }, ...buttons);
}

function effects(mixer: DjMixer, phones: HTMLSelectElement, change: (partial: Partial<MixerSettings>) => void) {
  const color = choice('Color effect', COLOR_FX, 0, (index) => change({ colorFx: COLOR_FX[index] }));
  const beat = choice('Beat effect', BEAT_FX, 0, (index) => change({ beatFx: BEAT_FX[index] }));
  const length = (beats: number) => change({ beatFxBeats: beats });
  const beats = choice('Beat effect length in beats', FX_BEATS.map(beatText), FX_BEATS.indexOf(1), (index) => length(FX_BEATS[index]));
  const depth = knob('DEPTH', 'Beat effect depth', (value) => change({ beatFxDepth: value }));
  const mix = knob('MIX', 'Headphones mix from cue to master', (value) => change({ phonesMix: value }));
  const level = knob('LEVEL', 'Headphones level', (value) => change({ phonesLevel: value }));
  const power = roundLegend('ON', 'Turn the beat effect on or off');
  power.classList.add('dj-fx-on');
  latch(power, (on) => mixer.setBeatFxOn(on));
  const el = h('div', { class: 'dj-effects' },
    h('div', { class: 'dj-caption' }, 'COLOR FX'), well(color),
    h('div', { class: 'dj-caption' }, 'BEAT FX'), well(beat),
    effectTime(beats, length), effectTargets(mixer),
    h('div', { class: 'dj-pair' }, depth.el, power),
    h('div', { class: 'dj-caption' }, icon('headphones')),
    h('div', { class: 'dj-pair' }, mix.el, level.el),
    well(phones),
  );
  return { el, color, beat, beats, depth, mix, level };
}

function crossfader(mixer: DjMixer, curve: HTMLButtonElement): HTMLElement {
  const fader = new Fader({
    label: 'Crossfader', min: -1, max: 1, horizontal: true, defaultValue: 0,
    format: (value) => value === 0 ? 'Centre' : (value < 0 ? 'A ' : 'B ') + percent(Math.abs(value)),
    onInput: (value) => mixer.setCrossfader(value),
  });
  return h('div', { class: 'dj-cross' }, h('b', null, 'A'), fader.el, h('b', null, 'B'), curve);
}

/** The mixer reports its meters. Switches and knobs keep the last setting sent by this panel. */
export class MixerPanel {
  readonly el: HTMLElement;
  private readonly strips: Record<DeckId, HTMLElement>;
  private readonly cross: HTMLElement;
  private readonly curve = pillButton('SMOOTH', 'Switch the crossfader curve between smooth and sharp');
  private readonly controls: ReturnType<typeof effects>;
  private preferences: MixerSettings;
  private readonly meters = { a: new Meter(), b: new Meter() };
  private readonly phones: HTMLSelectElement;
  private selected: string | null = null;

  constructor(private readonly mixer: DjMixer, handlers: DjConsoleHandlers) {
    this.phones = choice('Headphone output device', ['Off'], 0, () => {
      const requested = this.phones.value || null;
      // Only the host can confirm that the output actually opened.
      this.phones.value = this.selected ?? '';
      handlers.onPhonesDevice(requested);
    });
    this.setPhones([], null);
    const strip = (id: DeckId) => channel(id, mixer, this.meters[id], (on) => {
      mixer.setCue(id, on);
      if (on && this.selected === null) handlers.notify('Choose a headphone output below MIX and LEVEL to hear the cue.', false);
    });
    const { decks, ...defaults } = DEFAULT_DJ_SETTINGS;
    this.preferences = defaults;
    const change = (partial: Partial<MixerSettings>) => {
      if (this.applySettings({ ...this.preferences, ...partial })) handlers.onSettingsChanged?.();
    };
    light(this.curve, false);
    this.curve.addEventListener('click', () => change({ crossfaderCurve: this.preferences.crossfaderCurve === 'sharp' ? 'smooth' : 'sharp' }));
    this.strips = { a: strip('a'), b: strip('b') };
    this.cross = crossfader(mixer, this.curve);
    this.controls = effects(mixer, this.phones, change);
    this.el = h('section', { class: 'section dj-mixer', 'aria-label': 'Mixer' },
      this.strips.a, this.controls.el, this.strips.b, this.cross,
    );
  }

  releaseFaders(id: DeckId): void {
    releaseHolds(this.strips[id]);
    releaseHolds(this.cross);
  }

  settings(): MixerSettings {
    return { ...this.preferences };
  }

  applySettings(next: MixerSettings): boolean {
    const previous = this.preferences;
    const { controls, mixer } = this;
    if (next.crossfaderCurve !== previous.crossfaderCurve) {
      mixer.setCrossfaderCurve(next.crossfaderCurve);
      this.curve.textContent = next.crossfaderCurve.toUpperCase();
      light(this.curve, next.crossfaderCurve === 'sharp');
    }
    if (next.colorFx !== previous.colorFx) {
      mixer.setColorFx(next.colorFx);
      controls.color.selectedIndex = COLOR_FX.indexOf(next.colorFx);
    }
    if (next.beatFx !== previous.beatFx) {
      mixer.setBeatFx(next.beatFx);
      controls.beat.selectedIndex = BEAT_FX.indexOf(next.beatFx);
    }
    if (next.beatFxBeats !== previous.beatFxBeats) {
      mixer.setBeatFxBeats(next.beatFxBeats);
      controls.beats.selectedIndex = FX_BEATS.findIndex((beats) => beats === next.beatFxBeats);
    }
    if (next.beatFxDepth !== previous.beatFxDepth) {
      mixer.setBeatFxDepth(next.beatFxDepth);
      controls.depth.setValue(next.beatFxDepth);
    }
    if (next.phonesMix !== previous.phonesMix) {
      mixer.setPhonesMix(next.phonesMix);
      controls.mix.setValue(next.phonesMix);
    }
    if (next.phonesLevel !== previous.phonesLevel) {
      mixer.setPhonesLevel(next.phonesLevel);
      controls.level.setValue(next.phonesLevel);
    }
    this.preferences = next;
    return (Object.keys(next) as (keyof MixerSettings)[]).some((key) => previous[key] !== next[key]);
  }

  setPhones(devices: { id: string; label: string }[], selected: string | null): void {
    this.selected = devices.some((device) => device.id === selected) ? selected : null;
    this.phones.replaceChildren(h('option', { value: '' }, 'Off'),
      ...devices.map(({ id, label }) => h('option', { value: id }, label || id)));
    this.phones.value = this.selected ?? '';
    this.phones.title = 'Headphone output · ' + this.phones.selectedOptions[0].text;
  }

  update(id: DeckId): number {
    const level = this.mixer.level(id);
    this.meters[id].setLevel(meterScale(level));
    return level;
  }
}
