import { describe, expect, it, vi } from 'vitest';
import { DjCore, type Stereo } from '../src/dj/dj-core';
import type { DeckId, DjDeck, DjEngine, DjMixer } from '../src/dj/dj-types';
import { blendAt, canMatch, chooseBars, nextLine, SmartMix } from '../src/dj/smart-mix';

const rate = 8000;
const neutral = { a: [1, 0], b: [1, 0] };

function session(first: number | null = 126, second: number | null = 130, delayed = false) {
  const core = new DjCore(rate);
  core.onError = message => { throw new Error(message); };
  const { a: old, b: incoming } = core.decks;
  let now = 0;
  let cross = -1;
  const blend = structuredClone(neutral);
  const move = vi.fn((value: number) => { cross = value; });
  const commands: (() => void)[] = [];
  function deck(id: DeckId) {
    const player = core.decks[id];
    function send(command: () => void) {
      if (delayed) commands.push(command);
      else command();
    }
    return {
      id, state: player.state,
      setSync: vi.fn((on: boolean, gradual?: boolean) => send(() => player.setSync(on, gradual))),
      setMaster: vi.fn(() => send(() => player.setMaster())),
      setTempo: vi.fn((value: number) => send(() => player.setTempo(value))),
      easeTempo: vi.fn((value: number, seconds: number) => send(() => player.easeTempo(value, seconds))),
      setQuantize: vi.fn((on: boolean) => send(() => player.setQuantize(on))),
      play: vi.fn(() => send(() => player.play())),
      pause: vi.fn(() => send(() => player.pause())),
      seek: vi.fn((seconds: number) => send(() => player.seek(seconds))),
    };
  }
  const decks = { a: deck('a'), b: deck('b') };
  const engine: DjEngine = {
    decks: decks as unknown as Record<DeckId, DjDeck>,
    mixer: { setBlend(id: DeckId, low: number, echo: number) { blend[id] = [low, echo]; } } as DjMixer,
    get leading() {
      if (!old.state.playing) return incoming.state.playing ? 'b' : null;
      return incoming.state.playing && cross > 0 ? 'b' : 'a';
    },
    update() {}, onError: null, onEnded: null,
  };
  const smart = new SmartMix(engine, move, () => now);
  function load(id: DeckId, bpm: number | null, duration = 90) {
    const samples = new Float32Array(duration * rate);
    const grid = bpm ? { bpm, downbeat: id === 'a' ? 1 : 2, offset: id === 'a' ? 0.11 : 0.23 } : null;
    core.decks[id].load(samples, samples, grid, id === 'a' ? 1 : 0);
  }
  load('a', first);
  load('b', second);
  smart.crossfaderMoved(cross);
  const output = (): Stereo => [new Float32Array(rate), new Float32Array(rate)];
  const left = output();
  const right = output();
  function tick(milliseconds = 2) {
    core.render(left, right, milliseconds * rate / 1000);
    now += milliseconds / 1000;
    smart.update();
  }
  function hand(value: number) {
    cross = value;
    smart.crossfaderMoved(value);
    smart.update();
  }
  function flush() {
    for (const command of commands.splice(0)) command();
  }
  /** The audio thread can render between two commands that were given together. */
  function trickle() {
    for (const command of commands.splice(0)) {
      command();
      core.render(left, right, 128);
    }
  }
  return { smart, old, incoming, blend, trickle, move, tick, load, hand, decks, flush, get cross() { return cross; } };
}

describe('Transition choices', () => {
  it('uses the last available whole choice or the remaining fraction', () => {
    expect([40, 31, 15, 7, 3.25].map(rest => chooseBars(32, rest))).toEqual([32, 16, 8, 4, 3.25]);
    expect(chooseBars(4, 100)).toBe(4);
    expect(nextLine(0.7, 120, 0.25)).toBe(8.25);
    expect(nextLine(8.25, 120, 0.25)).toBe(16.25);
  });

  it('matches within 16 percent, also at half or double speed', () => {
    expect(canMatch(100, 116)).toBe(true);
    expect(canMatch(116.1, 100)).toBe(false);
    expect(canMatch(87, 174)).toBe(true);
    expect(canMatch(174, 88)).toBe(true);
    expect(canMatch(126, 174)).toBe(false);
    expect(canMatch(126, null)).toBe(false);
  });

  it('keeps one unit of bass power, with overlap confined to the middle tenth', () => {
    for (let i = 0; i <= 1000; i++) {
      const { lowFrom, lowTo, echo, tempo } = blendAt(i / 1000);
      expect(lowFrom ** 2 + lowTo ** 2).toBeCloseTo(1, 10);
      if (i <= 450) expect(lowTo).toBe(0);
      if (i >= 550) expect(lowFrom).toBe(0);
      if (i <= 830) expect(echo).toBe(0);
      expect(tempo).toBeCloseTo(Math.max(0, i / 500 - 1), 10);
    }
    expect(blendAt(0.5).lowFrom).toBeCloseTo(Math.SQRT1_2);
    expect(blendAt(1).echo).toBe(1);
  });
});

