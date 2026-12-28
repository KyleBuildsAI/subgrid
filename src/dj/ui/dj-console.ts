import type { TrackAnalysis } from '../../audio/analysis-core';
import type { GridOverride } from '../../audio/features';
import { installDefs, ledButton, PlayButton } from '../../ui/controls';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { Knob } from '../../ui/knob';
import { BEAT_FX, DECK_IDS, FX_BEATS, ROLL_BEATS, HOT_CUES, JUMP_BEATS, LOOP_BEATS, TEMPO_RANGES, type DeckId, type DeckState, type DjAssistant, type DjDeck, type DjEngine, type DjMixer } from '../dj-types';
import { DEFAULT_DJ_SETTINGS, sanitizeDjSettings, type DeckSettings, type DjSettings, type DjSettingsPatch } from './dj-settings';
import { EndWarning } from './end-warning';
import { Fader } from './fader';
import { releaseHolds } from './holds';
import { JogWheel } from './jog-wheel';
import { MixerPanel } from './mixer-panel';
import { action, choice, hold, light, press, roundLegend, well } from './panel-parts';
import { beatText, clockText, loopText, showText, tempoText } from './readout';

export interface DjConsoleHandlers {
  onLoadRequest(id: DeckId): void;
  onDropTrack(id: DeckId, data: DataTransfer): void;
  onPhonesDevice(id: string | null): void;
  /** The owner has set or cleared these pads. */
  onHotCuesChanged(id: DeckId, pads: number[]): void;
  onSettingsChanged?(): void;
  notify(message: string, isError: boolean): void;
}

export interface DjTrackInfo {
  title: string;
  artist: string;
  analysis: TrackAnalysis | null;
  analysing?: boolean;
  grid: GridOverride | null;
}

function hotPads(deck: DjDeck, edited: (index: number) => void): HTMLButtonElement[] {
  return Array.from({ length: HOT_CUES }, (_, index) => {
    const letter = String.fromCharCode(65 + index);
    const name = `Hot cue ${letter}`;
    const pad = h('button', {
      type: 'button', class: 'pill-btn dj-pad', 'aria-label': name,
      title: `${name} · Set or jump · Shift-click, right-click or Delete to clear`,
    }, letter);
    hold(pad, () => {
      const empty = deck.state.hotCues[index] === null;
      deck.hotCueDown(index);
      if (empty) edited(index);
    }, () => deck.hotCueUp(index), () => {
      if (deck.state.hotCues[index] === null) return;
      deck.clearHotCue(index);
      edited(index);
    });
    return pad;
  });
}

function beatJump(deck: DjDeck) {
  let length: number = 4;
  const select = choice('Beat jump length', JUMP_BEATS.map(String), JUMP_BEATS.indexOf(4), (index) => { length = JUMP_BEATS[index]; });
  const back = action('', 'Jump back by the selected beats', () => deck.beatJump(-length));
  const forward = action('', 'Jump forward by the selected beats', () => deck.beatJump(length));
  back.append(icon('chevLeft'));
  forward.append(icon('chevRight'));
  return { el: h('div', { class: 'dj-three' }, back, well(select), forward), controls: [back, select, forward] };
}

class Transport {
  readonly el: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly length: HTMLButtonElement;
  private readonly play = new PlayButton('Play or pause');
  private readonly cue = roundLegend('CUE', 'Set the cue, return to it or hold to listen');
  private readonly half: HTMLButtonElement;
  private readonly double: HTMLButtonElement;
  private readonly jump: ReturnType<typeof beatJump>;
  private beats = 4;
  private pendingLength: number | null = null;
  private pendingUntil = 0;

