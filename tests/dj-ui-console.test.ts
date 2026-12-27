import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DjConsole } from '../src/dj/ui/dj-console';
import { DjWaves } from '../src/dj/ui/dj-waves';
import { LabEngine } from '../src/dj/ui/lab-engine';

// Exercise the console's real event handlers in Node. Removal need not deliver lostpointercapture.
class Part extends EventTarget {
  children: Part[] = [];
  attributes = new Map<string, string>();
  className = '';
  disabled = false;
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
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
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
  getBoundingClientRect() { return { left: 0, top: 0, width: 288, height: 288 }; }
  focus() {}
  setPointerCapture(id: number) { this.pointer = id; }
  hasPointerCapture(id: number) { return this.pointer === id; }
  releasePointerCapture() { this.pointer = null; }
  send(type: string, fields = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerId: 1, clientX: 180, clientY: 144 }, fields);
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
  const view = new DjConsole(engine, {
    onLoadRequest: vi.fn(), onDropTrack: vi.fn(), notify: vi.fn(), onHotCuesChanged: cuesChanged,
    onPhonesDevice: vi.fn(), onSettingsChanged: changed,
  });
  const root = view.el as unknown as Part;
  return { engine, view, changed, cuesChanged, find: (name: string, index = 0) => root.find(name)[index] };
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
    expect(cuesChanged).toHaveBeenCalledExactlyOnceWith('a');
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

  it.each([0, 120])('settles the rim once after %i ms and leaves the other deck held', (delay) => {
    vi.useFakeTimers();
    try {
      Object.assign(window, { setTimeout, clearTimeout });
      const { engine, view, find } = setup();
      const nudge = vi.spyOn(engine.decks.a, 'nudge');
      const other = vi.spyOn(engine.decks.b, 'scratchEnd');
      const wheel = find('dj-wheel');
      const second = find('dj-wheel', 1);
      second.send('pointerdown', { pointerId: 2 });
      wheel.send('pointerdown', { clientX: 280 });
      wheel.send('pointermove', { clientX: 280, clientY: 170 });
      expect(nudge.mock.calls[0][0]).toBeGreaterThan(0);
      vi.advanceTimersByTime(delay);
      expect(nudge).toHaveBeenCalledTimes(delay ? 2 : 1);
      view.setTrack('a', null);
      expect(nudge).toHaveBeenLastCalledWith(0);
      expect(wheel.pointer).toBeNull();
      wheel.send('pointerup');
      vi.advanceTimersByTime(120);
      expect(nudge).toHaveBeenCalledTimes(2);
      expect(other).not.toHaveBeenCalled();
      second.send('pointerup', { pointerId: 2 });
      expect(other).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores partial settings silently and reports only owner changes, even before an engine report', () => {
    const { engine, view, find, changed } = setup();
    view.applySettings({ decks: { b: { tempoRange: 1 } }, crossfaderCurve: 'sharp', beatFx: 'roll', beatFxBeats: 2, phonesMix: 0.1 });
    view.applySettings({ decks: { b: { quantize: true } }, phonesLevel: 0.8, beatFxDepth: 0.2, colorFx: 'space' });
    expect(changed).not.toHaveBeenCalled();
    engine.update(40);
    expect(engine.decks.b.state).toMatchObject({ tempoRange: 1, quantize: true });
    expect(engine.mixer).toMatchObject({ curve: 'sharp', colorFx: 'space', beatFx: 'roll', beats: 2, depth: 0.2, mix: 0.1, levelPhones: 0.8 });
    expect(find('Beat effect').selectedIndex).toBe(6);
    expect(find('Headphones level').getAttribute('aria-valuenow')).toBe('0.80');
    const snapshot = view.settings();
    snapshot.decks.b.tempoRange = 0.06;
    expect(view.settings().decks.b.tempoRange).toBe(1);
    vi.spyOn(engine.decks.a, 'setKeyLock').mockImplementation(() => {});
    find('Lock the key when changing tempo').send('click');
    expect(view.settings().decks.a.keyLock).toBe(true);
    find('Switch the crossfader curve between smooth and sharp').send('click');
    find('Double the effect length').send('click');
    find('Headphones level').send('keydown', { key: 'ArrowUp' });
    find('dj-fx-on').send('click');
    expect(view.settings()).toMatchObject({ crossfaderCurve: 'smooth', beatFxBeats: 4 });
    expect(view.settings().phonesLevel).toBeCloseTo(0.825);
    expect(changed).toHaveBeenCalledTimes(4);
  });
});
