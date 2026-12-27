import type { ColorFx } from './dj-types';

const endpoints = new WeakMap<AudioParam, { time: number; value: number }>();

/** End exactly on zero or unity, including when the knob reverses during a ramp. */
export function ramp(param: AudioParam, value: number, now: number, duration = 0.006): void {
  let end = endpoints.get(param);
  if (!end) {
    end = { time: now, value: param.value };
    endpoints.set(param, end);
  }
  // A ramp starts at the last event. After idle, put a new anchor here so it gets the full ramp.
  if (now < end.time) param.cancelAndHoldAtTime(now);
  else param.setValueAtTime(end.value, now);
  end.time = now + duration;
  end.value = value;
  param.linearRampToValueAtTime(value, end.time);
}

export function colorMix(type: ColorFx, value: number): { dry: number; wet: number } {
  const amount = Math.abs(value);
  if (type === 'noise') return { dry: 1, wet: 0.22 * amount };
  if (type === 'space' || type === 'echo') return { dry: 1 - 0.45 * amount, wet: 0.85 * amount };
  const wet = type === 'filter' ? Math.min(1, 10 * amount) : amount;
  return { dry: 1 - wet, wet };
}

export function filterSettings(value: number) {
  const amount = Math.abs(value);
  const type: BiquadFilterType = value < 0 ? 'lowpass' : 'highpass';
  const frequency = value < 0 ? 20000 * (65 / 20000) ** amount : 20 * (9000 / 20) ** amount;
  // Web Audio uses dB for Q on low-pass and high-pass filters.
  return { type, frequency, resonance: -3 + 10 * amount * amount };
}

/** Separate send and return so a delay or room can decay after the send closes. */
export class EffectPath {
  readonly send: GainNode;
  readonly wet: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private processor?: AudioWorkletNode;
  readonly update: (value: number, now: number) => void;
  /** Lets a long tail die away after the send has closed. */
  release?: (now: number) => void;

  constructor(private readonly context: AudioContext, private readonly input: GainNode, output: GainNode,
    build: (path: EffectPath) => EffectPath['update']) {
    this.send = this.keep(context.createGain());
    this.wet = this.keep(context.createGain());
    this.send.gain.value = this.wet.gain.value = 0;
    input.connect(this.send);
    this.wet.connect(output);
    this.update = build(this);
  }

  keep<NodeType extends AudioNode>(node: NodeType): NodeType {
    this.nodes.push(node);
    return node;
  }

  start(source: AudioScheduledSourceNode): void {
    this.sources.push(this.keep(source));
    source.start();
  }

  worklet(name: string): EffectPath['update'] {
    const processor = this.keep(new AudioWorkletNode(this.context, name, { outputChannelCount: [2] }));
    processor.onprocessorerror = () => globalThis.reportError(new Error('Audio processor failed: ' + name));
    this.processor = processor;
    this.send.connect(processor).connect(this.wet);
    return value => processor.port.postMessage(value);
  }

  /** A short rounded edge on each cut keeps the gate from clicking. */
  gate(openOnBeat = false): WaveShaperNode {
    const gate = this.keep(this.context.createGain());
    const shape = this.keep(this.context.createWaveShaper());
    const curve = new Float32Array(257);
    // A sine starts at zero. Finish opening just before that crossing so the kick gets through.
    const threshold = openOnBeat ? 110 : 128;
    for (let i = 0; i < curve.length; i++) curve[i] = 0.5 + 0.5 * Math.tanh((i - threshold) / 6);
    shape.curve = curve;
    gate.gain.value = 0;
    shape.connect(gate.gain);
    this.send.connect(gate).connect(this.wet);
    return shape;
  }

  /** Decorrelated stereo reflections, with the deep bass kept out of the tail. */
  room(from: AudioNode): BiquadFilterNode {
    const context = this.context;
    const impulse = context.createBuffer(2, Math.ceil(context.sampleRate * 2.7), context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel);
      let smooth = 0;
      for (let i = 0; i < samples.length; i++) {
        smooth = smooth * 0.6 + (Math.random() * 2 - 1) * 0.4;
        samples[i] = smooth * (1 - i / samples.length) ** 3;
      }
    }
    const room = this.keep(context.createConvolver());
    const tone = this.keep(context.createBiquadFilter());
    room.buffer = impulse;
    tone.type = 'highpass';
    tone.frequency.value = 220;
    from.connect(room).connect(tone).connect(this.wet);
    return tone;
  }

  dispose(): void {
    this.input.disconnect(this.send);
    this.processor?.port.postMessage(null);
    for (const source of this.sources) source.stop();
    for (const node of this.nodes) node.disconnect();
  }
}

