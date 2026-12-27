import { describe, expect, it, vi } from 'vitest';
import { LOOP_BEATS } from '../src/dj/dj-types';
import { LabAssistant, LabEngine, labTrack } from '../src/dj/ui/lab-engine';

const grid = { bpm: 120, offset: 0.25, downbeat: 0 };

describe('silent DJ lab', () => {
  it('gives each deck repeatable, bounded peaks and a different grid', () => {
    const first = labTrack('a');
    const second = labTrack('b');
    expect(first.grid.bpm).not.toBe(second.grid.bpm);
    expect(first.analysis.wavePeak).toEqual(labTrack('a').analysis.wavePeak);
    for (const { analysis } of [first, second]) {
      expect(analysis.wavePeak.length).toBe(Math.ceil(analysis.duration * analysis.frameRate));
      expect(analysis.wavePeak.every((peak, index) => peak >= analysis.waveLow[index] && peak <= 1)).toBe(true);
      expect(Math.max(...analysis.wavePeak)).toBeGreaterThan(0.85);
    }
  });

  it('times live commands from input even between frames', () => {
    vi.useFakeTimers();
    try {
      const engine = new LabEngine();
      engine.update();
      vi.advanceTimersByTime(15);
      engine.decks.a.setTempo(0.05);
      vi.advanceTimersByTime(19);
      engine.update();
      expect(engine.decks.a.state.tempo).toBe(0);
      vi.advanceTimersByTime(1);
      engine.update();
      expect(engine.decks.a.state.tempo).toBe(0.05);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports commands in order after 20 ms, including changes to nested state', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    const report = deck.state;
    engine.update(0);
    deck.load({ duration: 90 }, grid, 1);
    engine.update(19);
    expect(report.loaded).toBe(false);
    engine.update(20);
    expect(report.loaded).toBe(true);
    deck.hotCueDown(0);
    deck.loopBeats(4);
    deck.setTempo(0.01);
    engine.update(30);
    deck.loopScale(2);
    deck.setTempo(0.02);
    engine.update(39);
    expect(report.hotCues[0]).toBeNull();
    expect(report.loop).toBeNull();
    engine.update(40);
    expect(report.hotCues[0]).toBe(1);
    expect(report.loop?.beats).toBe(4);
    expect(report.tempo).toBe(0.01);
    engine.update(50);
    expect(deck.state).toBe(report);
    expect(report.loop?.beats).toBe(8);
    expect(report.tempo).toBe(0.02);
  });

  it('ignores beat commands without a grid but still loops between IN and OUT', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    deck.load({ duration: 90 }, null, 2);
    deck.beatJump(4);
    deck.loopBeats(4);
    engine.update(20);
    expect(deck.state.position).toBe(2);
    expect(deck.state.loop).toBeNull();
    deck.loopIn();
    deck.seek(5);
    deck.loopOut();
    engine.update(40);
    expect(deck.state.loop).toEqual({ start: 2, end: 5, beats: null, active: true });
  });

  it('matches the master beyond the manual range until sync ends', () => {
    const engine = new LabEngine();
    engine.decks.a.load({ duration: 100 }, grid);
    const deck = engine.decks.b;
    deck.load({ duration: 100 }, { ...grid, bpm: 100 });
    deck.setSync(true);
    deck.setTempoRange(0.06);
    engine.update(20);
    expect(deck.state.tempo).toBeCloseTo(0.2);
    deck.setSync(false);
    engine.update(40);
    expect(deck.state.tempo).toBe(0.06);
  });

  it('allows two hands to scratch independently, including while one deck loops', () => {
    const engine = new LabEngine();
    const { a: first, b: second } = engine.decks;
    first.load({ duration: 120 }, grid, 10.25);
    second.load({ duration: 120 }, grid, 2);
    first.loopBeats(4);
    first.play();
    second.play();
    engine.update(0);
    engine.update(2520);
    expect(first.state.position).toBeCloseTo(10.75);
    first.scratchStart();
    second.scratchStart();
    first.scratchBy(0.25);
    second.scratchBy(-1);
    first.scratchEnd();
    engine.update(2770);
    expect(first.state.position).toBeCloseTo(11.25);
    expect(second.state.position).toBeCloseTo(3.52);
    expect(second.state.scratching).toBe(true);
    second.scratchEnd();
    expect(second.state.playing).toBe(true);
  });

  it('keeps a preview separate from normal playback and restores its cue on release', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    deck.load({ duration: 120 }, grid, 10.25);
    deck.hotCueDown(1);
    deck.hotCueUp(1);
    deck.seek(20.25);
    deck.hotCueDown(1);
    engine.update(0);
    engine.update(520);
    expect(deck.state.playing).toBe(true);
    expect(deck.state.previewing).toBe(true);
    expect(deck.state.position).toBeCloseTo(10.75);
    deck.hotCueUp(2);
    engine.update(540);
    expect(deck.state.previewing).toBe(true);
    deck.hotCueUp(1);
    engine.update(560);
    expect(deck.state.position).toBeCloseTo(10.25);
    expect(deck.state.previewing).toBe(false);
    deck.clearHotCue(1);
    engine.update(580);
    expect(deck.state.hotCues[1]).toBeNull();
  });

  it('meters the channel before its fader while the master and leading deck follow the cut', () => {
    const engine = new LabEngine();
    const { mixer } = engine;
    engine.decks.a.load({ duration: 120 }, grid);
    engine.decks.a.play();
    engine.update(20);
    const peak = mixer.level('a');
    expect(peak).toBeGreaterThan(0);
    mixer.setFader('a', 0.25);
    expect(mixer.masterLevel()).toBeCloseTo(peak / 4);
    mixer.setFader('a', 0);
    expect(mixer.level('a')).toBe(peak);
    expect(mixer.masterLevel()).toBe(0);
    expect(engine.leading).toBeNull();
    mixer.setTrim('a', 0);
    expect(mixer.level('a')).toBe(0);
  });

  it('follows tempo and lets a fader cut silence the leading deck', () => {
    const engine = new LabEngine();
    const { a: first, b: second } = engine.decks;
    first.load({ duration: 120 }, grid);
    second.load({ duration: 120 }, { ...grid, bpm: 124 });
    first.setMaster();
    first.setTempo(0.05);
    second.setSync(true);
    first.play();
    second.play();
    engine.update(0);
    engine.update(1000);
    expect(second.state.bpm).toBeCloseTo(126);
    expect(second.state.position / first.state.position).toBeCloseTo(120 / 124);
    engine.mixer.setCrossfader(-1);
    expect(engine.leading).toBe('a');
    engine.mixer.setFader('a', 0);
    expect(engine.leading).toBeNull();
  });

  it('lets a manual tempo reset take over from sync', () => {
    const engine = new LabEngine();
    const { a: first, b: second } = engine.decks;
    first.load({ duration: 120 }, grid);
    second.load({ duration: 120 }, { ...grid, bpm: 124 });
    second.setSync(true);
    engine.update(20);
    expect(second.state.bpm).toBeCloseTo(120);
    second.setTempo(0);
    engine.update(100);
    expect(second.state.bpm).toBeCloseTo(124);
    expect(second.state.synced).toBe(false);
  });

  it('keeps a seek out of a loop, with the loop available for re-entry', () => {
    const engine = new LabEngine();
    const deck = engine.decks.b;
    deck.load({ duration: 120 }, grid, 2);
    deck.loopBeats(4);
    deck.play();
    engine.update(0);
    deck.seek(60);
    engine.update(520);
    expect(deck.state.position).toBeCloseTo(60.5);
    expect(deck.state.loop?.active).toBe(false);
    deck.loopToggle();
    engine.update(540);
    expect(deck.state.position).toBeCloseTo(2);
  });

  it('stops at the loop limits after repeated half and double presses', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    deck.load({ duration: 120 }, grid, 40);
    deck.loopBeats(4);
    for (let index = 0; index < 80; index++) deck.loopScale(0.5);
    engine.update(20);
    expect(deck.state.loop?.beats).toBe(LOOP_BEATS[0]);
    expect(deck.state.loop?.end).toBeGreaterThan(40);
    for (let index = 0; index < 80; index++) deck.loopScale(2);
    engine.update(40);
    expect(deck.state.loop?.beats).toBe(LOOP_BEATS.at(-1));
  });

  it('resumes at the running clock after a slip scratch', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    deck.load({ duration: 120 }, grid, 40);
    deck.play();
    deck.setSlip(true);
    engine.update(0);
    deck.scratchStart();
    deck.scratchBy(-0.36);
    engine.update(1500);
    expect(deck.state.position).toBeCloseTo(39.64);
    deck.scratchEnd();
    engine.update(1520);
    expect(deck.state.scratching).toBe(false);
    expect(deck.state.position).toBeCloseTo(41.5);
  });
});

