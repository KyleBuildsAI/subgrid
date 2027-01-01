import { ledButton, Meter, pillButton, roundButton } from '../../ui/controls';
import { h, svg } from '../../ui/dom';
import { Knob } from '../../ui/knob';
import { COLOR_FX, FX_BEATS, MIX_BARS, type DeckId, type DjAssistant, type DjEngine, type DjMixer, type MixStatus } from '../dj-types';
import type { DjConsoleHandlers } from './dj-console';
import { DEFAULT_DJ_SETTINGS, type MixerSettings } from './dj-settings';
import { Fader } from './fader';
import { releaseHolds } from './holds';
import { action, choice, light, press, roundLegend, well } from './panel-parts';
import { meterScale, showText } from './readout';

/** Keep the buttons on the same divisions as the menu. 3/4 falls between
 * two divisions after scaling, so take the closer one in ratio. */
export function effectLength(beats: number, factor: 0.5 | 2): number {
  const wanted = beats * factor;
  const distance = (length: number) => Math.abs(Math.log2(length / wanted));
  return FX_BEATS.reduce((best, length) => distance(length) < distance(best) ? length : best);
}

function knob(label: string, title: string, onInput: (value: number) => void, bipolar = false): Knob {
  const dial = new Knob({
    label, size: 'sm', value: 0.5, defaultValue: 0.5, onInput,
    bipolar, isCentre: (value) => Math.abs(value - 0.5) < 0.001,
    // The mixer contract is normalised. Print distance from centre without guessing a dB scale.
    format(value) {
      if (!bipolar) return String(Math.round(value * 100));
      const amount = Math.round((value - 0.5) * 200);
      return (amount > 0 ? '+' : '') + amount;
    },
  });
  dial.el.title = title + ' · Shift for fine control · Double-click to reset';
  dial.el.setAttribute('aria-label', title);
  return dial;
}

function channel(id: DeckId, mixer: DjMixer) {
  const meter = new Meter();
  const letter = id.toUpperCase();
  const name = 'Channel ' + letter;
  const color = new Knob({
    label: 'COLOR', size: 'sm', min: -1, value: 0, defaultValue: 0, bipolar: true,
    centreIsOff: true, isCentre: (amount) => Math.abs(amount) < 0.001,
    format: (amount) => Math.round(amount * 100) ? (amount > 0 ? '+' : '') + Math.round(amount * 100) : 'OFF',
    onInput: (amount) => mixer.setColor(id, amount),
  });
  color.el.title = 'Deck ' + letter + ' color · Choose COLOR FX in the mixer · Shift for fine control · Double-click to reset';
  color.el.setAttribute('aria-label', 'Deck ' + letter + ' color');
  color.el.classList.add('dj-color-amount');
  const knobs = h('div', { class: 'dj-eq' },
    knob('TRIM', name + ' trim', (value) => mixer.setTrim(id, value), true).el,
    knob('HI', name + ' high EQ', (value) => mixer.setEq(id, 'high', value), true).el,
    knob('MID', name + ' middle EQ', (value) => mixer.setEq(id, 'mid', value), true).el,
    knob('LOW', name + ' low EQ', (value) => mixer.setEq(id, 'low', value), true).el,
    color.el,
  );
  const fader = new Fader({
    label: name + ' level', defaultValue: 1, min: 0, max: 1,
    format: (value) => Math.round(value * 100) + '%', onInput: (value) => mixer.setFader(id, value),
  });
  const cue = roundButton('headphones', 'Listen to ' + name.toLowerCase() + ' in the headphones');
  let listening = false;
  const listen = (on: boolean) => {
    listening = on;
    mixer.setCue(id, on);
    light(cue, on);
  };
  light(cue, false);
  cue.addEventListener('click', () => listen(!listening));
  const caption = h('span', null, 'CUE');
  const level = h('div', { class: 'dj-level' },
    h('b', null, letter), h('div', { class: 'dj-channel-fader' }, fader.el, meter.el), cue, caption,
  );
  const el = h('div', { class: 'dj-channel', 'data-channel': id, 'data-deck': id, role: 'group', 'aria-label': name }, knobs, level);
  return {
    el, meter,
    showCue(show: boolean) {
      if (!show && listening) listen(false);
      cue.hidden = caption.hidden = !show;
      level.classList.toggle('has-phones', show);
    },
  };
}

