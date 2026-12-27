import { afterEach, describe, expect, it, vi } from 'vitest';
import { DjCore, type Stereo } from '../src/dj/dj-core';
import { amplitude, clicks, dropouts, peak, pitch, slope, spacingError } from '../src/dj/dj-sound-lab';
import { createDjMixer, crossfaderGain, trimGain } from '../src/dj/dj-mixer';

describe('Mixer controls', () => {
  it('runs from silence through unity to +12 dB', () => {
    expect(trimGain(0)).toBe(0);
    expect(trimGain(0.5)).toBe(1);
    expect(20 * Math.log10(trimGain(1))).toBeCloseTo(12);
  });

  it('holds unity to centre, fades by cosine beyond it and leaves sharp at the edges', () => {
    for (let i = -100; i <= 100; i++) {
      const position = i / 100;
      const full = position <= 0 ? 'a' : 'b';
      const fading = position <= 0 ? 'b' : 'a';
      expect(crossfaderGain(full, position, 'smooth')).toBe(1);
      expect(crossfaderGain(fading, position, 'smooth')).toBeCloseTo(Math.cos(position * Math.PI / 2), 10);
      if (position <= 0.9) expect(crossfaderGain('a', position, 'sharp')).toBe(1);
      if (position >= -0.9) expect(crossfaderGain('b', position, 'sharp')).toBe(1);
    }
    for (const curve of ['sharp', 'smooth'] as const) {
      expect(crossfaderGain('b', -1, curve)).toBe(0);
      expect(crossfaderGain('a', 1, curve)).toBe(0);
      expect(crossfaderGain('a', 0.98, curve)).toBeGreaterThan(0);
      expect(crossfaderGain('b', -0.98, curve)).toBeLessThan(1);
    }
  });
});

class Patch {
  connections = new Set<Patch>();
  gain = {
    value: 1,
    cancelAndHoldAtTime() {},
    setValueAtTime: (level: number) => { this.gain.value = level; },
    linearRampToValueAtTime: (level: number) => { this.gain.value = level; },
  };
  type = '';
  channel = 0;
  frequency = { value: 0 };
  detune = { value: 0 };
  Q = { value: 0 };

  connect(target: Patch, channel = 0) {
    target.channel = channel;
    this.connections.add(target);
    return target;
  }

  disconnect(target?: Patch) {
    if (target) this.connections.delete(target);
    else this.connections.clear();
  }
}

// Bilinear transform of each filter at the test frequency. Add complex responses,
// since a phase mismatch between the bands can cut a hole at a crossover.
function response(source: GainNode, destination: Patch, frequency: number, sampleRate: number): number {
  let real = 0;
  let imaginary = 0;
  function follow(node: Patch, amplitude: number, phase: number) {
    if (node === destination) {
      real += amplitude * Math.cos(phase);
      imaginary += amplitude * Math.sin(phase);
      return;
    }
    if (node.type) {
      const ratio = Math.tan(Math.PI * frequency / sampleRate) / Math.tan(Math.PI * node.frequency.value / sampleRate);
      const quality = node.type === 'allpass' ? node.Q.value : 10 ** (node.Q.value / 20);
      const angle = Math.atan2(ratio / quality, 1 - ratio ** 2);
      if (node.type === 'allpass') phase -= 2 * angle;
      else {
        phase -= angle;
        amplitude /= Math.hypot(1 - ratio ** 2, ratio / quality);
        if (node.type === 'highpass') amplitude *= -(ratio ** 2);
      }
    }
    for (const next of node.connections) follow(next, amplitude * node.gain.value, phase);
  }
  follow(source as unknown as Patch, 1, 0);
  return Math.hypot(real, imaginary);
}

class Oscillator extends Patch {
  start = vi.fn((time = 0) => ({ time, frequency: this.frequency.value }));
  stop = vi.fn();
}

