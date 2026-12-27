import { afterEach, describe, expect, it, vi } from 'vitest';
import { DjMode, type DjHost } from '../src/app/dj-mode';
import { sanitizeState } from '../src/app/state';
import { emptyDeck } from '../src/dj/dj-core';
import type { DeckId } from '../src/dj/dj-types';
import type { DjConsoleHandlers } from '../src/dj/ui/dj-console';
import { DEFAULT_DJ_SETTINGS, type DjSettings } from '../src/dj/ui/dj-settings';
import { beatErrorMs } from '../src/app/smoke';

let handlers: DjConsoleHandlers;
const createEngine = vi.hoisted(() => vi.fn());
vi.mock('../src/dj/dj-engine', () => ({ createDjEngine: createEngine }));
vi.mock('../src/audio/analyze-track', () => ({
  decodeToMono: async () => new Float32Array(1),
  analyseInWorker: async () => ({ bpm: 140, beatOffset: 0, downbeat: 0 }),
}));

/** What the console was told about loading, newest last. */
const setLoading = vi.fn();

function buffer(duration = 100) {
  return { duration, numberOfChannels: 1, sampleRate: 48000, getChannelData: () => new Float32Array(1) };
}

function part() {
  return { classList: { toggle: vi.fn(), add: vi.fn() }, setAttribute: vi.fn(), remove: vi.fn(), append: vi.fn(), after: vi.fn(), addEventListener: vi.fn() };
}

vi.mock('../src/ui/knob', () => ({ Knob: class { el = part(); } }));
vi.mock('../src/dj/ui/dj-console', () => ({ DjConsole: class {
  el = part();
  setTrack = vi.fn();
  setPhones = vi.fn();
  setLoading = setLoading;
  settingsPanel = {};
  private current: DjSettings | null = null;
  applySettings(settings: DjSettings) { this.current = settings; }
  settings() { return this.current; }
  constructor(_engine: unknown, callbacks: DjConsoleHandlers) { handlers = callbacks; }
} }));
vi.mock('../src/dj/ui/dj-waves', () => ({ DjWaves: class { el = part(); setTrack = vi.fn(); } }));

