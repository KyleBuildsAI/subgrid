import { describe, expect, it, vi } from 'vitest';
import { BeatEffects, beatSeconds, rollBeats } from '../src/dj/beat-fx';
import { ColorEffects, colorMix, filterSettings, ramp } from '../src/dj/color-fx';
import { COLOR_FX, FX_BEATS } from '../src/dj/dj-types';
import { Crush, Roll } from '../src/dj/fx-worklet';

describe('colour controls', () => {
  it('leaves only the direct signal in the middle, including the noise source', () => {
    for (const type of COLOR_FX) {
      expect(colorMix(type, 0)).toEqual({ dry: 1, wet: 0 });
      for (const side of [-1, 1]) {
        expect(colorMix(type, side).wet).toBeGreaterThan(0);
        expect(colorMix(type, side * 0.00001).wet).toBeLessThan(0.001);
      }
    }
  });

  it('closes the filter and increases resonance away from centre on both sides', () => {
    expect(filterSettings(-1).type).toBe('lowpass');
    expect(filterSettings(1).type).toBe('highpass');
    expect(filterSettings(-1).frequency).toBeLessThan(filterSettings(-0.5).frequency);
    expect(filterSettings(1).frequency).toBeGreaterThan(filterSettings(0.5).frequency);
    for (const side of [-1, 1]) {
      expect(filterSettings(side).resonance).toBeGreaterThan(filterSettings(side * 0.5).resonance);
    }
  });

  it('holds both channels for the same number of samples and quantizes their amplitudes', () => {
    const crush = new Crush();
    const left = Float32Array.from({ length: 257 }, (_, index) => index / 257);
    const right = left.map(value => -value);
    const out = [new Float32Array(left.length), new Float32Array(left.length)];
    crush.setAmount(1);
    crush.process([left, right], out);
    expect(new Set(out[0]).size).toBeLessThan(32);
    expect(new Set(out[0]).size).toBeGreaterThan(2);
    expect(out[0][0]).toBe(out[0][1]);
    for (let i = 0; i < left.length; i++) {
      expect(out[0][i] + out[1][i]).toBe(0);
      expect(out[0][i] * 32).toBe(Math.round(out[0][i] * 32));
    }
  });
});

describe('beat effects', () => {
  it('follows the beat fraction, down to an eighth, with a usable tempo off-grid', () => {
    for (const beats of FX_BEATS) expect(beatSeconds(150, beats)).toBeCloseTo(0.4 * beats);
    expect(beatSeconds(null, 1)).toBe(0.5);
  });

  it('maps five equal turns and finishes the current piece before shortening it', () => {
    expect([0, 0.01, 0.2, 0.21, 0.4, 0.5, 0.8, 1].map(rollBeats)).toEqual([0, 1, 1, 0.5, 0.5, 0.25, 0.125, 0.0625]);
    const roll = new Roll(1000);
    const history = Float32Array.from({ length: 200 }, (_, index) => index);
    roll.process([history], [new Float32Array(200), new Float32Array(200)]);
    roll.setPeriod(0.1);
    roll.process([], [new Float32Array(30), new Float32Array(30)]);
    roll.setPeriod(0.05);
    const result = new Float32Array(170);
    roll.process([], [result, result.slice()]);
    expect(result[20]).toBe(150);
    expect(result[70]).toBe(150);
    expect(result.slice(70, 120)).toEqual(result.slice(120));
  });

  it('freezes the stereo audio from before ON, even across a buffer wrap, then takes fresh audio', () => {
    const roll = new Roll(1000);
    const left = Float32Array.from({ length: 20123 }, (_, index) => index);
    const right = left.map(value => -value);
    roll.process([left, right], [new Float32Array(left.length), new Float32Array(left.length)]);
    const out = [new Float32Array(300), new Float32Array(300)];
    roll.setPeriod(beatSeconds(150, 1 / 4));
    roll.process([], out);
    expect(out[0][20]).toBe(left.length - 100 + 20);
    expect(out[1][20]).toBe(-out[0][20]);
    expect(out[0].slice(0, 100)).toEqual(out[0].slice(200, 300));
    expect(Math.abs(out[0][99] - out[0][100])).toBeLessThan(2);
    roll.setPeriod(0);
    roll.process([new Float32Array(300).fill(3)], out);
    roll.setPeriod(0.1);
    roll.process([], out);
    expect(out[0][30]).toBe(3);
    expect(out[1][30]).toBe(3);
  });

  it('passes the first sound and captures it when ROLL was enabled on a silent deck', () => {
    const roll = new Roll(1000);
    const out = [new Float32Array(100), new Float32Array(100)];
    roll.process([], out);
    roll.setPeriod(0.1);
    roll.process([], out);
    const source = Float32Array.from({ length: 100 }, (_, i) => i % 10 / 10);
    roll.process([source], out);
    expect(out[0]).toEqual(source);
    out[0].fill(0);
    roll.process([], out);
    expect(out[0].slice(4, 94)).toEqual(source.slice(4, 94));
    expect(out[1]).toEqual(out[0]);
  });

  it('releasing a waiting roll does not latch the first future hit', () => {
    const roll = new Roll(1000);
    const out = [new Float32Array(100), new Float32Array(100)];
    roll.setPeriod(0.05);
    roll.setPeriod(0);
    roll.process([new Float32Array(100).fill(0.1)], out);
    expect(out[0].every(x => x === 0)).toBe(true);
  });

  it('keeps hearing live audio under a long roll for a quick retrigger', () => {
    const roll = new Roll(1000);
    const out = [new Float32Array(18000), new Float32Array(18000)];
    roll.process([new Float32Array(18000).fill(1)], out);
    roll.setPeriod(0.25);
    roll.process([new Float32Array(18000).fill(2)], out);
    expect(out[0].every(value => value === 1)).toBe(true);
    roll.setPeriod(0);
    roll.process([new Float32Array(10).fill(3)], [new Float32Array(10), new Float32Array(10)]);
    roll.setPeriod(0.25);
    roll.process([], out);
    expect(out[0][0]).toBe(2);
    expect(out[0][240]).toBe(3);
  });
});

