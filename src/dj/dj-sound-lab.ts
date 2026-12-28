import { AudioEngine } from '../audio/engine';
import { scheduleHandoff, selectInputs } from '../audio/transport-fade';
import type { DjMixerGraph } from './dj-mixer';
import { createDjEngine } from './dj-engine';
import { BEAT_FX, COLOR_FX, type DjDeck } from './dj-types';

type Stereo = [Float32Array, Float32Array];
type Result = { pass: boolean; skip?: boolean; measurements: string };
type Engine = Awaited<ReturnType<typeof createDjEngine>>;

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const db = (ratio: number) => 20 * Math.log10(ratio);
const fixed = (value: number) => Number.isFinite(value) ? value.toFixed(3) : String(value);

export function peak(channels: Stereo): number {
  let maximum = 0;
  for (const samples of channels) {
    for (const sample of samples) maximum = Math.max(maximum, Math.abs(sample));
  }
  if (!Number.isFinite(maximum)) throw new Error('Non-finite audio sample');
  return maximum;
}

function rms(samples: Float32Array): number {
  let energy = 0;
  for (const value of samples) energy += value * value;
  return Math.sqrt(energy / samples.length);
}

export function slope(samples: Float32Array): number {
  let maximum = 0;
  for (let i = 1; i < samples.length; i++) maximum = Math.max(maximum, Math.abs(samples[i] - samples[i - 1]));
  return maximum;
}

export function clicks(samples: Float32Array, rate: number): number[] {
  const hits: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) < 0.15) continue;
    let best = i;
    const end = Math.min(samples.length, i + Math.round(rate * 0.01));
    for (; i < end; i++) if (Math.abs(samples[i]) > Math.abs(samples[best])) best = i;
    hits.push(best);
  }
  return hits;
}

export function spacingError(hits: number[], period: number): number {
  if (hits.length < 2) return Infinity;
  return Math.max(...hits.slice(1).map((hit, index) => Math.abs(hit - hits[index] - period)));
}

/** Whole cycles let the five test tones share a window without leaking into one another. */
export function amplitude(samples: Float32Array, rate: number, frequency: number): number {
  const step = 2 * Math.PI * frequency / rate;
  let real = 0;
  let imaginary = 0;
  for (let i = 0; i < samples.length; i++) {
    real += samples[i] * Math.cos(step * i);
    imaginary += samples[i] * Math.sin(step * i);
  }
  return 2 * Math.hypot(real, imaginary) / samples.length;
}

export function pitch(samples: Float32Array, rate: number): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) {
      last = i - samples[i] / (samples[i] - samples[i - 1]);
      if (first < 0) first = last;
      count++;
    }
  }
  return count < 2 ? NaN : rate * (count - 1) / (last - first);
}

/** With continuous tones, a whole silent quantum indicates a gap even before the device. */
export function dropouts([left, right]: Stereo): number {
  let quiet = 0;
  let count = 0;
  for (let i = 0; i < left.length; i++) {
    quiet = left[i] || right[i] ? 0 : quiet + 1;
    if (quiet === 128) count++;
  }
  return count;
}

class ComputerBusy extends Error {}

const recorderSource = `
registerProcessor('sound-recorder', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.used = 0;
    this.left = new Float32Array(1024);
    this.right = new Float32Array(1024);
  }

  process(inputs, outputs) {
    const [left, right] = inputs[0];
    const frames = outputs[0][0].length;
    if (!this.used) this.start = currentFrame;
    if (currentFrame !== this.start + this.used || this.used + frames > this.left.length) {
      this.port.postMessage({ error: 'Interrupted recorder block at ' + currentFrame + ' expected ' + (this.start + this.used) });
      return false;
    }
    if (left) this.left.set(left, this.used);
    if (right) this.right.set(right, this.used);
    this.used += frames;
    if (this.used === this.left.length) {
      this.port.postMessage({ start: this.start, channels: [this.left, this.right] });
      this.used = 0;
      this.left.fill(0);
      this.right.fill(0);
    }
    return true;
  }
});
`;

interface Block {
  start: number;
  channels: Stereo;
}