function settings(phones: HTMLSelectElement, change: (partial: Partial<MixerSettings>) => void) {
  const color = choice('Color FX', COLOR_FX, 0, (index) => change({ colorFx: COLOR_FX[index] }));
  const mix = knob('MIX', 'Headphones mix from cue to master', (value) => change({ phonesMix: value }));
  const level = knob('LEVEL', 'Headphones level', (value) => change({ phonesLevel: value }));
  const curve = pillButton('SMOOTH', 'Switch the crossfader curve between smooth and sharp');
  light(curve, false);
  curve.addEventListener('click', () => change({ crossfaderCurve: curve.getAttribute('aria-pressed') === 'true' ? 'smooth' : 'sharp' }));
  const label = (text: string) => h('span', { class: 'setting-label' }, text);
  const el = h('section', { class: 'dj-settings', 'aria-label': 'DJ deck' },
    h('div', { class: 'menu-title' }, 'DJ DECK'),
    h('div', { class: 'dj-phones' }, h('div', null, label('HEADPHONES'), well(phones)), mix.el, level.el),
    h('div', { class: 'dj-setting' }, label('CROSSFADER'), curve),
    h('div', { class: 'dj-setting' }, label('COLOR FX'), well(color)),
  );
  return { el, curve, color, mix, level };
}

function statusText(status: Readonly<MixStatus>, engine: DjEngine, loading: DeckId | null): string {
  const { phase, beats } = status;
  if (phase === 'waiting') return beats === null ? 'WAITING' : 'STARTS IN ' + Math.ceil(beats);
  if (phase === 'mixing') {
    if (beats === null) return 'MIXING';
    const bars = Math.ceil(beats / 4);
    return bars + (bars === 1 ? ' BAR LEFT' : ' BARS LEFT');
  }
  if (loading) return 'LOADING ' + loading.toUpperCase();
  if (!engine.decks.a.state.loaded) return 'LOAD DECK A';
  if (!engine.decks.b.state.loaded) return 'LOAD DECK B';
  return 'READY';
}

function mixControls(assistant: DjAssistant, handlers: DjConsoleHandlers, change: (partial: Partial<MixerSettings>) => void) {
  const button = roundLegend('MIX', 'Start or stop an automatic mix');
  button.classList.add('dj-mix-button');
  let loading: DeckId | null = null;
  press(button, () => {
    const wait = loading && assistant.status.phase === 'idle';
    const message = wait ? 'Deck ' + loading!.toUpperCase() + ' is still loading.' : assistant.press();
    if (message !== null) handlers.notify(message, false);
  });
  const ring = svg('svg', { class: 'dj-mix-ring', viewBox: '0 0 100 100', 'aria-hidden': 'true' });
  const progress = svg('circle', { cx: 50, cy: 50, r: 47, pathLength: 1, 'stroke-dasharray': 1, 'stroke-dashoffset': 1 });
  ring.append(progress);
  const status = h('div', { class: 'dj-mix-status', role: 'status' });
  const bars = h('span', { class: 'pill-well' });
  let index = MIX_BARS.indexOf(DEFAULT_DJ_SETTINGS.mixBars);
  const step = (direction: number) => {
    const next = MIX_BARS[index + direction];
    if (next) change({ mixBars: next });
  };
  const half = action('½', 'Halve the mix length', () => step(-1));
  const twice = action('×2', 'Double the mix length', () => step(1));
  const smart = ledButton('SMART', { title: 'Assist manual crossfades with tempo, bass and echo' });
  smart.addEventListener('click', () => change({ smart: smart.getAttribute('aria-pressed') !== 'true' }));
  const color = choice('Color FX', COLOR_FX, 0, (index) => change({ colorFx: COLOR_FX[index] }));
  color.title = 'Choose the effect for both COLOR knobs';
  const el = h('div', { class: 'dj-mix' },
    h('div', { class: 'dj-mix-cap' }, button, ring), status,
    h('div', { class: 'dj-mix-length' }, half, bars, twice), smart,
    h('label', { class: 'dj-color' }, h('span', { class: 'dj-caption' }, 'COLOR FX'), well(color)),
  );
  let lastProgress = 0;
  let lastBeat: number | null = null;
  let flashUntil = 0;
  return {
    el, color,
    /** While a deck waits for a new song, MIX would start the old one that is still on it. */
    setLoading(id: DeckId | null) {
      loading = id;
      if (!id || assistant.status.phase !== 'waiting') return;
      assistant.press();
      handlers.notify('MIX stopped. Deck ' + id.toUpperCase() + ' gets a new song.', false);
    },
    setLength(length: MixerSettings['mixBars']) {
      index = MIX_BARS.indexOf(length);
      half.disabled = index === 0;
      twice.disabled = index === MIX_BARS.length - 1;
      showText(bars, length + ' BARS');
      assistant.setBars(length);
    },
    setSmart(on: boolean) {
      light(smart, on);
      assistant.setSmart(on);
    },
    render(engine: DjEngine, nowMs: number) {
      const current = assistant.status;
      const beat = current.phase === 'waiting' ? Math.ceil(current.beats ?? nowMs / 500) : null;
      if (beat !== null && beat !== lastBeat) flashUntil = nowMs + 150;
      lastBeat = beat;
      light(button, current.phase === 'mixing' || (beat !== null && nowMs < flashUntil));
      const fraction = current.phase === 'mixing' ? current.progress : 0;
      if (lastProgress !== fraction) {
        progress.setAttribute('stroke-dashoffset', String(1 - fraction));
        lastProgress = fraction;
      }
      showText(status, statusText(current, engine, loading));
    },
  };
}