  constructor(deck: DjDeck) {
    this.toggle = action('RELOOP', 'Re-enter the last loop or leave it', () => deck.loopToggle());
    this.length = action(beatText(this.beats), 'Start a beat loop or exit the current loop', () => {
      if (!deck.state.trackBpm) return;
      if (deck.state.loop?.active) deck.loopToggle();
      else deck.loopBeats(this.beats);
    });
    const scale = (factor: 0.5 | 2) => {
      const state = deck.state;
      if (!state.trackBpm) return;
      const next = this.lengthInBeats(state) * factor;
      if (next < LOOP_BEATS[0] || next > LOOP_BEATS[LOOP_BEATS.length - 1]) return;
      if (state.loop?.active) {
        // A burst of presses can reach the stop before the first new length is reported.
        this.pendingLength = next;
        this.pendingUntil = performance.now() + 200;
        deck.loopScale(factor);
      } else {
        this.beats = next;
        showText(this.length, beatText(next));
      }
      this.enableBeats(state);
    };
    this.half = action('½', 'Halve the loop', () => scale(0.5));
    this.double = action('×2', 'Double the loop', () => scale(2));
    this.jump = beatJump(deck);
    hold(this.cue, () => deck.cueDown(), () => deck.cueUp());
    press(this.play.el, () => deck.state.playing && !deck.state.previewing ? deck.pause() : deck.play());
    this.el = h('div', { class: 'dj-transport' },
      h('div', { class: 'dj-caption' }, 'LOOP'),
      h('div', { class: 'dj-loop-points' },
        action('IN', 'Set loop start', () => deck.loopIn()), action('OUT', 'Set loop end', () => deck.loopOut()), this.toggle),
      h('div', { class: 'dj-three' }, this.half, this.length, this.double),
      h('div', { class: 'dj-caption' }, 'BEAT JUMP'), this.jump.el, this.cue, this.play.el,
    );
  }

  private lengthInBeats(state: Readonly<DeckState>): number {
    const loop = state.loop;
    if (!loop?.active || !state.trackBpm) return this.beats;
    return this.pendingLength ?? loop.beats ?? (loop.end - loop.start) * state.trackBpm / 60;
  }

  private enableBeats(state: Readonly<DeckState>): void {
    const off = !state.loaded || !state.trackBpm;
    const length = this.lengthInBeats(state);
    if (this.length.disabled !== off) this.length.disabled = off;
    for (const control of this.jump.controls) {
      if (control.disabled !== off) control.disabled = off;
    }
    const atMinimum = off || length / 2 < LOOP_BEATS[0];
    const atMaximum = off || length * 2 > LOOP_BEATS[LOOP_BEATS.length - 1];
    if (this.half.disabled !== atMinimum) this.half.disabled = atMinimum;
    if (this.double.disabled !== atMaximum) this.double.disabled = atMaximum;
  }

  update(state: Readonly<DeckState>, level: number): void {
    const loop = state.loop;
    if (!loop?.active || !state.trackBpm || (this.pendingLength !== null &&
      (loop.beats === this.pendingLength || performance.now() >= this.pendingUntil))) this.pendingLength = null;
    if (loop?.active && loop.beats !== null) this.beats = loop.beats;
    this.enableBeats(state);
    showText(this.toggle, loop?.active ? 'EXIT' : 'RELOOP');
    light(this.toggle, !!loop?.active);
    showText(this.length, loopText(loop, this.beats));
    light(this.length, !!loop?.active);
    light(this.cue, state.loaded && (state.previewing || (!state.playing && Math.abs(state.position - state.cue) < 0.01)));
    this.play.setPlaying(state.playing && !state.previewing);
    this.play.setKick(level);
  }
}

type TempoSettings = Omit<DeckSettings, 'fxBeats'>;

class TempoPanel {
  readonly el: HTMLElement;
  private preferences: TempoSettings;
  private readonly range: HTMLButtonElement;
  private readonly fader: Fader;
  private readonly modes: [HTMLButtonElement, keyof DeckState][] = [];

  constructor(private readonly deck: DjDeck, handlers: DjConsoleHandlers) {
    // A save can happen before the audio thread has reported the new switch positions.
    const { keyLock, quantize, tempoRange } = deck.state;
    this.preferences = { keyLock, quantize, tempoRange };
    const change = (partial: Partial<TempoSettings>) => {
      this.applySettings({ ...this.preferences, ...partial });
      handlers.onSettingsChanged?.();
    };
    const mode = (label: string, title: string, field: keyof DeckState, set: (on: boolean) => void) => {
      const button = ledButton(label, { title });
      const toggle = () => set(!this.enabled(field));
      if (field === 'synced') press(button, toggle);
      else button.addEventListener('click', toggle);
      this.modes.push([button, field]);
      return button;
    };
    this.range = action('', 'Change the tempo range', () => {
      const index = TEMPO_RANGES.indexOf(this.preferences.tempoRange);
      change({ tempoRange: TEMPO_RANGES[(index + 1) % TEMPO_RANGES.length] });
    });
    const range = deck.state.tempoRange;
    this.fader = new Fader({
      label: `Deck ${deck.id.toUpperCase()} tempo`, defaultValue: 0, min: -range, max: range, tempo: true,
      format: tempoText, onInput: (amount) => deck.setTempo(amount),
    });
    this.el = h('div', { class: 'dj-tempo' },
      h('div', { class: 'dj-modes' },
        mode('SYNC', 'Sync to the master deck', 'synced', (on) => deck.setSync(on)),
        mode('MASTER', 'Make this deck the tempo master', 'master', () => deck.setMaster()),
        mode('KEY', 'Lock the key when changing tempo', 'keyLock', (on) => change({ keyLock: on })),
        mode('SLIP', 'Keep time during scratches and loops', 'slip', (on) => deck.setSlip(on)),
        mode('Q', 'Quantize to the beat', 'quantize', (on) => change({ quantize: on })),
        mode('REV', 'Play in reverse', 'reverse', (on) => deck.setReverse(on)),
      ),
      h('div', { class: 'dj-pitch' },
        h('div', { class: 'dj-pitch-scale', 'aria-hidden': 'true' }, h('span', null, '−'), h('span', null, '0'), h('span', null, '+')),
        this.fader.el, h('span', { class: 'section-label' }, 'TEMPO'),
      ), this.range,
    );
  }

