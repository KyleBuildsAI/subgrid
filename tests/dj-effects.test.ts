import { describe, expect, it, vi } from 'vitest';
import { BeatEffects, beatSeconds } from '../src/dj/beat-fx';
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
  disconnect() { this.routes.length = 0; }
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
    beat.setType('echo');
    beat.setTarget('b');
    beat.setBpm('a', 120);
    beat.setBpm('b', 150);
    beat.setBeats(0.75);
    beat.setDepth(0.65);
    beat.setOn(true);
    const delay = delays[1];
    expect(delay.delayTime.value).toBeCloseTo(0.3);
    const input = beat.input.b as unknown as Node;
    const echoSend = input.routes.find(node => node.routes.includes(delay))!;
    const echoWet = delay.routes.find(node => node.routes.includes(beat.output.b as unknown as Node))!;
    expect(echoSend.gain.value).toBe(1);
    expect(echoWet.gain.value).toBe(0.65);
    beat.setBpm('b', 90);
    expect(delay.delayTime.value).toBeCloseTo(0.5);
    beat.setOn(false);
    expect(echoSend.gain.value).toBe(0);
    expect(echoWet.gain.value).toBe(0.65);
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