async function recorder(audio: AudioEngine) {
  const context = audio.ctx;
  const url = URL.createObjectURL(new Blob([recorderSource], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(context, 'sound-recorder', { channelCount: 2, channelCountMode: 'explicit' });
  const blocks: Block[] = [];
  let end = 0;
  let error = '';
  node.onprocessorerror = () => { error = 'Recorder processor stopped'; };
  node.port.onmessage = ({ data }: MessageEvent<Block | { error: string }>) => {
    if ('error' in data) { error = data.error; return; }
    if (end && end !== data.start) error = `Missing frames at ${end}, received ${data.start}`;
    end = data.start + data.channels[0].length;
    blocks.push(data);
    while (blocks[0].start < end - 12 * context.sampleRate) blocks.shift();
  };
  // The zeroed worklet output keeps the tap running without a second audible path.
  audio.djInput.connect(node).connect(context.destination);

  async function read(from: number, seconds: number): Promise<Stereo> {
    const start = Math.round(from * context.sampleRate);
    const length = Math.round(seconds * context.sampleRate);
    const deadline = performance.now() + Math.max(1200, (from - context.currentTime + seconds) * 1000 + 1500);
    while (end < start + length && !error) {
      if (performance.now() > deadline) throw new ComputerBusy(`recorded to frame ${end} of ${start + length}`);
      await wait(8);
    }
    if (error) throw new Error(error);
    if (start < blocks[0].start || length < 1) throw new Error(`Invalid recording window at frame ${start}`);
    const samples: Stereo = [new Float32Array(length), new Float32Array(length)];
    for (const block of blocks) {
      const offset = block.start - start;
      if (offset >= length || offset + block.channels[0].length <= 0) continue;
      for (let i = 0; i < 2; i++) {
        samples[i].set(block.channels[i].subarray(Math.max(0, -offset), length - offset), Math.max(0, offset));
      }
    }
    peak(samples);
    return samples;
  }

  return { read, close() { audio.djInput.disconnect(node); node.disconnect(); node.port.close(); } };
}

/** Web Audio has no connection enumerator. Observe just the DJ graph, after the player and tap exist. */
function watchGraph(context: AudioContext, destination: GainNode) {
  const { connect, disconnect } = AudioNode.prototype;
  const edges = new Map<AudioNode, Set<AudioNode | AudioParam>>();
  const ports = new Set<MessagePort>();
  let messages = 0;
  const count = () => { messages++; };
  AudioNode.prototype.connect = new Proxy(connect, {
    apply(target, source: AudioNode, args: [AudioNode | AudioParam, ...number[]]) {
      const result = Reflect.apply(target, source, args);
      // An isolated EQ chain has no source or path to the player once these edges are gone.
      if (source.context === context && (source instanceof AudioWorkletNode || args[0] === destination)) {
        if (!edges.has(source)) edges.set(source, new Set());
        edges.get(source)!.add(args[0]);
        if (source instanceof AudioWorkletNode && !ports.has(source.port)) {
          ports.add(source.port);
          source.port.addEventListener('message', count);
          source.port.start();
        }
      }
      return result;
    },
  });
  AudioNode.prototype.disconnect = new Proxy(disconnect, {
    apply(target, source: AudioNode, args: (AudioNode | AudioParam | number)[]) {
      const result = Reflect.apply(target, source, args);
      const destination = args[0];
      if (!args.length) edges.delete(source);
      else if (typeof destination !== 'number') edges.get(source)?.delete(destination);
      return result;
    },
  });
  return {
    get messages() { return messages; },
    get connections() { return [...edges.values()].reduce((total, targets) => total + targets.size, 0); },
    restore() {
      AudioNode.prototype.connect = connect;
      AudioNode.prototype.disconnect = disconnect;
      for (const port of ports) port.removeEventListener('message', count);
    },
  };
}

const toneLevel = 0.06;
const offset = 0.08;

function track(rate: number, seconds: number, frequencies: number[], side: 'mono' | 'left' | 'right' | 'both' = 'both'): AudioBuffer {
  const buffer = new AudioBuffer({ length: Math.round(rate * seconds), sampleRate: rate, numberOfChannels: side === 'mono' ? 1 : 2 });
  const samples = buffer.getChannelData(side === 'right' ? 1 : 0);
  for (const frequency of frequencies) {
    const step = 2 * Math.PI * frequency / rate;
    for (let i = 0; i < samples.length; i++) samples[i] += toneLevel * Math.cos(i * step);
  }
  if (side === 'both') buffer.copyToChannel(samples, 1);
  return buffer;
}

function addClicks(samples: Float32Array, rate: number, bpm: number, start = offset) {
  for (let beat = 0; ; beat++) {
    const frame = Math.round((start + beat * 60 / bpm) * rate);
    if (frame + 1 >= samples.length) break;
    samples[frame] = 0.9;
    samples[frame + 1] = -0.9;
  }
}

function start(deck: DjDeck, buffer: AudioBuffer, bpm = 120, first = offset) {
  deck.setTempo(0);
  deck.setKeyLock(false);
  deck.load(buffer, { bpm, offset: first, downbeat: 0 });
  deck.play();
}

// A separate port shares the worklet task queue with both decks and the effects.
// Its reply lets queued commands run while the offline clock is stopped.
const replySource = `
registerProcessor('sound-reply', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = () => this.port.postMessage(currentFrame);
  }
  process() { return true; }
});
`;

type Stop = [seconds: number, command: (time: number) => void];
type Recording = { mix: Stereo; direct: Stereo };
type Render = (stops: Stop[]) => Promise<Recording>;
type OfflineCheck = (engine: Engine, render: Render, rate: number) => Promise<Result>;

async function offline(rate: number, check: OfflineCheck, duration: number): Promise<Result> {
  // Two pairs on the same clock let a misplaced marker be traced back to the platter.
  const context = new OfflineAudioContext(4, Math.ceil(duration * rate) + 256, rate);
  const resume = context.resume.bind(context);
  // Play and scratch wake a sleeping live device. Only the schedule may resume this context.
  context.resume = async () => {};
  const djInput = context.createGain();
  const output = context.createChannelMerger(4);
  output.connect(context.destination);
  function route(source: AudioNode, channel: number) {
    const split = source.connect(context.createChannelSplitter(2));
    split.connect(output, 0, channel);
    split.connect(output, 1, channel + 1);
  }
  route(djInput, 0);
  const url = URL.createObjectURL(new Blob([replySource], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const reply = new AudioWorkletNode(context, 'sound-reply');
  const audio = { ctx: context, djInput, setStandIn() {} };
  const engine = await createDjEngine(audio as unknown as AudioEngine);
  const errors: string[] = [];
  engine.onError = message => errors.push(message);
  route((engine.mixer as DjMixerGraph).inputs.a, 2);

  async function roundTrip() {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No worklet reply')), 4000);
      reply.port.onmessage = () => { clearTimeout(timer); resolve(); };
      reply.port.postMessage(null);
    });
    if (errors.length) throw new Error(errors.join(', '));
    engine.update();
  }

  async function render(stops: Stop[]): Promise<Recording> {
    // Arm only the next stop so a failed command cannot strand a suspended renderer.
    const pause = (time: number) => context.suspend((128 + 128 * Math.round(time * rate / 128)) / rate);
    let paused = pause(0);
    const rendering = context.startRendering();
    const finished = rendering.then(() => 'finished');
    let origin = 0;
    for (let i = 0; i <= stops.length; i++) {
      if (await Promise.race([paused, finished]) === 'finished') throw new Error('Missed offline suspension');
      try {
        if (!i) origin = context.currentTime;
        // Drain ready and clock reports before reading state. The last stop only collects reports.
        await roundTrip();
        if (i < stops.length) {
          const [, command] = stops[i];
          command(context.currentTime - origin);
          await roundTrip();
          paused = pause(stops[i + 1]?.[0] ?? duration - 0.01);
        }
      } catch (error) {
        await resume();
        await rendering;
        throw error;
      }
      await resume();
    }
    const buffer = await rendering;
    if (errors.length) throw new Error(errors.join(', '));
    engine.update();
    const first = Math.round(origin * rate);
    const samples = (channel: number) => buffer.getChannelData(channel).subarray(first, first + Math.round(duration * rate));
    const mix: Stereo = [samples(0), samples(1)];
    const direct: Stereo = [samples(2), samples(3)];
    peak(mix);
    peak(direct);
    return { mix, direct };
  }

  try {
    return await check(engine, render, rate);
  } finally {
    engine.dispose();
    reply.port.close();
    reply.disconnect();
    output.disconnect();
  }
}

function measure(duration: number, check: OfflineCheck, rates = [44100, 48000]) {
  return async (): Promise<Result> => {
    const readings: string[] = [];
    let pass = true;
    for (const rate of rates) {
      try {
        const result = await offline(rate, check, duration);
        readings.push(`${rate} Hz ${result.measurements}`);
        if (!result.pass) pass = false;
      } catch (error) {
        pass = false;
        readings.push(`${rate} Hz ${String(error).replace(/\s+/g, ' ')}`);
      }
    }
    return { pass, measurements: readings.join(' | ') };
  };
}

function segment(channels: Stereo, rate: number, start: number, duration: number): Stereo {
  const first = Math.round(start * rate);
  const end = first + Math.round(duration * rate);
  if (first < 0 || end > channels[0].length) throw new Error(`Missing frames ${first}..${end}`);
  return [channels[0].subarray(first, end), channels[1].subarray(first, end)];
}

const load = measure(0.46, async ({ decks, mixer }, render, rate) => {
  const mono = track(rate, 1, [440], 'mono');
  const stereo = track(rate === 44100 ? 48000 : 44100, 1, [660]);
  const sources = [mono.getChannelData(0), stereo.getChannelData(0), stereo.getChannelData(1)];
  const { mix } = await render([
    [0, () => { mixer.setCrossfader(-1); start(decks.a, mono); }],
    [0.22, () => start(decks.a, stereo)],
  ]);
  const [left, right] = segment(mix, rate, 0.08, 0.1);
  const levels = [left, right, ...segment(mix, rate, 0.32, 0.1)].map(rms);
  // Only a song at the engine's own rate, which is what the program decodes to, can be handed over without a copy.
  const sizes = sources.map(source => source.byteLength);
  let monoError = 0;
  for (let i = 0; i < left.length; i++) monoError = Math.max(monoError, Math.abs(left[i] - right[i]));
  return {
    pass: import.meta.env.PROD && location.protocol === 'lab:' && !sizes[0] && levels.every(level => level > 0.02) && monoError < 1e-6,
    measurements: `${location.protocol} production=${import.meta.env.PROD} source bytes=${sizes} rms=${levels.map(fixed)} mono difference=${monoError}`,
  };
});

const playback = measure(3.05, async ({ decks }, render, rate) => {
  const buffer = track(rate, 4, [440]);
  addClicks(buffer.getChannelData(0), rate, 120);
  let elapsed = 0;
  let position = 0;
  const { mix } = await render([
    [0, () => start(decks.a, buffer)],
    [3, time => { elapsed = time; position = decks.a.state.position; }],
  ]);
  const drift = 1000 * Math.abs(position - elapsed);
  const hits = clicks(mix[0], rate);
  const error = spacingError(hits, rate / 2);
  return {
    pass: decks.a.state.playing && drift < 2 && hits.length === 6 && error <= 1,
    measurements: `${fixed(elapsed)} s drift=${fixed(drift)} ms clicks=${hits.length} spacing=${hits[1] - hits[0]} frames max error=${error}`,
  };
});

const sync = measure(6.25, async ({ decks }, render, rate) => {
  const master = track(rate, 7, [220], 'left');
  const follower = track(48000, 7, [330], 'right');
  addClicks(master.getChannelData(0), rate, 140);
  addClicks(follower.getChannelData(1), 48000, 150, 0.14);
  const { mix: [left, right] } = await render([[0, () => {
    start(decks.a, master, 140);
    decks.a.setMaster();
    start(decks.b, follower, 150, 0.14);
    decks.b.setSync(true);
  }]]);
  const reference = clicks(left, rate);
  const following = clicks(right, rate);
  const beats = reference.slice(2, 15);
  const differences = beats.map(hit => 1000 * Math.min(...following.map(other => Math.abs(other - hit))) / rate);
  const worst = Math.max(...differences);
  return {
    pass: decks.b.state.synced && beats.length === 13 && spacingError(reference, rate * 60 / 140) <= 1 && worst <= 1,
    measurements: `140/150 BPM clicks=${reference.length}/${following.length} after 2 beats=${fixed(differences[0])} ms +5.14 s=${fixed(differences[12])} ms max=${fixed(worst)} ms`,
  };
});

const keyLock = measure(1.2, async ({ decks }, render, rate) => {
  const { mix } = await render([[0, () => {
    start(decks.a, track(rate, 2, [440]));
    decks.a.setTempo(0.08);
    decks.a.setKeyLock(true);
  }]]);
  const frequency = pitch(segment(mix, rate, 0.15, 1)[0], rate);
  const speed = decks.a.state.speed;
  return {
    pass: decks.a.state.keyLock && Math.abs(speed - 1.08) < 0.0001 && Math.abs(frequency - 440) <= 3,
    measurements: `speed=${fixed(speed)} pitch=${fixed(frequency)} Hz`,
  };
});

const loop = measure(4.22, async ({ decks, mixer }, render, rate) => {
  // Opposite endpoints expose a hard splice. Only the first round has a marker in the source.
  const buffer = track(rate, 5, [443], 'left');
  const period = rate / 2;
  const original = slope(buffer.getChannelData(0).subarray(0, period));
  addClicks(buffer.getChannelData(1).subarray(0, period), rate, 120);
  const { mix, direct } = await render([[0, () => {
    mixer.setCrossfader(-1);
    decks.a.load(buffer, { bpm: 120, offset, downbeat: 0 });
    decks.a.loopBeats(1);
    decks.a.play();
  }]]);
  const raw = clicks(direct[1], rate);
  const hits = clicks(mix[1], rate);
  const errors = [spacingError(raw, period), spacingError(hits, period)];
  const seams = hits.slice(1).map(hit => {
    const frame = hit - Math.round(offset * rate);
    return slope(mix[0].subarray(frame - Math.round(rate * 0.002), frame + Math.round(rate * 0.012)));
  });
  const ratio = Math.max(...seams) / original;
  return {
    pass: decks.a.state.loop?.active === true && raw.length === 9 && hits.length === 9 && errors.every(error => error === 0) && rms(mix[0]) > 0.02 && ratio <= 1.5,
    measurements: `rounds=${seams.length} period=${period} frames deck/mix error=${errors} seam/slope=${fixed(ratio)}`,
  };
});

const eq = measure(0.75, async ({ decks, mixer }, render, rate) => {
  const frequencies = [60, 250, 1000, 3000, 10000];
  function set(value: number) {
    for (const band of ['low', 'mid', 'high'] as const) mixer.setEq('a', band, value);
  }
  const { mix, direct } = await render([
    [0, () => { mixer.setCrossfader(-1); start(decks.a, track(rate, 1, frequencies)); set(0); }],
    [0.32, () => set(0.5)],
  ]);
  const input = segment(direct, rate, 0.43, 0.3)[0];
  const quiet = segment(mix, rate, 0.1, 0.2);
  const flat = segment(mix, rate, 0.43, 0.3);
  const cut = db(Math.max(...quiet.map(rms)) / rms(input));
  const gains = frequencies.map(frequency => {
    const level = amplitude(input, rate, frequency);
    return Math.max(...flat.map(samples => Math.abs(db(amplitude(samples, rate, frequency) / level))));
  });
  return {
    pass: cut < -60 && gains.every(gain => gain <= 0.2),
    measurements: `cut=${fixed(cut)} dB absolute error at ${frequencies} Hz=${gains.map(fixed)} dB`,
  };
});

const blend = measure(0.85, async ({ decks, mixer }, render, rate) => {
  const frequencies = [60, 250, 1000, 3000, 10000];
  const { mix, direct } = await render([
    [0, () => {
      start(decks.a, track(rate, 1, frequencies));
      mixer.setAutoGain('a', 1);
      mixer.setBlend('a', 0, 0);
    }],
    [0.4, () => mixer.setBlend('a', 1, 0)],
  ]);
  const input = segment(direct, rate, 0.5, 0.3)[0];
  const cut = segment(mix, rate, 0.1, 0.2);
  const flat = segment(mix, rate, 0.5, 0.3);
  const bass = Math.max(...cut.map(samples => db(amplitude(samples, rate, 60) / amplitude(input, rate, 60))));
  const error = Math.max(...frequencies.flatMap(frequency => flat.map(samples =>
    Math.abs(db(amplitude(samples, rate, frequency) / amplitude(input, rate, frequency))))));
  return {
    pass: bass < -40 && error < 0.1,
    measurements: 'bass at 60 Hz=' + fixed(bass) + ' dB, worst neutral error=' + fixed(error) + ' dB',
  };
});

const echoTail = measure(1.2, async ({ decks, mixer }, render, rate) => {
  const { mix, direct } = await render([
    [0, () => {
      start(decks.a, track(rate, 2, [600]), 120);
      mixer.setCrossfader(-1);
      mixer.setBlend('a', 1, 1);
    }],
    [0.22, () => {
      mixer.setCrossfader(1);
      mixer.setBlend('a', 1, 0);
      decks.a.pause();
    }],
  ]);
  const dry = segment(mix, rate, 0.05, 0.1).map(rms);
  const gap = peak(segment(mix, rate, 0.28, 0.06));
  const first = segment(mix, rate, 0.425, 0.1).map(rms);
  const second = segment(mix, rate, 0.8, 0.1).map(rms);
  const stopped = peak(segment(direct, rate, 0.28, 0.8));
  const repeat = second.map((level, index) => level / first[index]);
  return {
    pass: stopped < 1e-5 && gap < 1e-5 && first.every((level, index) => level > 0.01 && level < dry[index]) &&
      repeat.every(ratio => Math.abs(ratio - 0.5) < 0.05),
    measurements: 'stopped peak=' + fixed(stopped) + ' gap=' + fixed(gap) + ' first rms=' + first.map(fixed) + ' feedback=' + repeat.map(fixed),
  };
});

const autoGain = measure(0.75, async ({ decks, mixer }, render, rate) => {
  const { mix } = await render([
    [0, () => {
      start(decks.a, track(rate, 1, [1000]));
      mixer.setAutoGain('a', 1);
      mixer.setTrim('a', 0.25);
    }],
    [0.3, () => mixer.setAutoGain('a', 1.75)],
  ]);
  const before = segment(mix, rate, 0.1, 0.15).map(rms);
  const ratios = segment(mix, rate, 0.45, 0.2).map((samples, index) => rms(samples) / before[index]);
  const weight = mixer.weight('a');
  return {
    pass: before.every(level => level > 0.005) && ratios.every(ratio => Math.abs(ratio - 1.75) < 0.01) && weight === 0.25,
    measurements: 'level ratio=' + ratios.map(fixed) + ' picture weight=' + fixed(weight),
  };
});

const effects = measure(16.7, async ({ decks, mixer }, render, rate) => {
  const stops: Stop[] = [[0, () => {
    start(decks.a, track(rate, 17, [430, 990, 3170]));
    mixer.setDeckFxBeats('a', 1 / 8);
  }]];
  const results: string[] = [];
  const readings: { name: string; from: number; until: number; active: number[]; times: string[] }[] = [];
  let cursor = 0.25;

  function exercise(name: string, settings: (() => void)[], off: () => void, hold: number, tail: number) {
    const active: number[] = [];
    const times: string[] = [];
    const from = cursor - 0.01;
    for (const apply of settings) {
      stops.push([cursor, () => {
        const before = performance.now();
        apply();
        times.push(fixed(performance.now() - before));
      }]);
      cursor += hold;
      active.push(cursor - 0.11);
    }
    stops.push([cursor, off]);
    cursor += tail + 0.12;
    readings.push({ name, from, until: cursor - 0.01, active, times });
  }

  for (const type of COLOR_FX) {
    exercise('colour-' + type, [
      () => { mixer.setColorFx(type); mixer.setColor('a', -1); },
      () => mixer.setColor('a', 1),
    ], () => mixer.setColor('a', 0), type === 'echo' ? 0.58 : 0.18, type === 'space' || type === 'echo' ? 2.8 : 0.04);
  }
  for (const type of BEAT_FX) {
    exercise('beat-' + type, [
      () => mixer.setDeckFx('a', type, 0.65),
    ], () => mixer.setDeckFx('a', type, 0), 0.2, type === 'reverb' ? 2.85 : type === 'echo' ? 1 : 0.04);
  }

  const { mix } = await render(stops);
  const dry = segment(mix, rate, 0.12, 0.1).map(rms);
  let pass = dry.every(level => level > 0.02);
  for (const { name, from, until, active, times } of readings) {
    const maximum = peak(segment(mix, rate, from, until - from));
    const off = segment(mix, rate, until - 0.1, 0.1);
    const difference = Math.max(...off.map((channel, index) => Math.abs(db(rms(channel) / dry[index]))));
    const ok = maximum < 4 && difference <= 0.1 && active.every(time => peak(segment(mix, rate, time, 0.1)) > 0);
    if (!ok) pass = false;
    results.push(`${name}${ok ? '' : '!'}=${times.join('/')},${fixed(maximum)},${fixed(difference)}`);
  }
  return { pass, measurements: `first ms (-1/+1 or on),peak,off error dB ${results.join(' ')}` };
});

const crossfader = measure(0.8, async (engine, render, rate) => {
  const { decks, mixer } = engine;
  const leaders: string[] = [];
  function move(value: number) {
    mixer.setCrossfader(value);
    engine.update();
    leaders.push(engine.leading ?? '-');
  }
  // A 12% advantage is reached around 0.30 on the smooth curve.
  const { mix } = await render([
    [0, () => {
      start(decks.a, track(rate, 1, [440], 'left'));
      start(decks.b, track(rate, 1, [660], 'right'));
      mixer.setCrossfader(-1);
    }],
    [0.2, () => move(-1)],
    [0.25, () => move(0)],
    [0.4, () => move(0.2)],
    [0.45, () => move(0.4)],
    [0.5, () => move(-0.2)],
    [0.55, () => move(-0.4)],
    [0.6, () => move(1)],
  ]);
  const left = segment(mix, rate, 0.1, 0.1);
  const centre = segment(mix, rate, 0.28, 0.1);
  const right = segment(mix, rate, 0.65, 0.1);
  const leak = [db(rms(left[1]) / rms(right[1])), db(rms(right[0]) / rms(left[0]))];
  const gains = [db(rms(centre[0]) / rms(left[0])), db(rms(centre[1]) / rms(right[1]))];
  return {
    pass: rms(left[0]) > 0.02 && rms(right[1]) > 0.02 && leak.every(level => level < -80) &&
      gains.every(level => Math.abs(level) < 0.01) && leaders.join('') === 'aaabbab',
    measurements: `leak at -1/+1=${leak.map(fixed)} dB centre=${gains.map(fixed)} dB leading=${leaders.join('')}`,
  };
}, [48000]);

const scratch = measure(0.72, async ({ decks }, render, rate) => {
  const stops: Stop[] = [[0, () => {
    decks.a.load(track(rate, 3, [440]), null, 1);
    decks.a.scratchStart();
  }]];
  let stopped = 0;
  for (let i = 1; i <= 30; i++) {
    stops.push([i / 60, time => {
      decks.a.scratchBy(i % 10 < 5 ? 0.012 : -0.012);
      stopped = time;
    }]);
  }
  // Hold the record still through the silence measurement.
  stops.push([0.68, () => decks.a.scratchEnd()]);
  const { mix } = await render(stops);
  const maximum = peak(mix);
  let last = -1;
  for (const channel of mix) {
    for (let i = 0; i < channel.length; i++) if (Math.abs(channel[i]) > 1e-5) last = Math.max(last, i);
  }
  const quiet = 1000 * ((last + 1) / rate - stopped);
  return {
    pass: maximum > 0.01 && Math.abs(stopped - 0.5) <= 128 / rate && quiet >= 0 && quiet <= 100,
    measurements: `30 moves in ${fixed(1000 * stopped)} ms peak=${fixed(maximum)} quiet after ${fixed(quiet)} ms`,
  };
});

/** Real ring distances, rounded pointer coordinates, and coalesced reports delivered at 60 Hz.
 * A slower or faster needle should simply transpose the recorded tone. No other signal is expected. */
const slowWheel = measure(2.18, async ({ decks }, render, rate) => {
  const tone = 440;
  const speed = 0.2;
  const radius = 70;
  const secondsPerRadian = 1.8 / (2 * Math.PI);
  const stops: Stop[] = [[0, () => {
    decks.a.load(track(rate, 3, [tone], 'left'), null, 1);
    decks.a.scratchStart();
  }]];
  let angle = 0;
  let stamp = 0;
  for (let batch = 1; batch <= 120; batch++) {
    stops.push([batch / 60, () => {
      for (let ms = Math.floor((batch - 1) * 1000 / 60) + 1; ms <= Math.floor(batch * 1000 / 60); ms++) {
        const turn = Math.min(ms, 2000 - ms) * speed / 1000 / secondsPerRadian;
        const next = Math.atan2(Math.round(radius * Math.sin(turn)), Math.round(radius * Math.cos(turn)));
        if (next === angle) continue;
        decks.a.scratchBy((next - angle) * secondsPerRadian, (ms - stamp) / 1000);
        angle = next;
        stamp = ms;
      }
    }]);
  }
  stops.push([2.14, () => decks.a.scratchEnd()]);
  const { direct } = await render(stops);
  const bands = [0, 1].map(start => {
    const samples = direct[0].subarray(Math.round((start + 0.2) * rate), Math.round((start + 0.96) * rate));
    const target = tone * speed;
    let last = -1;
    let error = 0;
    let cycles = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1] >= 0 || samples[i] < 0) continue;
      const crossing = i - samples[i] / (samples[i] - samples[i - 1]);
      if (last >= 0) {
        error += (rate / (crossing - last) / target - 1) ** 2;
        cycles++;
      }
      last = crossing;
    }
    return { pitch: pitch(samples, rate), variation: Math.sqrt(error / cycles), level: rms(samples) };
  });
  const right = rms(direct[1]);
  const rest = rms(direct[0].subarray(Math.floor(2.12 * rate)));
  return {
    pass: right === 0 && rest === 0 && bands.every(band => band.level > 0.01 &&
      Math.abs(band.pitch - tone * speed) < 2 && band.variation < 0.1),
    measurements: bands.map(band => fixed(band.pitch) + ' Hz, speed RMS error ' + fixed(band.variation * 100) + '%').join(' / ') +
      ', right=' + fixed(right) + ' stopped=' + fixed(rest),
  };
});