it('runs the lab transition from the engine clock and hands the fader back', () => {
  const engine = new LabEngine();
  const move = vi.fn();
  const assistant = new LabAssistant(engine, move);
  assistant.setBars(4);
  expect(assistant.press()).toBeTruthy();
  engine.decks.a.load({ duration: 90 }, grid);
  engine.decks.b.load({ duration: 90 }, grid);
  engine.decks.a.play();
  engine.update(20);
  expect(assistant.press()).toBeNull();
  expect(assistant.status.phase).toBe('waiting');
  engine.update(20 + assistant.status.beats! * 500 + 4000);
  assistant.update();
  expect(assistant.status).toMatchObject({ phase: 'mixing', progress: 0.5, beats: 8 });
  expect(move).toHaveBeenLastCalledWith(0);
  assistant.crossfaderMoved(0.25);
  move.mockClear();
  engine.update(engine.timeMs + 10000);
  assistant.update();
  expect(assistant.status.phase).toBe('idle');
  expect(move).not.toHaveBeenCalled();
});

it('stages a half mix on the lab clock and completes the handover', () => {
  const engine = new LabEngine();
  engine.players.a.load({ duration: 90 }, grid);
  engine.players.b.load({ duration: 90 }, grid);
  engine.players.a.play();
  const assistant = new LabAssistant(engine, (value) => engine.mixer.setCrossfader(value));
  expect(assistant.press()).toBeNull();
  assistant.stageMiddle();
  expect(assistant.status).toMatchObject({ phase: 'mixing', progress: 0.5, beats: 32 });
  expect(engine.mixer.cross).toBe(0);
  expect(engine.decks.b.state.playing).toBe(true);
  engine.update(16000);
  assistant.update();
  engine.update(16020);
  expect(engine.mixer.cross).toBe(1);
  expect(engine.decks.a.state.playing).toBe(false);
  expect(engine.leading).toBe('b');
  expect(assistant.status.phase).toBe('idle');
});