// Only the connections and automation endpoints matter here. The browser owns the DSP.
class Param {
  value = 1;
  cancelAndHoldAtTime(_time: number) {}
  setValueAtTime(value: number, _time: number) { this.value = value; }
  linearRampToValueAtTime(value: number) { this.value = value; }
}

it('anchors a fresh fader move after idle, but keeps the held value when interrupted', () => {
  const gain = new Param();
  const anchor = vi.spyOn(gain, 'setValueAtTime');
  const hold = vi.spyOn(gain, 'cancelAndHoldAtTime');
  const param = gain as unknown as AudioParam;
  ramp(param, 0.5, 1);
  ramp(param, 0, 1.002);
  expect(hold).toHaveBeenCalledWith(1.002);
  expect(anchor).toHaveBeenCalledTimes(1);
  ramp(param, 1, 10);
  expect(anchor).toHaveBeenLastCalledWith(0, 10);
});

class Node {
  gain = new Param();
  frequency = new Param();
  Q = new Param();
  delayTime = new Param();
  routes: Node[] = [];
  port = { postMessage: vi.fn() };
  connect(next: Node) {
    this.routes.push(next);
    return next;
  }
  disconnect(target?: Node) { this.routes = target ? this.routes.filter(route => route !== target) : []; }
}

it('lets colour and beat echo ring out after closing their sends', () => {
  const delays: Node[] = [];
  const context = {
    currentTime: 0,
    createGain: () => new Node(),
    createBiquadFilter: () => new Node(),
    createDelay: () => {
      const delay = new Node();
      delays.push(delay);
      return delay;
    },
  } as unknown as AudioContext;
  vi.stubGlobal('AudioWorkletNode', Node);
  try {
    const color = new ColorEffects(context);
    color.setType('echo');
    color.setValue(-1);
    const [dry, send] = (color.input as unknown as Node).routes;
    const tone = delays[0].routes[0];
    const feedback = tone.routes.find(node => node.routes.includes(delays[0]));
    expect(feedback?.gain.value).toBeLessThan(1);
    const wet = tone.routes.find(node => node.routes.includes(color.output as unknown as Node))!;
    expect(wet.gain.value).toBeGreaterThan(0);
    color.setValue(0);
    expect([dry.gain.value, send.gain.value, wet.gain.value]).toEqual([1, 0, 0.85]);
    color.setType('filter');
    expect(wet.gain.value).toBe(0);
    color.dispose();

    const beat = new BeatEffects(context);
    beat.setBpm(150);
    beat.setBeats(0.75);
    beat.setAmount('echo', 0.65);
    const delay = delays[1];
    expect(delay.delayTime.value).toBeCloseTo(0.3);
    const output = beat.output as unknown as Node;
    const repeats = delay.routes[0];
    const echoWet = repeats.routes.find(node => node.routes.includes(output))!;
    const echoFeedback = repeats.routes.find(node => node.routes.includes(delay))!;
    const processed = (beat.input as unknown as Node).routes[0].routes[0].routes[0].routes[0];
    const echoSend = processed.routes.find(node => node.routes.includes(delay))!;
    const direct = processed.routes.find(node => node.routes.includes(output))!;
    expect(direct.gain.value).toBeCloseTo(0.87);
    expect(echoSend.gain.value).toBe(0.65);
    const feedbackGain = echoFeedback.gain.value;
    beat.setAmount('echo', 1);
    expect(echoFeedback.gain.value).toBeGreaterThan(feedbackGain);
    const returnLevel = echoWet.gain.value;
    expect(returnLevel).toBeGreaterThan(0);
    expect(echoFeedback.gain.value).toBeLessThanOrEqual(0.6);
    expect(direct.gain.value).toBeCloseTo(0.8);
    beat.setBpm(90);
    expect(delay.delayTime.value).toBeCloseTo(0.5);
    beat.setAmount('echo', 0);
    expect(echoSend.gain.value).toBe(0);
    expect(echoWet.gain.value).toBe(returnLevel);
    expect(direct.gain.value).toBe(1);
    beat.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('lets SPACE decay at centre until the effect changes', () => {
  const context = {
    currentTime: 1, sampleRate: 48000,
    createGain: () => new Node(),
    createBiquadFilter: () => new Node(),
    createConvolver: () => new Node(),
    createBuffer: () => ({ getChannelData: () => new Float32Array(32) }),
  } as unknown as AudioContext;
  const color = new ColorEffects(context);
  color.setType('space');
  color.setValue(0.6);
  const [dry, send] = (color.input as unknown as Node).routes;
  const wet = send.routes[0].routes[0].routes[0];
  expect(wet.gain.value).toBeGreaterThan(0);
  color.setValue(0);
  color.setValue(0);
  expect([dry.gain.value, send.gain.value, wet.gain.value]).toEqual([1, 0, 0.51]);
  color.setType('echo');
  expect(wet.gain.value).toBe(0);
  color.dispose();
});

it('runs the four effects together and retires parallel returns only after their tails', () => {
  const delays: Node[] = [];
  const convolver = new Node();
  const context = {
    currentTime: 0, sampleRate: 48000,
    createGain: () => new Node(),
    createBiquadFilter: () => new Node(),
    createDelay() {
      const delay = new Node();
      delays.push(delay);
      return delay;
    },
    createBuffer: () => ({ getChannelData: () => new Float32Array(120000) }),
    createConvolver: () => convolver,
    createOscillator: () => Object.assign(new Node(), { start: vi.fn(), stop: vi.fn() }),
  };
  vi.stubGlobal('AudioWorkletNode', Node);
  try {
    const beat = new BeatEffects(context as unknown as AudioContext);
    expect(delays).toHaveLength(0);
    for (const effect of ['echo', 'reverb', 'flanger', 'roll'] as const) beat.setAmount(effect, 1);
    const [direct, capture] = (beat.input as unknown as Node).routes;
    const [flangeDry, flangeSend] = direct.routes[0].routes;
    const processed = flangeDry.routes[0];
    expect(direct.gain.value).toBe(0);
    expect(capture.routes[0].port.postMessage).toHaveBeenCalledWith(1 / 32);
    expect(capture.routes[0].routes[0].gain.value).toBe(1);
    expect(flangeDry.gain.value).toBe(0.5);
    expect(flangeSend.routes[0]).toBe(delays[1]);
    expect(delays[1].routes[0].gain.value).toBe(0.5);
    expect(delays[1].routes[0].routes[0]).toBe(processed);
    const [dry, echo, room] = processed.routes;
    const output = dry.routes[0];
    expect(dry.gain.value).toBeCloseTo(0.5);
    expect(echo.routes[0]).toBe(delays[0]);
    expect(room.routes[0]).toBe(convolver);
    const roomTone = convolver.routes[0];
    const roomWet = roomTone.routes[0];
    expect(roomWet.routes[0]).toBe(output);
    for (const effect of ['roll', 'flanger', 'echo', 'reverb'] as const) beat.setAmount(effect, 0);
    expect([direct, flangeDry, dry, echo, room].map(path => path.gain.value)).toEqual([1, 1, 1, 0, 0]);
    expect(roomWet.gain.value).toBeGreaterThan(0);
    context.currentTime = 3;
    beat.setBpm(120);
    expect(convolver.routes).toHaveLength(0);
    expect(delays[0].routes.length).toBeGreaterThan(0);
    context.currentTime = 11;
    beat.setBpm(120);
    expect(delays[0].routes).toHaveLength(0);
    expect(processed.routes).toHaveLength(1);
    expect(processed.routes[0]).toBe(dry);
    beat.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});