  settings(): TempoSettings {
    return { ...this.preferences };
  }

  applySettings(next: TempoSettings): void {
    const previous = this.preferences;
    if (next.keyLock !== previous.keyLock) this.deck.setKeyLock(next.keyLock);
    if (next.quantize !== previous.quantize) this.deck.setQuantize(next.quantize);
    if (next.tempoRange !== previous.tempoRange) this.deck.setTempoRange(next.tempoRange);
    this.preferences = next;
    this.update();
  }

  private enabled(field: keyof DeckState): boolean {
    return field === 'keyLock' || field === 'quantize' ? this.preferences[field] : !!this.deck.state[field];
  }

  update(): void {
    for (const [button, field] of this.modes) light(button, this.enabled(field));
    const range = this.preferences.tempoRange;
    this.fader.setRange(-range, range);
    this.fader.setValue(this.deck.state.tempo);
    showText(this.range, `±${Math.round(range * 100)}%`);
  }
}

function deckEffects(id: DeckId, mixer: DjMixer) {
  const name = 'Deck ' + id.toUpperCase();
  const dials = BEAT_FX.map((effect) => {
    const dial = new Knob({
      label: effect, size: 'sm', value: 0, defaultValue: 0,
      onInput: (amount) => mixer.setDeckFx(id, effect, amount),
      format(amount) {
        if (!amount) return 'OFF';
        if (effect === 'roll') return beatText(ROLL_BEATS[Math.ceil(amount * ROLL_BEATS.length) - 1]);
        return Math.max(1, Math.round(amount * 100)) + '%';
      },
    });
    dial.el.title = name + ' ' + effect + (effect === 'roll' ? ' in beats' : '') + ' · Shift for fine control · Double-click to turn off';
    dial.el.setAttribute('aria-label', name + ' ' + effect);
    return dial.el;
  });
  const filter = new Knob({
    label: 'COLOR', size: 'sm', min: -1, value: 0, defaultValue: 0, bipolar: true,
    centreIsOff: true, isCentre: (amount) => Math.abs(amount) < 0.001,
    format: (amount) => Math.round(amount * 100) ? (amount > 0 ? '+' : '') + Math.round(amount * 100) : 'OFF',
    onInput: (amount) => mixer.setColor(id, amount),
  });
  filter.el.title = name + ' color · Choose Color FX in the mixer · Double-click to reset';
  filter.el.setAttribute('aria-label', name + ' color');
  filter.el.classList.add('dj-filter');
  return { filter: filter.el, row: h('div', { class: 'dj-effects' }, ...dials) };
}

class DeckPanel {
  readonly el: HTMLElement;
  private readonly title = h('strong');
  private readonly artist = h('span');
  private readonly elapsed = h('span');
  private readonly remaining = h('span');
  private readonly bpm = h('span');
  private readonly tempo = h('span');
  private readonly pads: HTMLButtonElement[];
  private readonly pendingCues = new Set<number>();
  private readonly reportedCues = Array<number | null>(HOT_CUES).fill(null);
  private readonly wheel: JogWheel;
  private readonly transport: Transport;
  private readonly pitch: TempoPanel;
  private readonly beats: HTMLSelectElement;
  private readonly warning = new EndWarning();
  private info: DjTrackInfo | null = null;
  loading: string | null = null;
  private loaded?: boolean;
  private lastElapsed = -1;
  private lastRemaining = -1;