function setup(sampleRate = 48000) {
  const oscillators: Oscillator[] = [];
  const gains: Patch[] = [];
  const delays: (Patch & { delayTime: Patch['gain'] })[] = [];
  const shape = Object.assign(new Patch(), { curve: new Float32Array(0) });
  const destination = new Patch();
  const stop = vi.fn();
  const postMessage = vi.fn();
  vi.stubGlobal('AudioWorkletNode', class extends Patch { port = { postMessage }; });
  const phones = Object.assign(new Patch(), { stream: { getTracks: () => [{ stop }] } });
  const createMediaStreamDestination = vi.fn(() => phones);
  const buffers = new Set<Float32Array>();
  const context = {
    sampleRate, currentTime: 0, createMediaStreamDestination,
    createOscillator() {
      const oscillator = new Oscillator();
      oscillators.push(oscillator);
      return oscillator;
    },
    createWaveShaper: () => shape,
    createDelay() {
      const delay = Object.assign(new Patch(), { delayTime: new Patch().gain });
      delays.push(delay);
      return delay;
    },
    createGain() {
      const gain = new Patch();
      gains.push(gain);
      return gain;
    },
    createBiquadFilter: () => new Patch(), createChannelSplitter: () => new Patch(),
    createAnalyser: () => new class extends Patch {
      getFloatTimeDomainData(samples: Float32Array) {
        buffers.add(samples);
        samples.fill(0);
        samples[samples.length - 1] = this.channel === 1 ? -0.75 : 0.25;
      }
    }(),
  };
  const mixer = createDjMixer(context as unknown as AudioContext, destination as unknown as GainNode);
  const program = (frequency: number) => response(mixer.inputs.a, destination, frequency, sampleRate);
  const cue = () => response(mixer.inputs.a, phones, 1000, sampleRate);
  return { mixer, program, cue, stop, createMediaStreamDestination, buffers, postMessage, oscillators, shape, context, gains, delays, destination };
}

