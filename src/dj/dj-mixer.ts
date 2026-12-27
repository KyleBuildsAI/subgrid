import type { EqBand } from '../audio/engine';
import { BeatEffects, EchoSend } from './beat-fx';
import { ColorEffects, ramp } from './color-fx';
import type { DeckId, DjMixer, FaderCurve } from './dj-types';

export interface DjMixerGraph extends DjMixer {
  readonly inputs: Record<DeckId, GainNode>;
  weight(id: DeckId): number;
  update(bpmA: number | null, bpmB: number | null, master: DeckId, beatA?: number | null, beatB?: number | null): void;
  dispose(): void;
}

function unit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function knobGain(value: number, boostDb: number): number {
  const position = unit(value) * 2;
  return position <= 1 ? position * position : 10 ** ((position - 1) * boostDb / 20);
}

export function trimGain(value: number): number {
  return knobGain(value, 12);
}

export function crossfaderGain(id: DeckId, position: number, curve: FaderCurve): number {
  const towardDeck = id === 'a' ? -position : position;
  if (curve === 'sharp') return unit(10 + 10 * towardDeck);
  return towardDeck <= -1 ? 0 : Math.cos(Math.min(0, towardDeck) * Math.PI / 2);
}

/**
 * Eighth-order Linkwitz-Riley crossovers. Each side uses the same fourth-order
 * Butterworth twice. Both sides have the same phase and sum to unity. The bass
 * needs the phase shift of the second split too, or it cancels some of the mids.
 */
function equalizer(context: AudioContext, input: GainNode, output: GainNode, low: GainNode): Record<EqBand, GainNode> {
  const bass = 250;
  const treble = 3000;
  const poles = [1 / (2 * Math.cos(Math.PI / 8)), 1 / (2 * Math.cos(3 * Math.PI / 8))];

  function filter(source: AudioNode, frequency: number, type: 'lowpass' | 'highpass' | 'allpass'): AudioNode {
    const passes = type === 'allpass' ? 1 : 2;
    for (let i = 0; i < passes; i++) {
      for (const quality of poles) {
        const stage = context.createBiquadFilter();
        stage.type = type;
        stage.frequency.value = frequency;
        // Web Audio uses dB for Q only on low-pass and high-pass filters.
        stage.Q.value = type === 'allpass' ? quality : 20 * Math.log10(quality);
        source = source.connect(stage);
      }
    }
    return source;
  }

  function band(source: AudioNode, destination = output): GainNode {
    const level = context.createGain();
    source.connect(level).connect(destination);
    return level;
  }

  low.connect(output);
  const upper = filter(input, bass, 'highpass');
  return {
    low: band(filter(filter(input, bass, 'lowpass'), treble, 'allpass'), low),
    mid: band(filter(upper, treble, 'lowpass')),
    high: band(filter(upper, treble, 'highpass')),
  };
}

/** A single analyser downmixes to mono. A wide signal can disappear from the meter that way. */
function meter(context: AudioContext, source: GainNode): () => number {
  const splitter = source.connect(context.createChannelSplitter(2));
  const channels = [context.createAnalyser(), context.createAnalyser()];
  const samples = new Float32Array(context.sampleRate > 48000 ? 2048 : 1024);
  for (let i = 0; i < channels.length; i++) {
    channels[i].fftSize = samples.length;
    splitter.connect(channels[i], i);
  }
  return () => {
    let peak = 0;
    for (let i = 0; i < channels.length; i++) {
      channels[i].getFloatTimeDomainData(samples);
      for (let j = 0; j < samples.length; j++) peak = Math.max(peak, Math.abs(samples[j]));
    }
    return Math.min(1, peak);
  };
}

type Tap = DeckId | 'master';

function headphones(context: AudioContext, taps: Record<Tap, GainNode>) {
  const cued = { a: false, b: false };
  let mix = 0.5;
  let volume = 0.5;
  let request = 0;
  let active: {
    audio: HTMLAudioElement;
    sink: MediaStreamAudioDestinationNode;
    paths: Record<Tap, GainNode>;
    level: GainNode;
  } | null = null;

  function adjust() {
    if (!active) return;
    const now = context.currentTime;
    ramp(active.paths.a.gain, cued.a ? 1 - mix : 0, now);
    ramp(active.paths.b.gain, cued.b ? 1 - mix : 0, now);
    ramp(active.paths.master.gain, mix, now);
    ramp(active.level.gain, volume * volume, now);
  }

  function close() {
    request++;
    if (!active) return;
    const { audio, sink, paths, level } = active;
    active = null;
    audio.pause();
    audio.srcObject = null;
    for (const track of sink.stream.getTracks()) track.stop();
    taps.a.disconnect(paths.a);
    taps.b.disconnect(paths.b);
    taps.master.disconnect(paths.master);
    level.disconnect();
  }

  async function setPhonesDevice(deviceId: string | null) {
    close();
    if (deviceId === null) return;
    const selected = request;
    const audio = new Audio();
    // Never let the cue fall back to the default speakers while the sink is opening.
    await audio.setSinkId(deviceId);
    if (selected !== request) return;
    const sink = context.createMediaStreamDestination();
    const level = context.createGain();
    level.gain.value = 0;
    level.connect(sink);
    function path(tap: GainNode): GainNode {
      const send = context.createGain();
      send.gain.value = 0;
      tap.connect(send).connect(level);
      return send;
    }
    const paths = { a: path(taps.a), b: path(taps.b), master: path(taps.master) };
    active = { audio, sink, paths, level };
    try {
      adjust();
      audio.srcObject = sink.stream;
      await audio.play();
    } catch (error) {
      if (selected === request) close();
      throw error;
    }
  }

  return {
    setPhonesDevice, close,
    setCue(id: DeckId, on: boolean) { cued[id] = on; adjust(); },
    setPhonesMix(value: number) { mix = unit(value); adjust(); },
    setPhonesLevel(value: number) { volume = unit(value); adjust(); },
  };
}