function makeColor(context: AudioContext, path: EffectPath, type: ColorFx, left: boolean): EffectPath['update'] {
  switch (type) {
    case 'filter': {
      const filter = path.keep(context.createBiquadFilter());
      filter.type = filterSettings(left ? -1 : 1).type;
      path.send.connect(filter).connect(path.wet);
      return (value, now) => {
        const { frequency, resonance } = filterSettings(value);
        ramp(filter.frequency, frequency, now);
        ramp(filter.Q, resonance, now);
      };
    }
    case 'space': {
      const tone = path.room(path.send);
      return (value, now) => ramp(tone.frequency, 220 * 5 ** value, now);
    }
    case 'echo': {
      const delay = path.keep(context.createDelay(1));
      const tone = path.keep(context.createBiquadFilter());
      const feedback = path.keep(context.createGain());
      delay.delayTime.value = 0.3;
      tone.type = 'bandpass';
      tone.Q.value = 0.55;
      feedback.gain.value = 0.45;
      path.send.connect(delay).connect(tone).connect(feedback).connect(delay);
      tone.connect(path.wet);
      // At full turn the repeats would go on for more than ten seconds.
      path.release = now => ramp(feedback.gain, 0.45, now);
      return (value, now) => {
        ramp(delay.delayTime, 0.3 + value * 0.16, now);
        ramp(tone.frequency, 1600 * 3 ** value, now);
        ramp(feedback.gain, 0.45 + 0.37 * Math.abs(value), now);
      };
    }
    case 'crush':
      return path.worklet('subgrid-crush');
    case 'noise': {
      const noise = context.createBufferSource();
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      noise.buffer = buffer;
      noise.loop = true;
      const highpass = path.keep(context.createBiquadFilter());
      const lowpass = path.keep(context.createBiquadFilter());
      highpass.type = 'highpass';
      lowpass.type = 'lowpass';
      noise.connect(highpass).connect(lowpass).connect(path.wet);
      path.start(noise);
      return (value, now) => {
        ramp(highpass.frequency, value < 0 ? 90 : 5500 * 0.12 ** value, now);
        ramp(lowpass.frequency, value < 0 ? 180 * 25 ** -value : 6000 * 3 ** value, now);
      };
    }
    case 'sweep': {
      if (left) {
        const gate = context.createOscillator();
        gate.connect(path.gate());
        path.start(gate);
        return (value, now) => ramp(gate.frequency, 2 * 8 ** -value, now);
      }
      const band = path.keep(context.createBiquadFilter());
      band.type = 'bandpass';
      band.Q.value = 1.3;
      path.send.connect(band).connect(path.wet);
      return (value, now) => ramp(band.frequency, 120 * 70 ** value, now);
    }
  }
}

export class ColorEffects {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly paths = new Map<string, EffectPath>();
  private active?: EffectPath;
  private type: ColorFx = 'filter';
  private value = 0;

  constructor(private readonly context: AudioContext) {
    this.input = context.createGain();
    this.output = context.createGain();
    this.dry = context.createGain();
    this.input.connect(this.dry).connect(this.output);
  }

  setType(type: ColorFx): void {
    if (type === this.type) return;
    this.type = type;
    this.setValue(this.value);
  }

  setValue(value: number): void {
    this.value = Math.max(-1, Math.min(1, value));
    const left = this.value < 0 && (this.type === 'filter' || this.type === 'sweep');
    const key = left ? this.type + '-left' : this.type;
    let next = this.value === 0 ? undefined : this.paths.get(key);
    if (this.value !== 0 && !next) {
      next = new EffectPath(this.context, this.input, this.output, path => makeColor(this.context, path, this.type, left));
      this.paths.set(key, next);
    }
    const now = this.context.currentTime;
    if (this.active && this.active !== next) {
      ramp(this.active.send.gain, 0, now);
      if (!next && (this.type === 'space' || this.type === 'echo') && this.paths.get(key) === this.active) {
        // Leave the return at its last level until the operator changes effects.
        ramp(this.dry.gain, 1, now);
        this.active.release?.(now);
        return;
      }
      ramp(this.active.wet.gain, 0, now);
    }
    this.active = next;
    const { dry, wet } = colorMix(this.type, this.value);
    ramp(this.dry.gain, dry, now);
    if (next) {
      next.update(this.value, now);
      ramp(next.send.gain, 1, now);
      ramp(next.wet.gain, wet, now);
    }
  }

  dispose(): void {
    for (const path of this.paths.values()) path.dispose();
    this.input.disconnect();
    this.dry.disconnect();
    this.output.disconnect();
  }
}