describe('Mixer signal paths', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([44100, 48000, 96000])('sums flat and kills each band at %i Hz', (rate) => {
    const { mixer, program } = setup(rate);
    mixer.setCrossfader(-1);
    for (let frequency = 20; frequency <= 20000; frequency *= 1.05) {
      expect(Math.abs(20 * Math.log10(program(frequency)))).toBeLessThan(0.1);
    }
    for (const [band, frequency] of [['low', 100], ['mid', 1000], ['high', 8000]] as const) {
      mixer.setEq('a', band, 0);
      expect(program(frequency)).toBeLessThan(0.001);
      mixer.setEq('a', band, 0.5);
      expect(program(frequency)).toBeCloseTo(1);
    }
  });

  it('starts each flanger on its own grid at the right frequency', () => {
    const { mixer, context, oscillators } = setup();
    context.currentTime = 5;
    mixer.update(120, 150, 'b', 2.25, 1.5);
    mixer.setDeckFxBeats('b', 2);
    context.currentTime += 0.01;
    mixer.setDeckFx('b', 'flanger', 1);
    function start(index: number, time: number, frequency: number) {
      const result = oscillators[index].start.mock.results[0].value;
      expect(result.frequency).toBeCloseTo(frequency, 8);
      expect(result.time).toBeCloseTo(time, 8);
    }
    start(0, 5.2, 1.25);
    mixer.setDeckFxBeats('b', 0.75);
    start(1, 5.3, 1 / 0.3);
    expect(oscillators[0].stop).toHaveBeenCalledOnce();
    mixer.setDeckFxBeats('a', 0.75);
    mixer.setDeckFx('a', 'flanger', 0.6);
    expect(oscillators[1].stop).not.toHaveBeenCalled();
    start(2, 5.375, 1 / 0.375);
    mixer.setDeckFx('a', 'flanger', 0);
    mixer.setDeckFx('a', 'flanger', 1);
    start(3, 5.375, 1 / 0.375);
    mixer.dispose();
    for (const oscillator of oscillators) expect(oscillator.stop).toHaveBeenCalledOnce();
  });

  it('runs immediately without a grid and corrects drift beyond ten milliseconds', () => {
    const { mixer, context, oscillators } = setup();
    context.currentTime = 3;
    mixer.setDeckFx('a', 'flanger', 1);
    expect(oscillators[0].start.mock.results[0].value).toEqual({ time: 3, frequency: 2 });
    mixer.update(120, null, 'a', 0.8, null);
    expect(oscillators[1].start).toHaveBeenCalledWith(3.1);
    context.currentTime = 3.2;
    mixer.update(120, null, 'a', 1.21, null);
    expect(oscillators).toHaveLength(2);
    mixer.update(150, null, 'a', 1.21, null);
    expect(oscillators.at(-1)!.start.mock.results[0].value).toEqual({ time: expect.closeTo(3.516, 8), frequency: 2.5 });
    context.currentTime = 3.6;
    mixer.update(150, null, 'a', 2.25, null);
    expect(oscillators.at(-1)!.start.mock.results[0].value.time).toBeCloseTo(3.9, 8);
    mixer.dispose();
  });

  it('starts immediately if the grid disappears before a scheduled beat', () => {
    const { mixer, context, oscillators } = setup();
    mixer.update(120, null, 'a', 0.25, null);
    mixer.setDeckFx('a', 'flanger', 1);
    expect(oscillators[0].start).toHaveBeenCalledWith(0.375);
    context.currentTime = 0.1;
    mixer.update(null, null, 'a', null, null);
    expect(oscillators.at(-1)!.start).toHaveBeenCalledWith(0.1);
    mixer.dispose();
  });

  it('keeps long modulation cycles on the grid beyond the delay buffer limit', () => {
    const { mixer, oscillators } = setup();
    mixer.update(24, null, 'a', 7, null);
    mixer.setDeckFxBeats('a', 8);
    mixer.setDeckFx('a', 'flanger', 1);
    expect(oscillators[0].start.mock.results[0].value).toEqual({ time: 2.5, frequency: 0.05 });
    mixer.dispose();
  });

  it('keeps both decks at full level in the middle, including the initial graph', () => {
    const { mixer, program } = setup();
    expect(program(1000)).toBeCloseTo(1, 6);
    expect(mixer.weight('a')).toBe(1);
    expect(mixer.weight('b')).toBe(1);
    mixer.setCrossfader(-1);
    expect(program(1000)).toBeCloseTo(1, 6);
    mixer.dispose();
    expect(program(1000)).toBe(0);
  });

  it('assigns the same weight the master hears after every fader', () => {
    const { mixer, program } = setup();
    mixer.setTrim('a', 0.85);
    mixer.setFader('a', 0.7);
    mixer.setCrossfader(0.95);
    expect(program(500)).toBeCloseTo(mixer.weight('a'), 5);
    mixer.setCrossfaderCurve('sharp');
    expect(program(500)).toBeCloseTo(mixer.weight('a'), 5);
    mixer.setFader('a', 0);
    expect(program(500)).toBe(0);
    expect(mixer.weight('a')).toBe(0);
  });

  it('reads the higher absolute peak of the stereo pair and reuses its sample storage', () => {
    const { mixer, buffers } = setup();
    for (let i = 0; i < 10; i++) {
      expect(mixer.level('a')).toBe(0.75);
      expect(mixer.level('b')).toBe(0.75);
      expect(mixer.masterLevel()).toBe(0.75);
    }
    expect(buffers.size).toBe(3);
  });

  it('keeps both rolls independent of the master and the echo time', () => {
    const { mixer, postMessage } = setup();
    mixer.update(120, 150, 'a');
    mixer.setDeckFx('a', 'roll', 0.4);
    expect(postMessage).toHaveBeenLastCalledWith(0.25);
    mixer.setDeckFx('b', 'roll', 0.01);
    expect(postMessage).toHaveBeenLastCalledWith(0.4);
    mixer.update(120, 150, 'b');
    mixer.setDeckFxBeats('b', 4);
    expect(postMessage).toHaveBeenCalledTimes(2);
    mixer.update(120, 175, 'b');
    expect(postMessage).toHaveBeenLastCalledWith(60 / 175);
    mixer.setDeckFx('b', 'roll', 0);
    expect(postMessage).toHaveBeenLastCalledWith(0);
  });

  it('multiplies LOW and blend without disturbing the other bands', () => {
    const { mixer, program } = setup();
    mixer.setBlend('a', 0, 0);
    expect(program(60)).toBeLessThan(0.01);
    expect(program(1000)).toBeCloseTo(1, 4);
    mixer.setEq('a', 'low', 0.25);
    mixer.setBlend('a', 0.4, 0);
    expect(program(60)).toBeCloseTo(0.1, 4);
    mixer.setBlend('a', 1, 0);
    expect(program(60)).toBeCloseTo(0.25, 4);
    mixer.setEq('a', 'low', 0.5);
    for (let frequency = 20; frequency <= 20000; frequency *= 1.1) {
      expect(Math.abs(20 * Math.log10(program(frequency)))).toBeLessThan(0.1);
    }
  });

  it('adds a 30 ms gain before trim without changing the picture weight', () => {
    const { mixer, program } = setup();
    const ramp = vi.spyOn(mixer.inputs.a.gain, 'linearRampToValueAtTime');
    mixer.setAutoGain('a', 1.5);
    expect(ramp).toHaveBeenCalledWith(1.5, 0.03);
    mixer.setTrim('a', 0.25);
    expect(mixer.weight('a')).toBe(0.25);
    expect(program(1000)).toBeCloseTo(0.375, 6);
  });

  it('feeds the echo out past both faders and returns only filtered repeats to the master', () => {
    const { mixer, gains, delays, destination } = setup();
    mixer.update(150, 120, 'b');
    mixer.setFader('a', 0.7);
    mixer.setCrossfader(0.5);
    mixer.setBlend('a', 1, 1);
    expect(delays).toHaveLength(1);
    const [delay] = delays;
    expect(delay.delayTime.value).toBeCloseTo(0.3);
    const master = gains.find(node => node.connections.has(destination))!;
    const cross = gains.find(node => node.connections.has(master) && node.connections.size === 2)!;
    const fader = gains.find(node => node.connections.has(cross))!;
    expect(fader.gain.value).toBeCloseTo(0.49);
    expect(cross.gain.value).toBeCloseTo(Math.SQRT1_2);
    const send = [...cross.connections].find(node => node !== master)!;
    expect([...send.connections]).toHaveLength(1);
    expect(send.connections.has(delay)).toBe(true);
    const [tone] = delay.connections;
    expect(tone.type).toBe('lowpass');
    const feedback = [...tone.connections].find(node => node.connections.has(delay))!;
    const wet = [...tone.connections].find(node => node.connections.has(master))!;
    expect(feedback.gain.value).toBeCloseTo(0.5);
    mixer.setCrossfader(1);
    mixer.setBlend('a', 1, 0);
    mixer.update(null, 120, 'b');
    expect(send.gain.value).toBe(0);
    expect(wet.gain.value).toBeGreaterThan(0);
    expect(delay.delayTime.value).toBeCloseTo(0.3);
    mixer.dispose();
  });

  it('uses a pre-fader cue only after a sink is selected, then stops the stream and detaches the taps', async () => {
    const { mixer, cue, stop, createMediaStreamDestination } = setup();
    const setSinkId = vi.fn();
    const pause = vi.fn();
    vi.stubGlobal('Audio', class { setSinkId = setSinkId; pause = pause; play = vi.fn(); });
    mixer.setCue('a', true);
    mixer.setPhonesMix(0);
    mixer.setPhonesLevel(1);
    mixer.setFader('a', 0);
    mixer.setCrossfader(1);
    expect(createMediaStreamDestination).not.toHaveBeenCalled();
    await mixer.setPhonesDevice('headphones');
    expect(setSinkId).toHaveBeenCalledWith('headphones');
    expect(cue()).toBeCloseTo(1);
    mixer.setPhonesMix(1);
    expect(cue()).toBe(0);
    mixer.setPhonesMix(0);
    await mixer.setPhonesDevice(null);
    expect(pause).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(cue()).toBe(0);
  });

  it('never starts an abandoned sink and releases the stream if playback fails', async () => {
    const { mixer, stop, createMediaStreamDestination } = setup();
    vi.stubGlobal('Audio', class {
      async setSinkId() {}
      pause() {}
      async play() { throw new Error('unavailable'); }
    });
    const pending = mixer.setPhonesDevice('first');
    await mixer.setPhonesDevice(null);
    await pending;
    expect(createMediaStreamDestination).not.toHaveBeenCalled();
    await expect(mixer.setPhonesDevice('second')).rejects.toThrow('unavailable');
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe('Sound measurements', () => {
  it('one peak per click, with missing and displaced beats visible', () => {
    const samples = new Float32Array(48000);
    for (const start of [123, 12123, 24123, 36123]) samples.set([0.3, -0.55, 0.25], start);
    const beats = clicks(samples, 48000);
    expect(beats).toEqual([124, 12124, 24124, 36124]);
    expect(spacingError(beats, 12000)).toBe(0);
    expect(spacingError([124, 12125, 24124], 12000)).toBe(1);
    expect(spacingError([124, 24124], 12000)).toBe(12000);
    expect(spacingError([124], 12000)).toBe(Infinity);
  });

  for (const rate of [44100, 48000]) {
    it(`tone level and unlocked pitch at ${rate} Hz`, () => {
      const samples = Float32Array.from({ length: rate }, (_, index) => 0.15 * Math.sin(2 * Math.PI * 475.2 * index / rate));
      expect(pitch(samples, rate)).toBeCloseTo(475.2, 1);
      for (let i = 0; i < rate; i++) samples[i] = 0.04 * Math.sin(2 * Math.PI * 60 * i / rate) + 0.1 * Math.cos(2 * Math.PI * 10000 * i / rate);
      expect(amplitude(samples, rate, 60)).toBeCloseTo(0.04, 5);
      expect(amplitude(samples, rate, 10000)).toBeCloseTo(0.1, 5);
    });
  }

  it('a bad join does not raise its own limit and either channel can fail', () => {
    const samples = Float32Array.of(0, 0.1, 0.2, -0.2, -0.1);
    expect(slope(samples.subarray(2))).toBeGreaterThan(1.5 * slope(samples.subarray(0, 3)));
    expect(() => peak([samples, Float32Array.of(NaN)])).toThrow();
    expect(() => peak([Float32Array.of(Infinity), samples])).toThrow();
  });

  it('a silent stretch counts once, only when both channels stop', () => {
    const left = new Float32Array(1024).fill(1);
    const right = left.slice();
    left.fill(0, 128, 512);
    expect(dropouts([left, right])).toBe(0);
    right.fill(0, 128, 512);
    expect(dropouts([left, right])).toBe(1);
  });

  it.each([44100, 48000])('keeps eight one-beat joins sample exact at %i Hz before the mixer', rate => {
    const core = new DjCore(rate);
    const first = core.decks.a;
    const period = rate / 2;
    const offset = Math.round(rate * 0.08);
    const tone = Float32Array.from({ length: 5 * rate }, (_, index) => 0.06 * Math.cos(2 * Math.PI * 443 * index / rate));
    const markers = new Float32Array(tone.length);
    markers.set([0.9, -0.9], offset);
    first.load(tone, markers, { bpm: 120, offset: 0.08, downbeat: 0 });
    first.loopBeats(1);
    first.play();
    const frames = Math.round(4.22 * rate);
    const output: Stereo = [new Float32Array(frames), new Float32Array(frames)];
    core.render(output, [new Float32Array(frames), new Float32Array(frames)], frames);
    const hits = clicks(output[1], rate);
    expect(hits).toEqual(Array.from({ length: 9 }, (_, index) => offset + index * period));
    expect(spacingError(hits, period)).toBe(0);
    expect(slope(output[0])).toBeLessThanOrEqual(1.5 * slope(tone));
  });

  it('distinguishes a stranded second deck from a bad loop', () => {
    const period = 22050;
    const clean = new Float32Array(3 * period);
    for (let i = 0; i < 3; i++) clean[i * period + 3528] = 0.9;
    const mixed = clean.slice();
    mixed[3528 + 683] = 0.6;
    expect(spacingError(clicks(mixed, 44100), period)).toBe(21367);
    expect(spacingError(clicks(clean, 44100), period)).toBe(0);
  });
});