export function createDjMixer(context: AudioContext, destination: GainNode): DjMixerGraph {
  const master = context.createGain();
  let crossfader = 0;
  let curve: FaderCurve = 'smooth';

  function channel(id: DeckId) {
    const input = context.createGain();
    const trim = context.createGain();
    input.connect(trim);
    const low = context.createGain();
    const color = new ColorEffects(context);
    const eq = equalizer(context, trim, color.input, low);
    const beat = new BeatEffects(context);
    const fader = context.createGain();
    const cross = context.createGain();
    cross.gain.value = crossfaderGain(id, crossfader, curve);
    color.output.connect(beat.input);
    beat.output.connect(fader).connect(cross).connect(master);
    // Take the last repeats past both faders, even after the platter stops.
    const echo = new EchoSend(context, cross, master, true);
    return { input, trim, low, color, eq, beat, echo, fader, cross, trimGain: 1, faderGain: 1, level: meter(context, beat.output) };
  }

  const channels = { a: channel('a'), b: channel('b') };
  const phones = headphones(context, { a: channels.a.beat.output, b: channels.b.beat.output, master });
  master.connect(destination);
  const masterLevel = meter(context, master);

  function adjustCrossfader() {
    const now = context.currentTime;
    ramp(channels.a.cross.gain, crossfaderGain('a', crossfader, curve), now);
    ramp(channels.b.cross.gain, crossfaderGain('b', crossfader, curve), now);
  }

  return {
    inputs: { a: channels.a.input, b: channels.b.input },
    setTrim(id, value) {
      const deck = channels[id];
      deck.trimGain = trimGain(value);
      ramp(deck.trim.gain, deck.trimGain, context.currentTime);
    },
    setEq(id, band, value) { ramp(channels[id].eq[band].gain, knobGain(value, 6), context.currentTime); },
    setColor(id, value) { channels[id].color.setValue(value); },
    setColorFx(type) {
      channels.a.color.setType(type);
      channels.b.color.setType(type);
    },
    setFader(id, value) {
      const deck = channels[id];
      deck.faderGain = unit(value) ** 2;
      ramp(deck.fader.gain, deck.faderGain, context.currentTime);
    },
    setCrossfader(value) { crossfader = value; adjustCrossfader(); },
    setCrossfaderCurve(value) { curve = value; adjustCrossfader(); },
    setDeckFx(id, type, amount) { channels[id].beat.setAmount(type, amount); },
    setDeckFxBeats(id, beats) { channels[id].beat.setBeats(beats); },
    setAutoGain(id, gain) { ramp(channels[id].input.gain, gain, context.currentTime, 0.03); },
    setBlend(id, low, echo) {
      ramp(channels[id].low.gain, unit(low), context.currentTime);
      channels[id].echo.setAmount(unit(echo));
    },
    setCue: phones.setCue,
    setPhonesMix: phones.setPhonesMix,
    setPhonesLevel: phones.setPhonesLevel,
    setPhonesDevice: phones.setPhonesDevice,
    level(id) { return channels[id].level(); },
    masterLevel,
    weight(id) {
      const deck = channels[id];
      return deck.trimGain * deck.faderGain * crossfaderGain(id, crossfader, curve);
    },
    update(bpmA, bpmB, _master, beatA, beatB) {
      channels.a.beat.setBpm(bpmA, beatA);
      channels.b.beat.setBpm(bpmB, beatB);
      channels.a.echo.setTime(bpmA, 0.75);
      channels.b.echo.setTime(bpmB, 0.75);
    },
    dispose() {
      phones.close();
      for (const deck of Object.values(channels)) {
        deck.input.disconnect();
        deck.color.dispose();
        deck.beat.dispose();
        deck.echo.dispose();
        deck.cross.disconnect();
      }
      master.disconnect();
    },
  };
}