  constructor(private readonly deck: DjDeck, private readonly handlers: DjConsoleHandlers, private readonly mixer: MixerPanel, private readonly sound: DjMixer) {
    const id = deck.id;
    const letter = id.toUpperCase();
    const load = () => handlers.onLoadRequest(id);
    const track = h('button', { class: 'dj-title', type: 'button', title: `Load a track on deck ${letter}` }, this.title, this.artist);
    track.addEventListener('click', (event) => {
      if (event.detail > 1) return;
      load();
    });
    this.pads = hotPads(deck, (index) => this.pendingCues.add(index));
    this.wheel = new JogWheel(deck, load);
    this.transport = new Transport(deck);
    this.pitch = new TempoPanel(deck, handlers);
    const effects = deckEffects(id, sound);
    const defaults = DEFAULT_DJ_SETTINGS.decks[id];
    this.beats = choice('Deck ' + letter + ' effect length in beats', FX_BEATS.map(beatText), FX_BEATS.findIndex((beats) => beats === defaults.fxBeats), (index) => {
      sound.setDeckFxBeats(id, FX_BEATS[index]);
      handlers.onSettingsChanged?.();
    });
    this.applySettings(defaults);
    sound.setDeckFxBeats(id, defaults.fxBeats);
    this.el = h('section', { class: 'section dj-deck', 'aria-busy': 'false', 'data-deck': id, 'aria-label': `Deck ${letter}` },
      h('div', { class: 'dj-readout' },
        h('b', { class: 'dj-letter' }, letter), track,
        h('div', { class: 'dj-clock', title: 'Elapsed and remaining track time' }, this.elapsed, this.remaining),
        h('div', { class: 'bpm-value' }, this.bpm, h('small', null, 'BPM')),
        h('div', { class: 'dj-rate' }, h('small', null, 'TEMPO'), this.tempo),
      ),
      h('div', { class: 'dj-row' }, h('div', { class: 'dj-pads' }, ...this.pads), effects.row),
      h('div', { class: 'dj-hardware' }, this.transport.el, this.wheel.el, this.pitch.el, effects.filter,
        h('div', { class: 'dj-beats' }, well(this.beats), h('span', { class: 'dj-caption' }, 'BEATS'))),
    );
    const over = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      this.el.classList.add('is-dragover');
    };
    this.el.addEventListener('dragenter', over);
    this.el.addEventListener('dragover', over);
    this.el.addEventListener('dragleave', (event) => {
      if (!(event.relatedTarget instanceof Node) || !this.el.contains(event.relatedTarget)) this.el.classList.remove('is-dragover');
    });
    this.el.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.el.classList.remove('is-dragover');
      if (event.dataTransfer) handlers.onDropTrack(id, event.dataTransfer);
      else handlers.notify('Could not read the dropped track', true);
    });
    this.setTrack(null);
    this.update(0, 0);
  }

  private release(): void {
    this.pendingCues.clear();
    releaseHolds(this.el);
    this.mixer.releaseFaders(this.deck.id);
  }

  get waitingForMix(): boolean {
    return this.loading !== null || (!!this.info?.analysing && !this.info.grid);
  }

  setTrack(info: DjTrackInfo | null, sameSong = false): void {
    if (!sameSong) this.release();
    this.info = info;
    this.el.setAttribute('data-analysis', info?.analysing ? 'pending' : info?.analysis ? 'ready' : 'unavailable');
    this.showTitle();
  }

  setLoading(title: string | null): void {
    this.loading = title;
    this.el.setAttribute('aria-busy', String(title !== null));
    this.wheel.setLoading(title !== null);
    this.showTitle();
  }

  private showTitle(): void {
    showText(this.title, this.loading ?? this.info?.title ?? 'NO TRACK');
    const subtitle = this.info?.analysing ? 'ANALYSING' : this.info?.artist ?? 'Drop a track or click to load';
    showText(this.artist, this.loading !== null ? 'LOADING' : subtitle);
  }

  settings(): DeckSettings {
    return { ...this.pitch.settings(), fxBeats: FX_BEATS[this.beats.selectedIndex] };
  }

  applySettings({ fxBeats, ...tempo }: DeckSettings): void {
    this.pitch.applySettings(tempo);
    if (fxBeats !== FX_BEATS[this.beats.selectedIndex]) {
      this.beats.selectedIndex = FX_BEATS.findIndex((value) => value === fxBeats);
      this.sound.setDeckFxBeats(this.deck.id, fxBeats);
    }
  }

  update(level: number, nowMs: number): void {
    const state = this.deck.state;
    if (this.loaded !== state.loaded) {
      if (!state.loaded) this.release();
      this.loaded = state.loaded;
      this.el.classList.toggle('is-loaded', this.loaded);
      for (const button of this.el.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('.dj-pads button, .dj-transport button, .dj-transport select')) {
        button.disabled = !this.loaded;
      }
    }
    const elapsed = Math.max(0, state.audiblePosition);
    const remaining = Math.max(0, state.duration - elapsed);
    if (Math.round(elapsed * 10) !== this.lastElapsed) {
      this.lastElapsed = Math.round(elapsed * 10);
      showText(this.elapsed, clockText(elapsed));
    }
    if (Math.round(remaining * 10) !== this.lastRemaining) {
      this.lastRemaining = Math.round(remaining * 10);
      showText(this.remaining, '-' + clockText(remaining));
    }
    showText(this.bpm, state.bpm?.toFixed(1) ?? '--.-');
    showText(this.tempo, tempoText(state.tempo));
    // A load or restore also changes the list. Save only edits made on this track's pads.
    const changed: number[] = [];
    for (let index = 0; index < this.pads.length; index++) {
      const cue = state.hotCues[index];
      light(this.pads[index], state.loaded && cue != null);
      if (cue !== this.reportedCues[index]) {
        this.reportedCues[index] = cue;
        if (this.pendingCues.delete(index)) changed.push(index);
      }
    }
    if (changed.length && state.loaded) this.handlers.onHotCuesChanged(this.deck.id, changed);
    this.wheel.update(state, this.warning.lit(state, nowMs));
    this.pitch.update();
    this.transport.update(state, level);
  }
}