function setup(current = false, playing = false) {
  const tracks = [1, 2, 3].map((id) => ({
    id, name: 'song' + id, source: { kind: 'path', path: 'file' + id }, duration: 100, meta: null, error: null, bpm: null,
  }));
  const state = sanitizeState({ grids: { file1: { bpm: 172, offset: 0.2, downbeat: 1 } }, hotCues: { file1: [1, null, 2] } });
  const makeDeck = (id: DeckId) => {
    const state = emptyDeck();
    return {
      id, state, load: vi.fn((audio, grid, start = 0) => {
        Object.assign(state, { loaded: true, playing: false, duration: audio.duration, position: start, bpm: grid?.bpm });
      }),
      setHotCues: vi.fn(), play: vi.fn(() => { state.playing = true; }), pause: vi.fn(() => { state.playing = false; }),
      unload: vi.fn(), seek: vi.fn(),
    };
  };
  const decks = { a: makeDeck('a'), b: makeDeck('b') };
  const weights = { a: 1, b: 1 };
  const mixer = { weight: (id: DeckId) => weights[id], setPhonesDevice: vi.fn(), setAutoGain: vi.fn() };
  const engine = { decks, mixer, dispose: vi.fn(), update: vi.fn(), leading: null as DeckId | null, snapshot: async () => ({ a: decks.a.state, b: decks.b.state }) };
  createEngine.mockResolvedValue(engine);
  const readBytes = vi.fn(async () => new ArrayBuffer(4));
  const decode = vi.fn(async () => buffer());
  const element = { volume: 1, currentTime: 0, paused: !playing };
  const audio = {
    ctx: { decodeAudioData: decode, state: 'running', currentTime: 1, resume: vi.fn() },
    djInput: { gain: { value: 1 } }, element, playing, position: 4, clockLead: 0, hasTrack: current,
    pause: vi.fn(), play: vi.fn(), load: vi.fn(), unload: vi.fn(), setStandIn: vi.fn(), seek: vi.fn(),
  };
  const notify = vi.fn();
  const follow = vi.fn();
  const host = {
    state, audio, notify, follow, refresh: vi.fn(), sendTrack: vi.fn(), save: vi.fn(), begin: vi.fn(), restore: vi.fn(), volume: vi.fn(),
    current: () => current ? tracks[0] : undefined, analysis: () => null, selected: () => tracks[1],
    find: (id: number) => tracks.find((item) => item.id === id),
    platform: { readBytes }, refs: { djButton: part(), deck: part(), wave: part(), app: part(), settings: { setExtra: vi.fn() } },
  };
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [] } });
  return { host, mode: new DjMode(host as unknown as DjHost), decks, engine, state, audio, notify, follow, weights, tracks, readBytes, decode };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('DJ mode', () => {
  it('creates the engine on demand and hands off the position sampled after decoding', async () => {
    const { mode, audio, decks, decode, state } = setup(true);
    decode.mockImplementationOnce(async () => { audio.position = 9.8; return buffer(); });
    expect(mode.active).toBe(false);
    await mode.toggle();
    expect(mode.active).toBe(true);
    expect(decks.a.load).toHaveBeenCalledWith(expect.objectContaining({ duration: 100 }), state.grids.file1, 9.8);
    expect(decks.a.setHotCues).toHaveBeenCalledWith(state.hotCues.file1);
    expect(decks.a.play).not.toHaveBeenCalled();
    await mode.toggle();
    expect(audio.element.currentTime).toBe(9.8);
    expect(audio.play).not.toHaveBeenCalled();
    expect(decks.a.unload).toHaveBeenCalledOnce();
    expect(decks.b.unload).toHaveBeenCalledOnce();
    expect(audio.setStandIn).toHaveBeenLastCalledWith(null);
  });

  it('keeps the old player running until deck A plays, then returns the leader to the player', async () => {
    const { mode, audio, decks, engine, follow } = setup(true, true);
    await mode.toggle();
    expect(decks.a.play.mock.invocationCallOrder[0]).toBeLessThan(audio.pause.mock.invocationCallOrder[0]);
    expect(audio.element.volume).toBe(1);
    await mode.load('b', 2);
    engine.leading = 'b';
    Object.assign(decks.b.state, { playing: true, position: 13, bpm: 152 });
    mode.update();
    expect(mode.bpm).toBe(152);
    expect(follow.mock.calls.at(-1)?.[0]?.track.id).toBe(2);
    mode.seek(5);
    expect(decks.b.seek).toHaveBeenCalledWith(18);
    await mode.toggle();
    expect(audio.element.currentTime).toBe(13);
    expect(audio.play).toHaveBeenCalledOnce();
    expect(engine.dispose).toHaveBeenCalledOnce();
  });

  it('puts the saved console settings back and saves what the owner changes', async () => {
    const { mode, host, state } = setup();
    state.dj = { ...DEFAULT_DJ_SETTINGS, phonesMix: 0.25, colorFx: 'not an effect' };
    await mode.toggle();
    host.save.mockClear();
    handlers.onSettingsChanged!();
    expect(state.dj).toEqual({ ...DEFAULT_DJ_SETTINGS, phonesMix: 0.25 });
    expect(host.save).toHaveBeenCalledOnce();
  });

  it('keeps independent load order and cancels an outstanding read on removal', async () => {
    const { mode, decks, readBytes } = setup();
    await mode.toggle();
    let finish!: (buffer: ArrayBuffer) => void;
    readBytes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = mode.load('a', 1);
    await mode.load('b', 2);
    await mode.load('a', 3);
    finish(new ArrayBuffer(4));
    await first;
    expect(mode.loaded).toEqual({ a: 3, b: 2 });
    expect(decks.a.load).toHaveBeenCalledOnce();
    const removing = mode.load('b', 1);
    mode.remove(1);
    await removing;
    expect(mode.loaded.b).toBe(2);
  });

  it('requires a repeat of the same load action within three seconds, even on the quieter live channel', async () => {
    const { mode, decks, engine, notify, weights } = setup();
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    await mode.toggle();
    await mode.load('a', 1);
    decks.a.play();
    engine.leading = 'b';
    await mode.load('a', 2);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('3 seconds'));
    now.mockReturnValue(3001);
    await mode.load('a', 2);
    await mode.load('a', 3);
    expect(mode.loaded.a).toBe(1);
    await mode.load('a', 3);
    expect(mode.loaded.a).toBe(3);
    decks.a.play();
    weights.a = 0;
    await mode.load('a', 2);
    expect(mode.loaded.a).toBe(2);
  });

  it('checks audibility again before replacing the deck and rejects long songs before and after decode', async () => {
    const { mode, decks, tracks, readBytes, decode, notify } = setup();
    await mode.toggle();
    await mode.load('a', 1);
    decode.mockImplementationOnce(async () => { decks.a.play(); return buffer(50); });
    await mode.load('a', 2);
    expect(mode.loaded.a).toBe(1);
    tracks[2].duration = 1200.01;
    await mode.load('b', 3);
    expect(readBytes).toHaveBeenCalledTimes(2);
    decode.mockResolvedValueOnce(buffer(1201));
    await mode.load('b', 2);
    expect(decks.b.load).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('20 minutes'), true);
  });

  it('keeps the normal transport running when entry fails and leaves the DJ playing when the reverse read fails', async () => {
    const { mode, audio, decks, decode, readBytes, notify } = setup(true, true);
    decode.mockRejectedValueOnce(new Error('Invalid audio'));
    await mode.toggle();
    expect(mode.active).toBe(false);
    expect(audio.pause).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Invalid audio'), true);
    await mode.toggle();
    readBytes.mockRejectedValueOnce(new Error('Removed drive'));
    await mode.toggle();
    expect(mode.active).toBe(true);
    expect(decks.a.state.playing).toBe(true);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Removed drive'), true);
  });

  it('corrects a late audio-thread start while the normal song is still playing', async () => {
    const { mode, audio, decks } = setup(true, true);
    decks.a.play.mockImplementationOnce(() => {
      decks.a.state.playing = true;
      audio.position += 0.08;
    });
    await mode.toggle();
    expect(decks.a.seek).toHaveBeenCalledWith(4.08);
    expect(decks.a.seek.mock.invocationCallOrder[0]).toBeLessThan(audio.pause.mock.invocationCallOrder[0]);
  });

  it('loads the non-leading channel, keeps the base grid and sends tempo changes without changing tracks', async () => {
    const { mode, host, decks, engine } = setup(true);
    await mode.toggle();
    engine.leading = 'a';
    await mode.loadOther(2);
    expect(mode.loaded).toEqual({ a: 1, b: 2 });
    expect(mode.grid('b')).toEqual({ bpm: 140, offset: 0, downbeat: 0 });
    engine.leading = 'b';
    decks.b.state.bpm = 158;
    mode.update();
    expect(host.audio.setStandIn).toHaveBeenLastCalledWith(decks.b.state);
    expect(mode.bpm).toBe(158);
    decks.b.state.bpm = 161;
    mode.update();
    mode.update();
    expect(host.follow).toHaveBeenCalledTimes(2);
    expect(host.sendTrack).toHaveBeenCalledOnce();
    expect(mode.grid('b')?.bpm).toBe(140);
    await mode.loadOther(3);
    expect(mode.loaded).toEqual({ a: 3, b: 2 });
  });

  it('only persists the most recent confirmed headphone device', async () => {
    const { mode, state, engine } = setup();
    await mode.toggle();
    let finish!: () => void;
    engine.mixer.setPhonesDevice.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    handlers.onPhonesDevice('old');
    handlers.onPhonesDevice('current');
    await Promise.resolve();
    finish();
    await Promise.resolve();
    expect(state.phonesDevice).toBe('current');
    handlers.onPhonesDevice(null);
    await Promise.resolve();
    expect(state.phonesDevice).toBeNull();
  });

  it('leaves the playing channel alone when a different control asks for the same load', async () => {
    const { mode, decks } = setup(true);
    decks.a.state.playing = true;
    await mode.toggle();
    decks.a.play();
    await mode.load('a', 2);
    await mode.load('a', 2, 'title');
    expect(mode.loaded.a).toBe(1);
    await mode.load('a', 2, 'title');
    expect(mode.loaded.a).toBe(2);
  });

  it('names the song on its deck while it is being read, and takes the sign away after success, failure and removal', async () => {
    const { mode, decode, engine } = setup();
    await mode.toggle();
    setLoading.mockClear();
    await mode.load('b', 2);
    expect(setLoading.mock.calls.map(([id, title]) => [id, title])).toEqual([['b', null], ['b', 'song2'], ['b', null]]);
    expect(engine.mixer.setAutoGain).toHaveBeenLastCalledWith('b', 1);
    decode.mockRejectedValueOnce(new Error('Invalid audio'));
    await mode.load('a', 1);
    expect(setLoading).toHaveBeenLastCalledWith('a', null);
    const loading = mode.load('a', 3);
    expect(setLoading).toHaveBeenLastCalledWith('a', 'song3');
    mode.remove(3);
    expect(setLoading).toHaveBeenLastCalledWith('a', null);
    await loading;
    expect(mode.loaded.a).toBeNull();
  });

  it('takes the loading sign away when leaving is refused', async () => {
    const { mode, readBytes } = setup(true);
    await mode.toggle();
    readBytes.mockImplementationOnce(() => new Promise(() => {}));
    void mode.load('b', 2);
    expect(setLoading).toHaveBeenLastCalledWith('b', 'song2');
    readBytes.mockRejectedValueOnce(new Error('File not found'));
    await mode.toggle();
    expect(mode.active).toBe(true);
    expect(setLoading).toHaveBeenLastCalledWith('b', null);
  });

  it('loads A first when there is no leader or current song', async () => {
    const { mode } = setup();
    await mode.toggle();
    await mode.loadOther(1);
    expect(mode.loaded).toEqual({ a: 1, b: null });
    await mode.loadOther(2);
    expect(mode.loaded).toEqual({ a: 1, b: 2 });
  });

  it('waits for a pending play command before replacing a channel', async () => {
    const { mode, decks, engine } = setup(true);
    await mode.toggle();
    engine.snapshot = async () => {
      decks.a.play();
      return { a: decks.a.state, b: decks.b.state };
    };
    await mode.load('a', 2);
    expect(mode.loaded.a).toBe(1);
  });

  it('keeps in-flight deck reads from completing after the mode is closed', async () => {
    const { mode, decks, readBytes } = setup();
    await mode.toggle();
    let finish!: (buffer: ArrayBuffer) => void;
    readBytes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = mode.load('a', 2);
    await mode.toggle();
    finish(new ArrayBuffer(4));
    await pending;
    expect(mode.active).toBe(false);
    expect(decks.a.load).not.toHaveBeenCalled();
  });

  it('uses A while silent and reads changed hot cues back from the audio thread', async () => {
    const { mode, decks, state } = setup(true);
    await mode.toggle();
    mode.togglePlay();
    expect(decks.a.play).toHaveBeenCalledOnce();
    decks.a.state.hotCues = [3, null, 9];
    handlers.onHotCuesChanged('a', [0, 1, 2]);
    await Promise.resolve();
    expect(state.hotCues.file1.slice(0, 3)).toEqual([3, null, 9]);
  });
});

it('wraps phase across the beat boundary in heard milliseconds, allowing for different source tempos', () => {
  const first = { bpm: 120, offset: 0.2, downbeat: 1 };
  const other = { bpm: 150, offset: 0.1, downbeat: 0 };
  expect(beatErrorMs(1.199, first, 0.501, other, 120)).toBeCloseTo(2.25);
  expect(beatErrorMs(1.2, first, 0.51, other, 120)).toBeGreaterThan(5);
});