/** Feed the two transport gains to separate channels and check every automation sample. */
async function handoff(): Promise<Result> {
  const readings: string[] = [];
  let pass = true;
  for (const rate of [44100, 48000]) {
    for (const target of ['dj', 'player'] as const) {
      const frames = Math.round(0.04 * rate);
      const lead = 256;
      const ctx = new OfflineAudioContext(2, lead + frames + 384, rate);
      const source = ctx.createConstantSource();
      const player = ctx.createGain();
      const djInput = ctx.createGain();
      const inputs = { ctx, playerGain: player.gain, djInput };
      const channels = ctx.createChannelMerger(2);
      source.connect(player).connect(channels, 0, 0);
      source.connect(djInput).connect(channels, 0, 1);
      channels.connect(ctx.destination);
      selectInputs(inputs, target === 'dj' ? 'player' : 'dj');
      const end = scheduleHandoff(inputs, target);
      const settled = ctx.suspend((lead + frames + 128) / rate);
      source.start();
      const rendering = ctx.startRendering();
      await settled;
      // Keep both sources running through teardown. Even a single leaked sample must fail.
      selectInputs(inputs, target);
      await ctx.resume();
      const buffer = await rendering;
      const incoming = buffer.getChannelData(target === 'dj' ? 1 : 0);
      const outgoing = buffer.getChannelData(target === 'dj' ? 0 : 1);
      let error = 0;
      for (let i = 0; i < buffer.length; i++) {
        const progress = Math.max(0, Math.min(1, (i - lead) / frames));
        error = Math.max(error, Math.abs(incoming[i] - progress), Math.abs(outgoing[i] - (1 - progress)));
      }
      const step = Math.max(slope(incoming), slope(outgoing));
      if (!(Math.round(end * rate) === lead + frames && error < 1e-5 && step < 1.01 / frames)) pass = false;
      readings.push(`${rate} Hz to ${target} ${frames} frames, peak step=${step.toFixed(6)}, error=${error.toExponential(1)}`);
    }
  }
  return { pass, measurements: readings.join(' | ') };
}