export class MixerPanel {
  readonly el: HTMLElement;
  private readonly strips: Record<DeckId, ReturnType<typeof channel>>;
  private readonly controls: ReturnType<typeof settings>;
  private readonly mix: ReturnType<typeof mixControls>;
  private preferences: MixerSettings;
  private readonly phones: HTMLSelectElement;
  private selected: string | null = null;

  constructor(private readonly mixer: DjMixer, handlers: DjConsoleHandlers, assistant: DjAssistant, private readonly cross: Fader) {
    this.phones = choice('Headphone output device', ['Off'], 0, () => {
      const requested = this.phones.value || null;
      // Only the host can confirm that the output actually opened.
      this.phones.value = this.selected ?? '';
      handlers.onPhonesDevice(requested);
    });
    this.strips = { a: channel('a', mixer), b: channel('b', mixer) };
    this.setPhones([], null);
    const { decks, ...defaults } = DEFAULT_DJ_SETTINGS;
    this.preferences = defaults;
    const change = (partial: Partial<MixerSettings>) => {
      if (this.applySettings({ ...this.preferences, ...partial })) handlers.onSettingsChanged?.();
    };
    this.controls = settings(this.phones, change);
    this.mix = mixControls(assistant, handlers, change);
    this.mix.setSmart(defaults.smart);
    this.mix.setLength(defaults.mixBars);
    this.el = h('section', { class: 'section dj-mixer', 'aria-label': 'Mixer' },
      this.strips.a.el, this.mix.el, this.strips.b.el,
      h('div', { class: 'dj-cross' }, h('b', { 'data-deck': 'a' }, 'A'), cross.el, h('b', { 'data-deck': 'b' }, 'B')),
    );
  }

  get settingsPanel(): HTMLElement { return this.controls.el; }

  releaseFaders(id: DeckId): void {
    releaseHolds(this.strips[id].el);
    releaseHolds(this.cross.el);
  }

  settings(): MixerSettings {
    return { ...this.preferences };
  }

  applySettings(next: MixerSettings): boolean {
    const previous = this.preferences;
    const { controls, mixer } = this;
    if (next.crossfaderCurve !== previous.crossfaderCurve) {
      mixer.setCrossfaderCurve(next.crossfaderCurve);
      controls.curve.textContent = next.crossfaderCurve.toUpperCase();
      light(controls.curve, next.crossfaderCurve === 'sharp');
    }
    if (next.colorFx !== previous.colorFx) {
      mixer.setColorFx(next.colorFx);
      this.mix.color.selectedIndex = controls.color.selectedIndex = COLOR_FX.indexOf(next.colorFx);
    }
    if (next.smart !== previous.smart) this.mix.setSmart(next.smart);
    if (next.mixBars !== previous.mixBars) this.mix.setLength(next.mixBars);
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
    for (const strip of Object.values(this.strips)) strip.showCue(this.selected !== null);
  }

  setLoading(id: DeckId | null): void {
    this.mix.setLoading(id);
  }

  update(engine: DjEngine, nowMs: number): void {
    this.mix.render(engine, nowMs);
  }

  level(id: DeckId): number {
    const level = this.mixer.level(id);
    this.strips[id].meter.setLevel(meterScale(level));
    return level;
  }
}
