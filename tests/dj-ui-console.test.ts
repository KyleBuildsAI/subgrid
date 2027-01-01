import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MixStatus } from '../src/dj/dj-types';
import { DjConsole } from '../src/dj/ui/dj-console';
import { DjWaves } from '../src/dj/ui/dj-waves';
import { LabEngine } from '../src/dj/ui/lab-engine';

// Exercise the console's real event handlers in Node. Removal need not deliver lostpointercapture.
class Part extends EventTarget {
  children: Part[] = [];
  attributes = new Map<string, string>();
  className = '';
  disabled = false;
  hidden = false;
  textContent = '';
  style = { setProperty() {} };
  selectedIndex = 0;
  pointer: number | null = null;
  classList = {
    add: (...names: string[]) => { this.className += ' ' + names.join(' '); },
    remove: (name: string) => { this.className = this.className.split(' ').filter((value) => value !== name).join(' '); },
    toggle: (name: string, on: boolean) => on ? this.classList.add(name) : this.classList.remove(name),
  };
  get content() { return { firstElementChild: new Part() }; }
  get selectedOptions() { return this.children; }
  get lastElementChild() { return this.children.at(-1); }
  get isConnected() { return connected; }
  appendChild(child: Part) { this.children.push(child); }
  append(...parts: Part[]) { this.children.push(...parts); }
  replaceChild(child: Part, previous: Part) { this.children[this.children.indexOf(previous)] = child; }
  replaceChildren(...parts: Part[]) { this.children = parts; }
  setAttribute(name: string, value: string) {
    if (name === 'class') this.className = value;
    this.attributes.set(name, value);
  }
  getAttribute(name: string) { return this.attributes.get(name); }
  contains(target: Part): boolean { return this === target || this.children.some((child) => child.contains(target)); }
  find(name: string): Part[] {
    const match = this.className.split(' ').includes(name) || this.getAttribute('title') === name || this.getAttribute('aria-label') === name;
    return [...(match ? [this] : []), ...this.children.flatMap((child) => child.find(name))];
  }
  querySelectorAll() { return [...this.find('dj-pad'), ...this.find('dj-round')]; }
  animation = { pause() {}, currentTime: 0 };
  animate() { return this.animation; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  getBoundingClientRect() {
    const size = this.className.includes('dj-wheel') ? 272 : 288;
    return { left: 0, top: 0, width: size, height: size };
  }
  focus() {}
  setPointerCapture(id: number) { this.pointer = id; }
  hasPointerCapture(id: number) { return this.pointer === id; }
  releasePointerCapture() { this.pointer = null; }
  send(type: string, fields = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerId: 1, clientX: this.className.includes('dj-wheel') ? 214 : 180, clientY: 144 }, fields);
    vi.spyOn(event, 'stopPropagation');
    this.dispatchEvent(event);
    return event;
  }
}

const grid = { bpm: 120, offset: 0, downbeat: 0 };
const track = { title: 'Track', artist: '', analysis: null, grid: null };
let connected: boolean;
const observers = new Set<() => void>();
function setup() {
  const engine = new LabEngine();
  for (const deck of Object.values(engine.decks)) deck.load({ duration: 100 }, null);
  engine.update(20);
  const changed = vi.fn();
  const cuesChanged = vi.fn();
  const status: MixStatus = { phase: 'idle', from: null, to: null, beats: null, progress: 0 };
  const assistant = { status, press: vi.fn<() => string | null>(() => null), update: vi.fn(), release: vi.fn(),
    crossfaderMoved: vi.fn(), setSmart: vi.fn(), setBars: vi.fn() };
  let move!: (value: number) => void;
  const notify = vi.fn();
  const view = new DjConsole(engine, {
    onLoadRequest: vi.fn(), onDropTrack: vi.fn(), notify, onHotCuesChanged: cuesChanged,
    onPhonesDevice: vi.fn(), onSettingsChanged: changed,
  }, (moveCrossfader) => {
    move = moveCrossfader;
    return assistant;
  });
  const root = view.el as unknown as Part;
  const settings = view.settingsPanel as unknown as Part;
  return { engine, view, changed, cuesChanged, assistant, move, notify, root, settings,
    find: (name: string, index = 0) => [...root.find(name), ...settings.find(name)][index] };
}