export class DjConsole {
  readonly el: HTMLElement;
  private readonly panels: Record<DeckId, DeckPanel>;
  private readonly mixer: MixerPanel;
  readonly settingsPanel: HTMLElement;
  private readonly assistant: DjAssistant;

  constructor(private readonly engine: DjEngine, handlers: DjConsoleHandlers, createAssistant: (moveCrossfader: (value: number) => void) => DjAssistant) {
    installDefs();
    const cross = new Fader({
      label: 'Crossfader', min: -1, max: 1, horizontal: true, defaultValue: 0,
      format: (value) => value === 0 ? 'Centre' : (value < 0 ? 'A ' : 'B ') + Math.round(Math.abs(value) * 100) + '%',
      onInput: (value) => {
        engine.mixer.setCrossfader(value);
        this.assistant.crossfaderMoved(value);
      },
    });
    this.assistant = createAssistant((value) => {
      cross.setValue(value);
      engine.mixer.setCrossfader(value);
    });
    this.mixer = new MixerPanel(engine.mixer, handlers, this.assistant, cross);
    this.settingsPanel = this.mixer.settingsPanel;
    const panel = (id: DeckId) => new DeckPanel(engine.decks[id], handlers, this.mixer, engine.mixer);
    this.panels = { a: panel('a'), b: panel('b') };
    this.mixer.update(engine, 0);
    this.el = h('div', { class: 'dj-console' }, this.panels.a.el, this.mixer.el, this.panels.b.el);
    this.el.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    });
  }

  settings(): DjSettings {
    return { ...this.mixer.settings(), decks: { a: this.panels.a.settings(), b: this.panels.b.settings() } };
  }

  applySettings(partial: DjSettingsPatch): void {
    const current = this.settings();
    const { decks, ...mixer } = sanitizeDjSettings({
      ...current, ...partial,
      decks: {
        a: { ...current.decks.a, ...partial.decks?.a },
        b: { ...current.decks.b, ...partial.decks?.b },
      },
    });
    this.panels.a.applySettings(decks.a);
    this.panels.b.applySettings(decks.b);
    this.mixer.applySettings(mixer);
  }

  setTrack(id: DeckId, info: DjTrackInfo | null, sameSong = false): void {
    this.panels[id].setTrack(info, sameSong);
    this.updateMixLoading();
  }

  setLoading(id: DeckId, title: string | null): void {
    this.panels[id].setLoading(title);
    this.updateMixLoading();
  }

  private updateMixLoading(): void {
    this.mixer.setLoading(DECK_IDS.find((deck) => this.panels[deck].waitingForMix) ?? null);
  }

  setPhones(devices: { id: string; label: string }[], selected: string | null): void {
    this.mixer.setPhones(devices, selected);
  }

  /** The host advances the engine once before either view reads the decks. */
  update(nowMs: number): void {
    this.assistant.update();
    this.mixer.update(this.engine, nowMs);
    this.panels.a.update(this.mixer.level('a'), nowMs);
    this.panels.b.update(this.mixer.level('b'), nowMs);
  }
}
