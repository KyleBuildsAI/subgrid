import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockCheck, FAR_SECONDS, findClockLead, NEAR_SECONDS, type CheckedEngine, type LiveSnippet } from '../src/audio/clock-check';

const TRACK_RATE = 22050;
const LIVE_RATE = 48000;
const SNIPPET = 32768;

/** Noise bursts with a random spacing and pitch over a bass note, so that every place sounds different. */
function music(seconds: number, rate: number): Float32Array {
  let seed = 7;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * 50 * i) / rate);
  for (let start = 0.05; start < seconds - 0.1; start += 0.08 + 0.12 * random()) {
    const pitch = 300 + 3000 * random();
    const first = Math.round(start * rate);
    for (let i = 0; i < 0.06 * rate; i++) out[first + i] += 0.6 * Math.sin((2 * Math.PI * pitch * i) / rate) * Math.exp(-i / (0.012 * rate));
  }
  return out;
}

const SECONDS = 12;
const track = music(SECONDS, TRACK_RATE);
const live = music(SECONDS, LIVE_RATE);

/** The live samples that end at `heard`, with a media clock that is ahead of them by `lead`. */
function snippetAt(heard: number, lead: number, source = live): LiveSnippet {
  const end = Math.round(heard * LIVE_RATE);
  const samples = new Float32Array(SNIPPET);
  samples.set(source.subarray(Math.max(0, end - SNIPPET), end), Math.max(0, SNIPPET - end));
  return { samples, sampleRate: LIVE_RATE, position: heard + lead };
}

describe('findClockLead', () => {
  it.each([0, 0.026, 0.077, -0.05])('finds a lead of %f s', (lead) => {
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, lead))).toBeCloseTo(lead, 3);
  });

  it('finds a large lead only in the far search', () => {
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, 0.4), NEAR_SECONDS)).toBeNull();
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, 0.4), FAR_SECONDS)).toBeCloseTo(0.4, 3);
  });

  it('works in the first and the last second of the track', () => {
    expect(findClockLead(track, TRACK_RATE, snippetAt(0.75, 0.026))).toBeCloseTo(0.026, 3);
    expect(findClockLead(track, TRACK_RATE, snippetAt(SECONDS - 0.02, 0.026))).toBeCloseTo(0.026, 3);
  });

  it('is not confused by volume', () => {
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, 0.026, live.map((v) => v * 0.05)))).toBeCloseTo(0.026, 3);
  });

  it('gives no answer for silence, a steady tone or another track', () => {
    const tone = (rate: number): Float32Array => Float32Array.from({ length: SECONDS * rate }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / rate));
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, 0, new Float32Array(live.length)))).toBeNull();
    expect(findClockLead(tone(TRACK_RATE), TRACK_RATE, snippetAt(6, 0, tone(LIVE_RATE)))).toBeNull();
    expect(findClockLead(track, TRACK_RATE, snippetAt(6, 0, live.slice().reverse()))).toBeNull();
  });
});

describe('ClockCheck', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const SECOND = 1000;

  function setUp(answers: (number | null)[]) {
    const engine: CheckedEngine & { playing: boolean } = {
      playing: true, clockOffset: 3, clockLead: 0,
      snippet: (clockOffset) => ({ samples: new Float32Array(1), sampleRate: LIVE_RATE, position: clockOffset }),
    };
    const locate = vi.fn((_snippet: LiveSnippet, _searchSeconds: number) => Promise.resolve(answers.shift() ?? null));
    return { engine, locate, check: new ClockCheck(engine, locate) };
  }

  it('corrects the clock once after a jump, then rests', async () => {
    const { engine, locate, check } = setUp([0.026]);
    check.start();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(engine.clockLead).toBe(0.026);
    expect(locate).toHaveBeenCalledTimes(1);
    expect(locate.mock.calls[0][0].position).toBe(3);
  });

  it('leaves the clock alone when the difference is only noise', async () => {
    const { engine, check } = setUp([0.004]);
    check.start();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(engine.clockLead).toBe(0);
  });

  it('searches farther after an unsure answer and gives up in the end', async () => {
    const { engine, locate, check } = setUp([null, 0.4]);
    check.start();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(engine.clockLead).toBe(0.4);
    expect(locate.mock.calls.map((call) => call[1])).toEqual([NEAR_SECONDS, FAR_SECONDS]);
    check.start();
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(locate).toHaveBeenCalledTimes(2 + 12);
    expect(engine.clockLead).toBe(0.4);
  });

  it('waits while the track is paused', async () => {
    const { engine, locate, check } = setUp([0.026]);
    engine.playing = false;
    check.start();
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(locate).not.toHaveBeenCalled();
    engine.playing = true;
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(engine.clockLead).toBe(0.026);
  });

  it('drops an answer that belongs to an earlier jump or track', async () => {
    const { engine, locate, check } = setUp([]);
    let answer: (lead: number) => void = () => undefined;
    locate.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    check.start();
    await vi.advanceTimersByTimeAsync(SECOND);
    check.stop();
    answer(0.026);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(engine.clockLead).toBe(0);
  });
});