describe('DJ console', () => {
  beforeEach(() => {
    connected = true;
    const create = () => new Part();
    vi.stubGlobal('document', { createElement: create, createElementNS: create, createTextNode: create, getElementById: create });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, cancelIdleCallback() {} }));
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0,0,0' }));
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => draw());
    vi.stubGlobal('MutationObserver', class {
      constructor(private readonly check: () => void) {}
      observe() { observers.add(this.check); }
      disconnect() { observers.delete(this.check); }
    });
  });
  afterEach(() => {
    window.dispatchEvent(new Event('blur'));
    observers.clear();
    vi.unstubAllGlobals();
  });

  it('holds tempo through stale reports, combines steps and follows the engine again on acknowledgement', () => {
    const { engine, view, find } = setup();
    const fader = find('Deck A tempo');
    fader.send('keydown', { key: 'ArrowDown' });
    engine.update(30);
    view.update(30);
    fader.send('wheel', { deltaY: 1 });
    engine.update(40);
    view.update(40);
    expect(fader.getAttribute('aria-valuetext')).toBe('+0.20%');
    engine.update(50);
    view.update(50);
    expect(engine.decks.a.state.tempo).toBeCloseTo(0.002);
    engine.decks.a.setTempo(0.03);
    engine.update(70);
    view.update(70);
    expect(fader.getAttribute('aria-valuetext')).toBe('+3.00%');
  });

  it('holds the cap throughout a drag, then abandons an unacknowledged step after 200 ms', () => {
    vi.useFakeTimers();
    try {
      const { view, find } = setup();
      const fader = find('Deck A tempo');
      fader.send('pointerdown', { clientY: 216 });
      vi.advanceTimersByTime(250);
      view.update(250);
      expect(fader.getAttribute('aria-valuetext')).toBe('+5.00%');
      fader.send('pointerup');
      view.update(251);
      expect(fader.getAttribute('aria-valuetext')).toBe('+0.00%');
      fader.send('keydown', { key: 'ArrowUp' });
      vi.advanceTimersByTime(199);
      view.update(449);
      expect(fader.getAttribute('aria-valuetext')).toBe('-0.10%');
      vi.advanceTimersByTime(1);
      view.update(450);
      expect(fader.getAttribute('aria-valuetext')).toBe('+0.00%');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the true synced tempo with the cap at the stop', () => {
    const { engine, view, find } = setup();
    engine.decks.a.setGrid(grid);
    engine.decks.b.setGrid({ ...grid, bpm: 100 });
    engine.decks.b.setSync(true);
    engine.update(40);
    view.update(40);
    const fader = find('Deck B tempo');
    expect(fader.getAttribute('aria-valuetext')).toBe('+20.00%');
    expect(fader.getAttribute('aria-valuenow')).toBe('0.1');
    expect(fader.find('dj-fader-slide')[0].animation.currentTime).toBe(1000);
  });

  it.each(['touch', 'pen'])('takes over CUE and hot previews with a second %s pointer, without a click', (pointerType) => {
    for (const name of ['dj-round', 'dj-pad']) {
      const { engine, view, find } = setup();
      const deck = engine.decks.a;
      deck.setHotCues([12]);
      engine.update(40);
      view.update(40);
      const control = find(name);
      const down = name === 'dj-round' ? vi.spyOn(deck, 'cueDown') : vi.spyOn(deck, 'hotCueDown');
      control.send('pointerdown', { pointerType });
      engine.update(60);
      view.update(60);
      expect(deck.state).toMatchObject({ playing: true, previewing: true });
      const play = find('play');
      expect(play.getAttribute('aria-label')).toBe('Play');
      play.send('pointerdown', { pointerId: 2, pointerType, isPrimary: false });
      control.send('pointerup', { pointerType });
      control.send('click', { pointerType, detail: 1 });
      engine.update(80);
      view.update(80);
      expect(deck.state).toMatchObject({ playing: true, previewing: false });
      play.send('pointerup', { pointerId: 2, pointerType });
      play.send('click', { pointerType, detail: 1 });
      engine.update(100);
      expect(deck.state.playing).toBe(true);
      expect(play.getAttribute('aria-label')).toBe('Pause');
      expect(down).toHaveBeenCalledTimes(1);
    }
  });

  it('toggles SYNC on pen down only once and preserves keyboard clicks', () => {
    const { engine, find } = setup();
    const sync = find('Sync to the master deck');
    const command = vi.spyOn(engine.decks.a, 'setSync');
    sync.send('pointerdown', { pointerType: 'pen' });
    expect(command).toHaveBeenCalledExactlyOnceWith(true);
    sync.send('click', { detail: 1 });
    expect(command).toHaveBeenCalledTimes(1);
    sync.send('click', { detail: 0 });
    expect(command).toHaveBeenCalledTimes(2);
  });

  it('enables beat controls only with a grid and limits queued loop changes at both ends', () => {
    const { engine, view, find } = setup();
    const deck = engine.decks.a;
    const half = find('Halve the loop');
    const twice = find('Double the loop');
    const beatControls = [half, twice, find('Start a beat loop or exit the current loop'), find('Beat jump length'),
      find('Jump back by the selected beats'), find('Jump forward by the selected beats')];
    for (const control of beatControls) expect(control.disabled).toBe(true);
    for (const name of ['Set loop start', 'Set loop end', 'Re-enter the last loop or leave it']) expect(find(name).disabled).toBe(false);
    deck.setGrid(grid);
    engine.update(40);
    view.update(40);
    for (const control of beatControls) expect(control.disabled).toBe(false);
    deck.loopBeats(4);
    engine.update(60);
    view.update(60);
    const scale = vi.spyOn(deck, 'loopScale');
    for (let index = 0; index < 20; index++) twice.send('click');
    expect(scale).toHaveBeenCalledTimes(4);
    engine.update(80);
    view.update(80);
    expect(deck.state.loop?.beats).toBe(64);
    expect(twice.disabled).toBe(true);
    for (let index = 0; index < 20; index++) half.send('click');
    expect(scale).toHaveBeenCalledTimes(15);
    engine.update(100);
    view.update(100);
    expect(deck.state.loop?.beats).toBe(1 / 32);
    expect(half.disabled).toBe(true);
    deck.setGrid(null);
    engine.update(120);
    view.update(120);
    for (const control of beatControls) expect(control.disabled).toBe(true);
  });

  it('saves only confirmed pad edits on the same track, including clears', () => {
    const { engine, view, find, cuesChanged } = setup();
    const deck = engine.decks.a;
    view.setTrack('a', track);
    view.update(20);
    deck.setHotCues([5]);
    engine.update(40);
    view.update(40);
    expect(cuesChanged).not.toHaveBeenCalled();
    const pad = find('dj-pad', 1);
    pad.send('pointerdown');
    pad.send('pointerup');
    view.update(41);
    expect(cuesChanged).not.toHaveBeenCalled();
    engine.update(60);
    view.update(60);
    view.update(61);
    expect(cuesChanged).toHaveBeenCalledExactlyOnceWith('a', [1]);
    expect(deck.state.hotCues[1]).toBe(0);
    pad.send('keydown', { key: 'Delete' });
    expect(cuesChanged).toHaveBeenCalledTimes(1);
    engine.update(80);
    view.update(80);
    expect(cuesChanged).toHaveBeenCalledTimes(2);
    pad.send('pointerdown');
    deck.load({ duration: 90 }, null);
    view.setTrack('a', track);
    deck.setHotCues([null, 2]);
    engine.update(100);
    view.update(100);
    expect(cuesChanged).toHaveBeenCalledTimes(2);
  });

  it('shares a scratch between the wheel and the moving waveform', () => {
    const { engine, find } = setup();
    const waves = new DjWaves(engine);
    waves.setTrack('a', track);
    const root = waves.el as unknown as Part;
    const detail = root.find('dj-wave-detail')[0];
    const wheel = find('dj-wheel');
    const start = vi.spyOn(engine.decks.a, 'scratchStart');
    const end = vi.spyOn(engine.decks.a, 'scratchEnd');
    wheel.send('pointerdown');
    detail.send('pointerdown', { pointerId: 2 });
    expect(start).toHaveBeenCalledTimes(1);
    wheel.send('pointerup');
    expect(end).not.toHaveBeenCalled();
    detail.send('pointerup', { pointerId: 2 });
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('accumulates wheel distance across both strips and keeps keyboard zoom independent', () => {
    const { engine } = setup();
    const waves = new DjWaves(engine);
    waves.setTrack('a', track);
    const root = waves.el as unknown as Part;
    const strip = root.find('dj-wave')[0];
    const detail = root.find('dj-wave-detail')[0];
    const move = vi.spyOn(engine.decks.a, 'scratchBy');
    const drag = () => {
      waves.update(0);
      detail.send('pointerdown');
      detail.send('pointermove', { clientX: 144 });
      detail.send('pointerup');
      return move.mock.calls.at(-1)?.[0];
    };
    for (let index = 0; index < 9; index++) strip.send('wheel', { deltaY: 10 });
    expect(drag()).toBe(1);
    root.find('dj-wave')[1].send('wheel', { deltaY: 15 });
    expect(drag()).toBe(2);
    detail.send('keydown', { key: '+' });
    expect(drag()).toBe(1);
    detail.send('keydown', { key: '-' });
    strip.send('wheel', { deltaY: 95 });
    expect(drag()).toBe(4);
    strip.send('wheel', { deltaX: -200, deltaY: 0 });
    expect(drag()).toBe(1);
  });

  it.each([' ', 'Enter'])('holds CUE and pads on %j, blocking repeats and shortcuts', (key) => {
    const { engine, find } = setup();
    const deck = engine.decks.a;
    for (const [button, down, up] of [
      [find('dj-pad'), vi.spyOn(deck, 'hotCueDown'), vi.spyOn(deck, 'hotCueUp')],
      [find('dj-round'), vi.spyOn(deck, 'cueDown'), vi.spyOn(deck, 'cueUp')],
    ] as const) {
      for (const repeat of [false, true]) {
        const event = button.send('keydown', { key, repeat });
        expect(event.defaultPrevented).toBe(true);
        expect(event.stopPropagation).toHaveBeenCalled();
      }
      expect(down).toHaveBeenCalledTimes(1);
      expect(up).not.toHaveBeenCalled();
      expect(button.send('keyup', { key }).stopPropagation).toHaveBeenCalled();
      expect(up).toHaveBeenCalledTimes(1);
      button.send('keydown', { key });
      button.send('blur');
      expect(up).toHaveBeenCalledTimes(2);
      button.send('keyup', { key });
      expect(up).toHaveBeenCalledTimes(2);
    }
  });

  it.each(['replacement', 'unload', 'removal'])('ends each gesture once on %s', (reason) => {
    const { engine, view, find } = setup();
    const deck = engine.decks.a;
    const scratch = vi.spyOn(deck, 'scratchEnd');
    const pad = vi.spyOn(deck, 'hotCueUp');
    const cue = vi.spyOn(deck, 'cueUp');
    const controls = ['dj-wheel', 'dj-pad', 'dj-round', 'Deck A tempo', 'Channel A level', 'Crossfader'].map((name) => find(name));
    controls.forEach((control, pointerId) => control.send('pointerdown', { pointerId }));
    if (reason === 'replacement') view.setTrack('a', { title: 'Next', artist: '', analysis: null, grid: null });
    if (reason === 'unload') {
      deck.unload();
      engine.update(40);
      view.update(40);
    }
    if (reason === 'removal') {
      connected = false;
      for (const check of observers) check();
    }
    expect(scratch).toHaveBeenCalledTimes(1);
    expect(pad).toHaveBeenCalledExactlyOnceWith(0);
    expect(cue).toHaveBeenCalledTimes(1);
    for (const [pointerId, control] of controls.entries()) {
      expect(control.pointer).toBeNull();
      expect(control.className).not.toContain('is-dragging');
      control.send('lostpointercapture', { pointerId });
      control.send('pointerup', { pointerId });
    }
    window.dispatchEvent(new Event('blur'));
    expect(scratch).toHaveBeenCalledTimes(1);
    expect(pad).toHaveBeenCalledTimes(1);
    expect(cue).toHaveBeenCalledTimes(1);
  });

  it('bends softly on the lip, lets go once and leaves the other deck held', () => {
    const { engine, view, find } = setup();
    const deck = engine.decks.a;
    const start = vi.spyOn(deck, 'scratchStart');
    const move = vi.spyOn(deck, 'scratchBy');
    const end = vi.spyOn(deck, 'scratchEnd');
    const other = vi.spyOn(engine.decks.b, 'scratchEnd');
    const wheel = find('dj-wheel');
    const second = find('dj-wheel', 1);
    second.send('pointerdown', { pointerId: 2 });
    wheel.send('pointerdown', { clientX: 265 });
    expect(start).toHaveBeenLastCalledWith('lip');
    wheel.send('pointermove', { clientX: 265, clientY: 170 });
    expect(move.mock.calls[0][0]).toBeGreaterThan(0);
    view.setTrack('a', null);
    expect(end).toHaveBeenCalledTimes(1);
    expect(wheel.pointer).toBeNull();
    wheel.send('pointerup');
    expect(end).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    second.send('pointerup', { pointerId: 2 });
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('restores partial settings silently and reports only owner changes, even before an engine report', () => {
    const { engine, view, find, changed, assistant } = setup();
    view.applySettings({ decks: { b: { tempoRange: 1, fxBeats: 2 } }, crossfaderCurve: 'sharp', smart: false, mixBars: 8, phonesMix: 0.1 });
    view.applySettings({ decks: { b: { quantize: false } }, phonesLevel: 0.8, colorFx: 'space' });
    expect(changed).not.toHaveBeenCalled();
    engine.update(40);
    expect(engine.decks.b.state).toMatchObject({ tempoRange: 1, quantize: false });
    expect(engine.mixer).toMatchObject({ curve: 'sharp', colorFx: 'space', channels: { b: { fxBeats: 2 } }, mix: 0.1, levelPhones: 0.8 });
    expect(assistant.setSmart).toHaveBeenLastCalledWith(false);
    expect(assistant.setBars).toHaveBeenLastCalledWith(8);
    expect(find('Deck B effect length in beats').selectedIndex).toBe(5);
    expect(find('Headphones level').getAttribute('aria-valuenow')).toBe('0.80');
    const snapshot = view.settings();
    snapshot.decks.b.tempoRange = 0.06;
    expect(view.settings().decks.b.tempoRange).toBe(1);
    vi.spyOn(engine.decks.a, 'setKeyLock').mockImplementation(() => {});
    find('Lock the key when changing tempo').send('click');
    expect(view.settings().decks.a.keyLock).toBe(false);
    find('Switch the crossfader curve between smooth and sharp').send('click');
    find('Double the mix length').send('click');
    find('Headphones level').send('keydown', { key: 'ArrowUp' });
    find('Deck A echo').send('keydown', { key: 'ArrowUp' });
    expect(view.settings()).toMatchObject({ crossfaderCurve: 'smooth', mixBars: 16 });
    expect(view.settings().phonesLevel).toBeCloseTo(0.825);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it('separates automatic motion from the hand and shows the live countdown', () => {
    const { engine, assistant, move, find, view, notify } = setup();
    assistant.press.mockReturnValueOnce('Load another track');
    find('dj-mix-button').send('click');
    expect(notify).toHaveBeenCalledWith('Load another track', expect.any(Boolean));
    Object.assign(assistant.status, { phase: 'waiting', beats: 8.7 });
    view.update(40);
    expect(find('dj-mix-status').textContent).toBe('STARTS IN 9');
    Object.assign(assistant.status, { phase: 'mixing', beats: 47.1, progress: 0.25 });
    view.update(60);
    expect(assistant.update).toHaveBeenCalledTimes(2);
    expect(find('dj-mix-status').textContent).toBe('12 BARS LEFT');
    move(-0.5);
    expect(engine.mixer.cross).toBe(-0.5);
    expect(find('Crossfader').getAttribute('aria-valuenow')).toBe('-0.5');
    expect(assistant.crossfaderMoved).not.toHaveBeenCalled();
    find('Crossfader').send('keydown', { key: 'ArrowRight' });
    expect(assistant.crossfaderMoved).toHaveBeenCalledExactlyOnceWith(-0.48);
    expect(engine.mixer.cross).toBe(-0.48);
  });

  it('limits mix length, routes independent effects and resets a dial without saving amounts', () => {
    const { engine, view, find, changed, root } = setup();
    expect(root.find('dj-pad')).toHaveLength(8);
    expect(view.settings()).toMatchObject({ smart: true, mixBars: 16, decks: { a: { keyLock: true, quantize: true, fxBeats: 0.5 } } });
    for (let index = 0; index < 4; index++) find('Halve the mix length').send('click');
    expect(view.settings().mixBars).toBe(4);
    expect(find('Halve the mix length').disabled).toBe(true);
    for (let index = 0; index < 4; index++) find('Double the mix length').send('click');
    expect(view.settings().mixBars).toBe(32);
    expect(find('Double the mix length').disabled).toBe(true);
    const beats = find('Deck B effect length in beats');
    beats.selectedIndex = 3;
    beats.send('change');
    expect(engine.mixer.channels.b.fxBeats).toBe(0.75);
    expect(view.settings().decks.a.fxBeats).toBe(0.5);
    changed.mockClear();
    for (const effect of ['echo', 'reverb', 'flanger', 'roll']) {
      const dial = find('Deck B ' + effect);
      expect(dial.getAttribute('aria-valuetext')).toBe('OFF');
      dial.send('keydown', { key: 'ArrowUp' });
      expect(dial.getAttribute('aria-valuetext')).toBe(effect === 'roll' ? '1' : '3%');
    }
    expect(Object.values(engine.mixer.channels.b.fx)).toEqual([0.025, 0.025, 0.025, 0.025]);
    expect(Object.values(engine.mixer.channels.a.fx)).toEqual([0, 0, 0, 0]);
    const roll = find('Deck B roll');
    for (let index = 0; index < 40; index++) roll.send('keydown', { key: 'ArrowUp' });
    expect(roll.getAttribute('aria-valuetext')).toBe('1/16');
    roll.find('knob-dial')[0].send('dblclick');
    expect(engine.mixer.channels.b.fx.roll).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it('keeps device controls in settings and shows cue buttons only on a confirmed output', () => {
    const { view, root, settings, find } = setup();
    const label = 'Headphone output device';
    expect(root.find(label)).toHaveLength(0);
    expect(settings.find(label)).toHaveLength(1);
    const cue = find('Listen to channel b in the headphones');
    expect(cue.hidden).toBe(true);
    view.setPhones([{ id: 'phones', label: 'Phones' }], 'phones');
    expect(cue.hidden).toBe(false);
    view.setPhones([], 'phones');
    expect(cue.hidden).toBe(true);
  });

  it('puts one independent bipolar COLOR dial directly below each channel LOW', () => {
    const { root, engine, find } = setup();
    for (const letter of ['A', 'B']) {
      const name = 'Channel ' + letter;
      const row = find(name).find('dj-eq')[0];
      const dial = find('Deck ' + letter + ' color');
      expect(root.find('Deck ' + letter + ' color')).toHaveLength(1);
      expect(row.children.map(control => control.getAttribute('aria-label'))).toEqual([
        name + ' trim', name + ' high EQ', name + ' middle EQ', name + ' low EQ', 'Deck ' + letter + ' color',
      ]);
      expect(dial.getAttribute('aria-valuetext')).toBe('OFF');
      dial.send('keydown', { key: letter === 'A' ? 'ArrowDown' : 'ArrowUp' });
    }
    expect(engine.mixer.channels.a.color).toBeLessThan(0);
    expect(engine.mixer.channels.b.color).toBeGreaterThan(0);
    find('Deck B color').find('knob-dial')[0].send('dblclick');
    expect(engine.mixer.channels.b.color).toBe(0);
    expect(engine.mixer.channels.a.color).toBeLessThan(0);
  });

  it('chooses Color FX in the mixer and keeps each deck amount and the saved selector in sync', () => {
    const { root, settings, view, changed, find, engine } = setup();
    const selector = root.find('Color FX')[0];
    const saved = settings.find('Color FX')[0];
    expect(selector.children).toHaveLength(6);
    selector.selectedIndex = 3;
    selector.send('change');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(saved.selectedIndex).toBe(3);
    expect(engine.mixer.colorFx).toBe('crush');
    expect(view.settings().colorFx).toBe('crush');
    find('Deck A color').send('keydown', { key: 'ArrowUp' });
    expect(engine.mixer.channels.a.color).toBeGreaterThan(0);
    expect(engine.mixer.channels.b.color).toBe(0);
    saved.selectedIndex = 4;
    saved.send('change');
    expect(selector.selectedIndex).toBe(4);
    view.applySettings({ colorFx: 'space' });
    expect(selector.selectedIndex).toBe(1);
    expect(saved.selectedIndex).toBe(1);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('flashes only the stationary warning arcs and keeps both waveforms readable', () => {
    const { engine, view, find } = setup();
    const style = vi.fn((part: Part) => ({ getPropertyValue: () => part.getAttribute('data-deck') === 'b' ? '74,168,255' : '157,255,30' }));
    vi.stubGlobal('getComputedStyle', style);
    const waves = new DjWaves(engine);
    const strips = (waves.el as unknown as Part).find('dj-wave');
    waves.setTrack('a', track);
    waves.setTrack('b', track);
    engine.decks.b.seek(85);
    engine.decks.b.play();
    const frame = (time: number) => {
      engine.update(time);
      view.update(time);
      waves.update(time);
    };
    frame(40);
    expect(style.mock.calls.map(([part]) => part.getAttribute('data-deck'))).toEqual(['a', 'b']);
    frame(641);
    expect(find('dj-wheel', 1).find('dj-warning')[0].hidden).toBe(false);
    expect(find('dj-wheel', 0).find('dj-warning')[0].hidden).toBe(true);
    expect(find('dj-wheel', 1).className).not.toContain('is-dark');
    expect(strips[1].find('dj-wave-overview')[0].className).not.toContain('is-dark');
    expect(strips[1].find('dj-wave-detail')[0].className).not.toContain('is-dark');
    expect(strips[0].find('dj-wave-overview')[0].className).not.toContain('is-dark');
    engine.decks.b.pause();
    frame(665);
    expect(find('dj-wheel', 1).find('dj-warning')[0].hidden).toBe(true);
    expect(find('dj-wheel', 1).className).not.toContain('is-dark');
    expect(strips[1].find('dj-wave-overview')[0].className).not.toContain('is-dark');
    expect(style).toHaveBeenCalledTimes(2);
    waves.markDirty();
    expect(style).toHaveBeenCalledTimes(4);
  });

  it('lights the waiting cap on beats and shows the progress around it when mixing', () => {
    const { assistant, find, view, engine } = setup();
    const button = find('dj-mix-button');
    const ring = find('dj-mix-ring').children[0];
    expect(find('dj-mix-status').textContent).toBe('READY');
    Object.assign(assistant.status, { phase: 'waiting', beats: 9 });
    view.update(40);
    expect(button.className).toContain('is-on');
    view.update(240);
    expect(button.className).not.toContain('is-on');
    assistant.status.beats = 8;
    view.update(540);
    expect(button.className).toContain('is-on');
    Object.assign(assistant.status, { phase: 'mixing', progress: 0.25, beats: null });
    view.update(850);
    expect(button.className).toContain('is-on');
    expect(ring.getAttribute('stroke-dashoffset')).toBe('0.75');
    engine.decks.b.unload();
    engine.update(900);
    assistant.status.phase = 'idle';
    view.update(900);
    expect(ring.getAttribute('stroke-dashoffset')).toBe('1');
    expect(find('dj-mix-status').textContent).toBe('LOAD DECK B');
    view.setLoading('b', 'Arrival');
    expect(find('dj-hub-load', 1).lastElementChild?.textContent).toBe('LOADING');
    view.setLoading('b', null);
    expect(find('dj-hub-load', 1).lastElementChild?.textContent).toBe('LOAD');
  });

  it('permits PLAY while analysing and preserves a held CUE as MIX becomes ready', () => {
    const { assistant, engine, view, find } = setup();
    view.setLoading('a', 'Track');
    view.setTrack('a', { ...track, analysing: true });
    view.setLoading('a', null);
    const deck = find('dj-deck');
    expect(deck.getAttribute('aria-busy')).toBe('false');
    expect(deck.getAttribute('data-analysis')).toBe('pending');
    expect(find('dj-title').children[1].textContent).toBe('ANALYSING');
    find('play').send('click');
    engine.update(40);
    view.update(40);
    expect(engine.decks.a.state.playing).toBe(true);
    find('dj-mix-button').send('click');
    expect(assistant.press).not.toHaveBeenCalled();
    engine.decks.a.pause();
    engine.decks.a.seek(0);
    engine.update(60);
    const cue = find('dj-round');
    cue.send('pointerdown');
    engine.update(80);
    expect(engine.decks.a.state.previewing).toBe(true);
    view.setTrack('a', { ...track, grid }, true);
    engine.update(100);
    expect(engine.decks.a.state.previewing).toBe(true);
    cue.send('pointerup');
    engine.update(120);
    expect(engine.decks.a.state.previewing).toBe(false);
    find('dj-mix-button').send('click');
    expect(assistant.press).toHaveBeenCalledOnce();
  });

  it('enables the MIX fallback after analysis without beats and allows saved grids immediately', () => {
    const { assistant, view, find } = setup();
    view.setTrack('b', { ...track, analysing: true });
    const mix = find('dj-mix-button');
    mix.send('click');
    expect(assistant.press).not.toHaveBeenCalled();
    view.setTrack('b', { ...track, analysing: false }, true);
    mix.send('click');
    expect(assistant.press).toHaveBeenCalledOnce();
    view.setTrack('b', { ...track, grid, analysing: true });
    mix.send('click');
    expect(assistant.press).toHaveBeenCalledTimes(2);
  });

  it('never mixes into the old song of a deck that is getting a new one', () => {
    const { assistant, find, view, notify, engine } = setup();
    const mix = find('dj-mix-button');
    view.setLoading('b', 'Arrival');
    engine.update(30);
    view.update(30);
    expect(find('dj-mix-status').textContent).toBe('LOADING B');
    mix.send('click');
    expect(assistant.press).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith('Deck B is still loading.', false);
    view.setLoading('b', null);
    mix.send('click');
    expect(assistant.press).toHaveBeenCalledTimes(1);
    assistant.status.phase = 'waiting';
    view.setLoading('a', 'Other');
    expect(assistant.press).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith('MIX stopped. Deck A gets a new song.', false);
  });

  it('keeps the old transport alive while loading, then restores the latest title', () => {
    const { engine, view, find } = setup();
    view.setTrack('a', track);
    view.setLoading('a', 'Next');
    const panel = find('dj-deck');
    expect(panel.getAttribute('aria-busy')).toBe('true');
    expect(find('dj-title').children.map((child) => child.textContent)).toEqual(['Next', 'LOADING']);
    find('play').send('click');
    engine.update(40);
    view.update(40);
    expect(engine.decks.a.state.playing).toBe(true);
    view.setLoading('a', null);
    expect(panel.getAttribute('aria-busy')).toBe('false');
    expect(find('dj-title').children[0].textContent).toBe('Track');
  });
});
