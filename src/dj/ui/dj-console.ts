import type { TrackAnalysis } from '../../audio/analysis-core';
import type { GridOverride } from '../../audio/features';
import { installDefs, ledButton, PlayButton } from '../../ui/controls';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { HOT_CUES, JUMP_BEATS, LOOP_BEATS, TEMPO_RANGES, type DeckId, type DeckState, type DjDeck, type DjEngine } from '../dj-types';
import { sanitizeDjSettings, type DeckSettings, type DjSettings, type DjSettingsPatch } from './dj-settings';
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
  onHotCuesChanged(id: DeckId): void;
  onSettingsChanged?(): void;
  notify(message: string, isError: boolean): void;
}

export interface DjTrackInfo {
  title: string;
  artist: string;
  analysis: TrackAnalysis | null;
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

class TempoPanel {
  readonly el: HTMLElement;
  private preferences: DeckSettings;
  private readonly range: HTMLButtonElement;
  private readonly fader: Fader;
  private readonly modes: [HTMLButtonElement, keyof DeckState][] = [];

  constructor(private readonly deck: DjDeck, handlers: DjConsoleHandlers) {
    // A save can happen before the audio thread has reported the new switch positions.
    const { keyLock, quantize, tempoRange } = deck.state;
    this.preferences = { keyLock, quantize, tempoRange };
    const change = (partial: Partial<DeckSettings>) => {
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

  settings(): DeckSettings {
    return { ...this.preferences };
  }

  applySettings(next: DeckSettings): void {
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
  readonly pitch: TempoPanel;
  private loaded?: boolean;
  private lastElapsed = -1;
  private lastRemaining = -1;

  constructor(private readonly deck: DjDeck, private readonly handlers: DjConsoleHandlers, private readonly mixer: MixerPanel) {
    const id = deck.id;
    const letter = id.toUpperCase();
    const load = () => handlers.onLoadRequest(id);
    const track = h('button', { class: 'dj-title', type: 'button', title: `Load a track on deck ${letter}` }, this.title, this.artist);
    track.addEventListener('click', load);
    this.pads = hotPads(deck, (index) => this.pendingCues.add(index));
    this.wheel = new JogWheel(deck, load);
    this.transport = new Transport(deck);
    this.pitch = new TempoPanel(deck, handlers);
    this.el = h('section', { class: 'section dj-deck', 'data-deck': id, 'aria-label': `Deck ${letter}` },
      h('div', { class: 'dj-readout' },
        h('b', { class: 'dj-letter' }, letter), track,
        h('div', { class: 'dj-clock', title: 'Elapsed and remaining track time' }, this.elapsed, this.remaining),
        h('div', { class: 'bpm-value' }, this.bpm, h('small', null, 'BPM')),
        h('div', { class: 'dj-rate' }, h('small', null, 'TEMPO'), this.tempo),
      ),
      h('div', { class: 'dj-pads' }, ...this.pads),
      h('div', { class: 'dj-hardware' }, this.transport.el, this.wheel.el, this.pitch.el),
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
    this.update(0);
  }

  private release(): void {
    this.pendingCues.clear();
    releaseHolds(this.el);
    this.mixer.releaseFaders(this.deck.id);
  }

  setTrack(info: DjTrackInfo | null): void {
    this.release();
    showText(this.title, info?.title ?? 'NO TRACK');
    showText(this.artist, info?.artist ?? 'Drop a track or click to load');
  }

  update(level: number): void {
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
    let changed = false;
    for (let index = 0; index < this.pads.length; index++) {
      const cue = state.hotCues[index];
      light(this.pads[index], state.loaded && cue != null);
      if (cue !== this.reportedCues[index]) {
        this.reportedCues[index] = cue;
        if (this.pendingCues.delete(index)) changed = true;
      }
    }
    if (changed && state.loaded) this.handlers.onHotCuesChanged(this.deck.id);
    this.wheel.update(state);
    this.pitch.update();
    this.transport.update(state, level);
  }
}

export class DjConsole {
  readonly el: HTMLElement;
  private readonly panels: Record<DeckId, DeckPanel>;
  private readonly mixer: MixerPanel;

  constructor(engine: DjEngine, handlers: DjConsoleHandlers) {
    installDefs();
    this.mixer = new MixerPanel(engine.mixer, handlers);
    this.panels = { a: new DeckPanel(engine.decks.a, handlers, this.mixer), b: new DeckPanel(engine.decks.b, handlers, this.mixer) };
    this.el = h('div', { class: 'dj-console' }, this.panels.a.el, this.mixer.el, this.panels.b.el);
    this.el.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    });
  }

  settings(): DjSettings {
    return { ...this.mixer.settings(), decks: { a: this.panels.a.pitch.settings(), b: this.panels.b.pitch.settings() } };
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
    this.panels.a.pitch.applySettings(decks.a);
    this.panels.b.pitch.applySettings(decks.b);
    this.mixer.applySettings(mixer);
  }

  setTrack(id: DeckId, info: DjTrackInfo | null): void {
    this.panels[id].setTrack(info);
  }

  setPhones(devices: { id: string; label: string }[], selected: string | null): void {
    this.mixer.setPhones(devices, selected);
  }

  /** The host advances the engine once before either view reads the decks. */
  update(_nowMs: number): void {
    this.panels.a.update(this.mixer.update('a'));
    this.panels.b.update(this.mixer.update('b'));
  }
}