describe('SmartMix with two real platters', () => {
  it('locks a late grid without jumping either live platter', () => {
    const { old, incoming, tick } = session(126, null);
    old.play();
    tick();
    incoming.play();
    tick(200);
    incoming.setGrid({ bpm: 130, offset: 0.23, downbeat: 2 });
    tick();
    expect(incoming.state.synced).toBe(true);
    const before = incoming.state.position;
    for (let i = 1; i <= 40; i++) {
      tick();
      const elapsed = incoming.state.position - before;
      expect(elapsed).toBeGreaterThan(0.0018 * i);
      expect(elapsed).toBeLessThan(0.0022 * i);
    }
    for (let i = 0; i < 3500; i++) tick();
    const beats = (old.state.position - old.state.gridOrigin) * 126 / 60 -
      (incoming.state.position - incoming.state.gridOrigin) * 130 / 60;
    expect(beats).toBeCloseTo(Math.round(beats), 3);
  });

  it('respects manual tempo while waiting for a grid and resets on an equal length replacement', () => {
    const { old, incoming, tick, load } = session(126, null);
    old.play();
    tick();
    incoming.play();
    tick();
    incoming.setTempo(0.03);
    tick();
    incoming.setGrid({ bpm: 130, offset: 0.23, downbeat: 2 });
    tick();
    expect(incoming.state).toMatchObject({ synced: false, tempo: 0.03 });
    load('b', 130);
    tick();
    tick();
    expect(incoming.state.synced).toBe(true);
  });

  it.each([[126, 130], [140, 126], [130, 140]])('lines up bars and glides for four bars at %i into %i', (first, second) => {
    const { smart, old, incoming, tick, blend, move } = session(first, second);
    old.play();
    smart.setBars(4);
    expect(smart.press()).toBeNull();
    expect(smart.status.phase).toBe('waiting');
    const line = old.state.gridOrigin + 16 * 60 / first;
    let worst = 0;
    let start = 0;
    let middle = false;
    for (let i = 0; i < 12000 && smart.status.phase !== 'idle'; i++) {
      tick();
      if (!incoming.state.playing) continue;
      if (!start) start = old.state.position;
      const difference = (old.state.position - old.state.gridOrigin) * first / 60 -
        (incoming.state.position - incoming.state.gridOrigin) * second / 60;
      worst = Math.max(worst, Math.abs(difference - 4 * Math.round(difference / 4)) * 60 / old.state.bpm!);
      if (!middle && smart.status.progress > 0.7) {
        middle = true;
        expect(incoming.state.master && old.state.synced).toBe(true);
        expect(incoming.state.tempo).toBeCloseTo((first / second - 1) * (2 - 2 * smart.status.progress), 5);
      }
    }
    expect(middle).toBe(true);
    expect(Math.abs(start - line)).toBeLessThan(0.005);
    expect(worst).toBeLessThan(0.005);
    expect(Math.abs(old.state.position - line - 16 * 60 / first)).toBeLessThan(0.005);
    expect(move).toHaveBeenLastCalledWith(1);
    expect(smart.status.phase).toBe('idle');
    expect(old.state.playing || old.state.synced).toBe(false);
    expect(incoming.state.tempo).toBe(0);
    expect(blend).toEqual(neutral);
    tick();
    expect(old.state.synced).toBe(false);
  });

  it('gives actionable refusals and cancels the wait before PLAY', () => {
    const { smart, old, incoming, tick, load } = session();
    expect(smart.press()).toBe('Press PLAY on a deck first.');
    incoming.unload();
    old.play();
    expect(smart.press()).toBe('Load a song on deck B first.');
    load('b', 130);
    smart.press();
    smart.press();
    for (let i = 0; i < 10; i++) tick(1000);
    expect(incoming.state.playing).toBe(false);
    incoming.play();
    old.unload();
    expect(smart.press()).toBe('Load a song on deck A first.');
  });

  it.each(['sync', 'tempo'])('respects manual %s until a new load', control => {
    const { old, incoming, tick, load, decks } = session();
    old.play();
    tick();
    expect(incoming.state.synced).toBe(true);
    expect(incoming.state.quantize).toBe(false);
    if (control === 'sync') incoming.setSync(false);
    else incoming.setTempo(0.03);
    tick();
    tick();
    expect(incoming.state.synced).toBe(false);
    expect(decks.b.setSync).toHaveBeenCalledTimes(1);
    load('b', 140);
    tick();
    expect(incoming.state.synced).toBe(true);
  });

  it('keeps direction past the centre, releases the echo and reverses at the end', () => {
    const { old, incoming, tick, smart, hand, blend } = session();
    old.play();
    tick();
    incoming.play();
    hand(-0.3);
    expect(blend.b[0]).toBe(0);
    hand(0.84);
    expect(blend.a[0]).toBe(0);
    expect(blend.a[1]).toBeGreaterThan(0);
    expect(old.state.synced && incoming.state.master).toBe(true);
    hand(1);
    expect(incoming.state.tempo).toBe(0);
    expect(blend.b).toEqual([1, 0]);
    hand(-0.9);
    expect(blend.b[1]).toBeGreaterThan(0);
    smart.release();
    tick();
    expect(blend).toEqual(neutral);
  });

  it.each(['press', 'hand'])('cancels motion by %s and keeps helping', control => {
    const view = session();
    const { old, incoming, tick, smart, hand, blend } = view;
    old.play();
    tick();
    incoming.play();
    hand(-0.7);
    smart.press();
    tick(500);
    expect(view.cross).toBeGreaterThan(-0.7);
    if (control === 'press') smart.press();
    else hand(0.4);
    const stopped = view.cross;
    tick(500);
    expect(view.cross).toBe(stopped);
    expect(smart.status.phase).toBe('idle');
    expect(blend[control === 'press' ? 'b' : 'a'][0]).toBe(0);
    smart.setSmart(false);
    expect(blend).toEqual(neutral);
  });

  it.each([null, 174])('uses a two-bar echo without syncing into %s BPM', second => {
    const view = session(126, second);
    const { smart, old, incoming, tick, blend, decks } = view;
    old.play();
    smart.press();
    for (let i = 0; i < 10 && !incoming.state.playing; i++) tick(1000);
    expect(incoming.state.playing).toBe(true);
    tick(1000);
    expect(view.cross).toBeCloseTo(-0.5);
    expect(blend.a).toEqual([0, 1]);
    expect(blend.b).toEqual([1, 0]);
    expect(decks.b.setSync).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) tick(1000);
    expect(view.cross).toBe(1);
    expect(old.state.playing).toBe(false);
  });

  it.each(['pause a', 'pause b', 'unload a', 'unload b', 'replace a', 'replace b'])('recovers after %s', action => {
    const view = session();
    const { smart, old, incoming, tick, blend, load, hand } = view;
    old.play();
    tick();
    incoming.play();
    hand(-0.5);
    smart.setBars(4);
    smart.press();
    for (let i = 0; i < 7; i++) tick(1000);
    expect(blend.a[1]).toBeGreaterThan(0);
    const id = action.endsWith('a') ? 'a' : 'b';
    const stopped = id === 'a' ? old : incoming;
    if (action.startsWith('pause')) stopped.pause();
    else if (action.startsWith('unload')) stopped.unload();
    else load(id, 140);
    tick();
    expect(smart.status.phase).toBe('idle');
    expect(blend).toEqual(neutral);
    expect(view.cross).toBe(id === 'a' ? 1 : -1);
  });

  it('brings the new song in from silence although the crossfader stood in the middle', () => {
    const view = session();
    const { smart, old, incoming, tick } = view;
    old.play();
    tick();
    view.hand(0);
    smart.press();
    tick(300);
    expect(view.cross).toBeGreaterThan(-1);
    expect(view.cross).toBeLessThan(0);
    for (let i = 0; i < 12000 && !incoming.state.playing; i++) tick();
    expect(smart.status.phase).toBe('mixing');
    expect(view.cross).toBeLessThan(-0.99);
  });

  it('uses the remaining fraction and gets a finished record off the end', () => {
    const { smart, old, incoming, tick, decks, blend } = session();
    old.seek(old.state.duration - 0.5);
    incoming.seek(incoming.state.duration);
    old.play();
    smart.press();
    tick();
    expect(decks.b.seek).toHaveBeenCalledWith(incoming.state.cue);
    expect(incoming.state.playing).toBe(true);
    tick(500);
    expect(smart.status.phase).toBe('idle');
    expect(incoming.state.tempo).toBe(0);
    expect(blend).toEqual(neutral);
  });

  it('accepts delayed reports without repeated commands or false pauses', () => {
    const { smart, old, incoming, tick, decks, flush } = session(126, 130, true);
    old.play();
    smart.setBars(4);
    smart.press();
    for (let i = 0; i < 500; i++) {
      for (let frame = 0; frame < 4; frame++) tick(10);
      flush();
    }
    expect(decks.b.play).toHaveBeenCalledTimes(1);
    expect(decks.b.setSync).toHaveBeenCalledTimes(1);
    expect(decks.b.setMaster).toHaveBeenCalledTimes(1);
    expect(decks.a.pause).toHaveBeenCalledTimes(1);
    expect(old.state.playing || old.state.synced).toBe(false);
    expect(incoming.state.playing).toBe(true);
    expect(incoming.state.tempo).toBe(0);
  });

  it('continues a mix on a loop, measured on the old platter even when its tempo changes', () => {
    const { old, incoming, tick, smart } = session();
    old.play();
    tick();
    incoming.play();
    old.loopBeats(2);
    smart.setBars(4);
    smart.press();
    old.setTempo(0.05);
    tick(1000);
    expect(smart.status.progress).toBeCloseTo((1.05 - 0.05 * 0.005) * 126 / 60 / 16, 4);
    for (let i = 0; i < 900 && smart.status.phase !== 'idle'; i++) tick(10);
    expect(smart.status.phase).toBe('idle');
    expect(old.state.loopTurns).toBe(8);
    expect(incoming.state.tempo).toBe(0);
  });

  it('cancels a wait on replacement or hand movement and never starts the wrong song', () => {
    const { old, incoming, load, hand, smart, tick } = session();
    old.play();
    smart.press();
    load('b', 140);
    tick();
    expect(smart.status.phase).toBe('idle');
    smart.press();
    hand(-0.7);
    expect(smart.status.phase).toBe('idle');
    for (let i = 0; i < 10; i++) tick(1000);
    expect(incoming.state.playing).toBe(false);
  });

  it('can mix from B without SMART and restores quantize after the start', () => {
    const view = session();
    const { old, incoming, hand, smart, tick } = view;
    smart.setSmart(false);
    incoming.play();
    hand(1);
    expect(old.state.synced).toBe(false);
    smart.setBars(4);
    smart.press();
    expect(smart.status.from).toBe('b');
    for (let i = 0; i < 1700 && smart.status.phase !== 'idle'; i++) tick(10);
    expect(old.state.master && old.state.playing).toBe(true);
    expect(old.state.quantize).toBe(false);
    expect(old.state.tempo).toBe(0);
    expect(view.cross).toBe(-1);
  });

  it('leaves the crossfader alone when the owner pauses the audible one of two songs', () => {
    const view = session();
    const { old, incoming, tick, hand, move } = view;
    old.play();
    tick();
    incoming.play();
    hand(1);
    move.mockClear();
    incoming.pause();
    for (let i = 0; i < 100; i++) tick(10);
    expect(old.state.playing).toBe(true);
    expect(move).not.toHaveBeenCalled();
    expect(view.cross).toBe(1);
  });

  it.each(['old', 'new'])('brings the %s song back to its own tempo when the other one stops half way', survivor => {
    const { old, incoming, tick, hand } = session(120, 125);
    old.setTempo(0.01);
    old.play();
    tick();
    incoming.play();
    hand(0.5);
    tick(100);
    const [left, stopped, own] = survivor === 'old' ? [old, incoming, 0.01] : [incoming, old, 0];
    const borrowed = left.state.tempo;
    expect(Math.abs(borrowed - own)).toBeGreaterThan(0.005);
    stopped.pause();
    for (let i = 0; i < 100; i++) tick(10);
    // Little by little: nobody should hear a step.
    expect(Math.abs(left.state.tempo - borrowed)).toBeLessThan(0.005);
    for (let i = 0; i < 900; i++) tick(10);
    expect(left.state.tempo).toBeCloseTo(own, 8);
  });

  it('goes on from the crossfader when the owner starts the new song during the wait', () => {
    const view = session();
    const { smart, old, incoming, tick, hand } = view;
    old.play();
    tick();
    hand(0);
    smart.press();
    tick(700);
    expect(view.cross).toBe(-1);
    incoming.play();
    tick(10);
    tick(10);
    expect(smart.status.phase).toBe('mixing');
    expect(view.cross).toBeLessThan(-0.98);
  });

  it('stops for a song that runs backwards and does not start with one', () => {
    const { smart, old, tick } = session();
    old.play();
    smart.press();
    old.setReverse(true);
    tick();
    expect(smart.status.phase).toBe('idle');
    expect(smart.press()).toBe('Switch REV off on deck A first.');
  });

  it('syncs again after its own cleanup, even when the reports lag behind', () => {
    const { smart, old, incoming, tick, hand, flush } = session(126, 130, true);
    const frames = (count: number) => {
      for (let i = 0; i < count; i++) {
        for (let frame = 0; frame < 4; frame++) tick(10);
        flush();
      }
    };
    old.play();
    frames(5);
    incoming.play();
    frames(5);
    hand(-0.2);
    incoming.pause();
    frames(40);
    expect(incoming.state.synced).toBe(true);
    smart.setBars(4);
    smart.press();
    expect(smart.status.beats).toBeGreaterThan(0);
    frames(500);
    expect(smart.status.phase).toBe('idle');
    expect(old.state.playing).toBe(false);
    expect(incoming.state.tempo).toBe(0);
    // Back to the first song without loading it again.
    frames(40);
    expect(old.state.synced).toBe(false);
    smart.press();
    expect(old.state.synced || smart.status.beats! > 0).toBe(true);
    frames(500);
    expect(old.state.playing && !incoming.state.playing).toBe(true);
    expect(old.state.tempo).toBe(0);
  });

  it('syncs the deck of the old song when the owner starts it again after a mix', () => {
    const { smart, old, incoming, tick, hand, trickle, decks } = session(126, 130, true);
    const frames = (count: number) => {
      for (let i = 0; i < count; i++) {
        tick(10);
        trickle();
      }
    };
    old.play();
    smart.setBars(4);
    smart.press();
    frames(2000);
    expect(smart.status.phase).toBe('idle');
    expect(old.state.playing).toBe(false);
    decks.a.play();
    frames(5);
    expect(old.state.synced).toBe(true);
    expect(old.state.bpm).toBeCloseTo(130, 8);
    hand(-1);
    frames(5);
    expect(old.state.master && incoming.state.synced).toBe(true);
    expect(old.state.tempo).toBe(0);
    hand(1);
    frames(5);
    expect(incoming.state.master && old.state.synced).toBe(true);
    expect(incoming.state.tempo).toBe(0);
  });

  it('leaves a tempo fader alone if the owner moves it during the glide', () => {
    const { old, incoming, tick, smart } = session();
    old.play();
    tick();
    incoming.play();
    smart.setBars(4);
    smart.press();
    for (let i = 0; i < 500; i++) tick(10);
    incoming.setTempo(0.02);
    tick(10);
    expect(incoming.state.tempo).toBe(0.02);
  });

  it('falls back immediately without a grid on the leading song', () => {
    const { old, incoming, tick, smart } = session(null, 174);
    old.play();
    smart.press();
    expect(incoming.state.playing).toBe(true);
    expect(smart.status.beats).toBeNull();
    tick(1000);
    expect(smart.status.progress).toBeCloseTo(0.25);
    smart.release();
    tick(1000);
    expect(smart.status.phase).toBe('idle');
  });

  it('holds the hand position if PLAY is still in flight when MIX is interrupted', () => {
    const view = session(126, 130, true);
    const { smart, old, tick, hand, flush, incoming } = view;
    old.seek(old.state.duration - 0.5);
    old.play();
    smart.press();
    hand(-0.2);
    tick(10);
    flush();
    tick(10);
    expect(incoming.state.playing).toBe(true);
    expect(view.cross).toBe(-0.2);
    expect(smart.status.phase).toBe('idle');
  });
});