// Only --live uses the device clock. A missed deadline here says nothing about offline sound.
async function live(name: 'cpu' | 'dispose'): Promise<Result> {
  const audio = new AudioEngine();
  audio.setMonitorMuted(true);
  const context = audio.ctx;
  const rate = context.sampleRate;
  const errors: string[] = [];
  try {
    await audio.outputReady;
    const running = await Promise.race([context.resume().then(() => true), wait(2000).then(() => false)]);
    if (!running) throw new ComputerBusy('audio device did not start in 2 s');
    // A newly opened Windows endpoint can change its block clock while negotiating
    // the device. Settle before attaching any source, then assert continuity for
    // every frame from the first test note through the end of the recording.
    await wait(350);
    const tap = await recorder(audio);
    const graph = watchGraph(context, audio.djInput);
    try {
      const engine = await createDjEngine(audio);
      // DjMode assigns the selected deck's clock. The bare worklet has no queue or selected deck.
      audio.setStandIn(engine.decks.a.state);
      engine.onError = message => errors.push(message);
      const timer = setInterval(() => engine.update(), 10);
      const { mixer, decks: { a: first, b: second } } = engine;
      const capture = (seconds: number, delay = 0) => tap.read(context.currentTime + delay, seconds);

      async function cpu(): Promise<Result> {
        start(first, track(rate, 10, [440], 'left'));
        start(second, track(rate, 10, [660], 'right'));
        first.setTempo(0.08);
        second.setTempo(-0.06);
        first.setKeyLock(true);
        second.setKeyLock(true);
        mixer.setCrossfader(0);
        mixer.setColorFx('echo');
        mixer.setColor('a', 0.7);
        for (const type of BEAT_FX) mixer.setDeckFx('a', type, 0.6);
        mixer.setDeckFx('b', 'reverb', 0.7);
        await capture(0.1, 0.2);
        // Render time and wall time advance together even on an idle device. Their ratio is not CPU use.
        const stats = context as AudioContext & {
          playbackStats?: { underrunEvents?: number };
          playoutStats?: { fallbackFramesEvents?: number };
        };
        const underruns = () => stats.playbackStats?.underrunEvents ?? stats.playoutStats?.fallbackFramesEvents;
        const before = underruns();
        const started = performance.now();
        const samples = await capture(5);
        const after = underruns();
        const events = after !== undefined && before !== undefined ? after - before : undefined;
        const gaps = dropouts(samples);
        if (performance.now() - started > 6200) throw new ComputerBusy(`5 s audio took ${fixed(performance.now() - started)} ms, underruns=${events ?? 'unknown'}`);
        const active = [first, second].every(deck => deck.state.playing && deck.state.keyLock && deck.state.tempo !== 0);
        return {
          pass: active && samples.every(channel => rms(channel) > 0.005) && (events === undefined || events === 0) && !gaps,
          measurements: `5 s active=${active} rms=${samples.map(channel => fixed(rms(channel))).join(',')} frames=${samples[0].length} device underruns=${events ?? 'unavailable'} silent gaps=${gaps} peak=${fixed(peak(samples))}`,
        };
      }

      async function dispose(): Promise<Result> {
        // Check for a live clock and actual messages first. A dead worklet must not pass teardown.
        start(first, track(rate, 5, [440]));
        await capture(0.1, 0.1);
        const before = graph.messages;
        const live = await capture(0.1);
        engine.update();
        const clock = audio.playing && audio.hasTrack && audio.position > 0 && audio.duration > 0;
        const received = graph.messages - before;
        const connected = graph.connections;
        clearInterval(timer);
        engine.dispose();
        const atClose = graph.messages;
        const silent = await capture(0.2, 0.04);
        engine.update();
        const extra = graph.messages - atClose;
        const restored = !audio.playing && !audio.hasTrack && audio.duration === 0 && audio.position === audio.element.currentTime;
        return {
          pass: clock && restored && received > 0 && !extra && connected > 0 && graph.connections === 0 && peak(live) > 0.005 && peak(silent) === 0,
          measurements: `messages=${received}->${extra} external edges=${connected}->${graph.connections} DJ clock=${clock} own clock=${restored} peak=${fixed(peak(live))}->${peak(silent)}`,
        };
      }

      try {
        const result = await (name === 'cpu' ? cpu() : dispose());
        if (errors.length) throw new Error(errors.join(', '));
        return result;
      } finally {
        clearInterval(timer);
        engine.dispose();
      }
    } finally {
      graph.restore();
      tap.close();
    }
  } catch (error) {
    if (error instanceof ComputerBusy && !errors.length) return { pass: false, skip: true, measurements: error.message };
    if (errors.length) throw new Error(errors.join(', '));
    throw error;
  } finally {
    await context.close();
  }
}

const sound = {
  load, playback, sync, keyLock, loop, eq, blend, echoTail, autoGain, effects, crossfader, handoff, scratch, slowWheel,
  cpu: () => live('cpu'), dispose: () => live('dispose'),
};

declare global {
  interface Window {
    __sound: typeof sound;
  }
}

if (typeof window !== 'undefined') window.__sound = sound;
