import { LIMITER_LOOKAHEAD_SECONDS, type AudioEngine } from '../audio/engine';
import { emptyDeck, type PlatterState } from './dj-core';
import { createDjMixer } from './dj-mixer';
import type { DeckAudio, DeckId, DeckState, DjDeck, DjEngine, Recycle } from './dj-types';
import type { Command, Reply, Report } from './dj-worklet';
import workletUrl from './dj-worklet.ts?worker&url';

function extrapolate(state: PlatterState, seconds: number): number {
  const position = state.position + state.speed * seconds;
  const loop = state.loop;
  if (loop?.active && state.position >= loop.start && state.position < loop.end) {
    const duration = loop.end - loop.start;
    let turns = Math.floor((position - loop.start) / duration);
    // Output latency can reach back past IN, even past several short laps.
    if (seconds < 0) {
      if (turns < 0) turns = Math.max(turns, -Math.max(0, state.loopTurns));
      if (turns > 0) turns = Math.min(turns, -Math.min(0, state.loopTurns));
    }
    return Math.max(0, Math.min(state.duration, position - duration * turns));
  }
  return Math.max(0, Math.min(state.duration, position));
}

function refresh(state: DeckState, report: PlatterState, elapsed: number, delay: number): void {
  Object.assign(state, report);
  state.position = extrapolate(report, elapsed);
  state.audiblePosition = extrapolate(report, elapsed - delay);
}

function gridBeat(state: DeckState, report: PlatterState): number | null {
  return state.playing && state.trackBpm ? (state.position - report.gridOrigin) * state.trackBpm / 60 : null;
}

function leader(previous: DeckId | null, first: number, second: number): DeckId | null {
  if (!first && !second) return null;
  if (previous === 'a' && first * 1.12 >= second) return 'a';
  if (previous === 'b' && second * 1.12 >= first) return 'b';
  return first >= second ? 'a' : 'b';
}

/** decodeAudioData normally returns the context rate. Convert foreign buffers just once, off the audio thread. */
function channel(buffer: DeckAudio, index: number, rate: number): Float32Array {
  const source = buffer.getChannelData(index);
  if (buffer.sampleRate === rate) return source;
  const ratio = buffer.sampleRate / rate;
  const result = new Float32Array(Math.round(source.length / ratio));
  for (let i = 0; i < result.length; i++) {
    const frame = i * ratio;
    const whole = Math.floor(frame);
    result[i] = source[whole] + (frame - whole) * ((source[whole + 1] ?? source[whole]) - source[whole]);
  }
  return result;
}

function makeDeck(id: DeckId, rate: number, send: (command: Command, recycle?: Recycle) => void): DjDeck {
  const state = emptyDeck();
  return {
    id, state,
    load(buffer, grid, startAt = 0, recycle) {
      const left = channel(buffer, 0, rate);
      const right = buffer.numberOfChannels > 1 ? channel(buffer, 1, rate) : left;
      send({ id, method: 'load', args: [left, right, grid, startAt] }, recycle);
    },
    unload: () => send({ id, method: 'unload', args: [] }),
    setGrid: grid => send({ id, method: 'setGrid', args: [grid] }),
    play: () => send({ id, method: 'play', args: [] }),
    pause: () => send({ id, method: 'pause', args: [] }),
    cueDown: () => send({ id, method: 'cueDown', args: [] }),
    cueUp: () => send({ id, method: 'cueUp', args: [] }),
    seek: seconds => send({ id, method: 'seek', args: [seconds] }),
    seekBy: seconds => send({ id, method: 'seekBy', args: [seconds] }),
    beatJump: beats => send({ id, method: 'beatJump', args: [beats] }),
    nudge: amount => send({ id, method: 'nudge', args: [amount] }),
    scratchStart: touch => send({ id, method: 'scratchStart', args: [touch] }),
    scratchBy: (seconds, elapsed) => send({ id, method: 'scratchBy', args: [seconds, elapsed] }),
    scratchEnd: () => send({ id, method: 'scratchEnd', args: [] }),
    setTempo: tempo => send({ id, method: 'setTempo', args: [tempo] }),
    easeTempo: (tempo, seconds) => send({ id, method: 'easeTempo', args: [tempo, seconds] }),
    setTempoRange: range => send({ id, method: 'setTempoRange', args: [range] }),
    setKeyLock: on => send({ id, method: 'setKeyLock', args: [on] }),
    setQuantize: on => send({ id, method: 'setQuantize', args: [on] }),
    setSlip: on => send({ id, method: 'setSlip', args: [on] }),
    setReverse: on => send({ id, method: 'setReverse', args: [on] }),
    setSync: (...args) => send({ id, method: 'setSync', args }),
    setMaster: () => send({ id, method: 'setMaster', args: [] }),
    loopIn: () => send({ id, method: 'loopIn', args: [] }),
    loopOut: () => send({ id, method: 'loopOut', args: [] }),
    loopBeats: beats => send({ id, method: 'loopBeats', args: [beats] }),
    loopScale: factor => send({ id, method: 'loopScale', args: [factor] }),
    loopToggle: () => send({ id, method: 'loopToggle', args: [] }),
    hotCueDown: index => send({ id, method: 'hotCueDown', args: [index] }),
    hotCueUp: index => send({ id, method: 'hotCueUp', args: [index] }),
    clearHotCue: index => send({ id, method: 'clearHotCue', args: [index] }),
    setHotCues: cues => send({ id, method: 'setHotCues', args: [cues] }),
  };
}

export interface DjPlayer extends DjEngine {
  /** Runs on the UI thread when a periodic worklet report arrives. */
  onReport: (() => void) | null;
  readonly mixer: ReturnType<typeof createDjMixer>;
  /** A copy from the audio thread after it has applied all preceding commands. */
  snapshot(): Promise<Readonly<Record<DeckId, DeckState>>>;
  dispose(): void;
}

export async function createDjEngine(audio: AudioEngine): Promise<DjPlayer> {
  const context = audio.ctx;
  await context.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(context, 'subgrid-dj', {
    numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2],
  });
  const mixer = createDjMixer(context, audio.djInput);
  node.connect(mixer.inputs.a, 0);
  node.connect(mixer.inputs.b, 1);

  const pending: (Command | 'snapshot')[] = [];
  const readers: { resolve(report: Report): void; reject(error: Error): void }[] = [];
  let ready = false;
  let disposed = false;
  let report: Report | null = null;
  let leading: DeckId | null = null;
  let endedA = 0;
  let endedB = 0;

  function fail(message: string) {
    for (const reader of readers.splice(0)) reader.reject(new Error(message));
    if (engine.onError) engine.onError(message);
    else globalThis.reportError(new Error(message));
  }

  function post(command: Command | 'snapshot') {
    if (command === 'snapshot' || command.method !== 'load') {
      node.port.postMessage(command);
      return;
    }
    const [left, right] = command.args;
    const transfers = left.buffer === right.buffer ? [left.buffer] : [left.buffer, right.buffer];
    node.port.postMessage(command, transfers);
  }

  // A burst may replace both decks before the first port reply arrives. Match
  // by transfer, never by the currently displayed row. No paths cross the port.
  const borrowers = new Map<number, Recycle>();
  let ticket = 0;
  function send(command: Command, recycle?: Recycle) {
    if (disposed) throw new Error('DJ engine closed.');
    if (recycle) {
      command.ticket = ++ticket;
      borrowers.set(ticket, recycle);
    }
    if (context.state === 'suspended' && (command.method === 'play' || command.method === 'cueDown' ||
        command.method === 'hotCueDown' || command.method === 'scratchStart')) {
      context.resume().catch(error => fail(String(error)));
    }
    if (ready) post(command);
    else pending.push(command);
  }

  const decks = { a: makeDeck('a', context.sampleRate, send), b: makeDeck('b', context.sampleRate, send) };
  const engine: DjPlayer = {
    decks, mixer, onEnded: null, onError: null, onReport: null,
    snapshot() {
      return new Promise((resolve, reject) => {
        if (disposed) return reject(new Error('DJ engine closed.'));
        readers.push({ resolve, reject });
        if (ready) post('snapshot');
        else pending.push('snapshot');
      });
    },
    get leading() { return leading; },
    update() {
      if (!report || disposed) return;
      const elapsed = context.currentTime - report.time;
      const delay = (context.outputLatency || 0) + (context.baseLatency || 0) + LIMITER_LOOKAHEAD_SECONDS;
      const first = decks.a.state;
      const second = decks.b.state;
      refresh(first, report.a, elapsed, delay);
      refresh(second, report.b, elapsed, delay);
      leading = leader(leading, first.playing && first.speed ? mixer.weight('a') : 0,
        second.playing && second.speed ? mixer.weight('b') : 0);
      const master = second.master ? 'b' : 'a';
      mixer.update(first.bpm, second.bpm, master, gridBeat(first, report.a), gridBeat(second, report.b));
      if (report.endedA !== endedA) {
        endedA = report.endedA;
        engine.onEnded?.('a');
      }
      if (report.endedB !== endedB) {
        endedB = report.endedB;
        engine.onEnded?.('b');
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      engine.onReport = null;
      borrowers.clear();
      pending.length = 0;
      for (const reader of readers.splice(0)) reader.reject(new Error('DJ engine closed.'));
      node.port.onmessage = node.onprocessorerror = null;
      node.port.postMessage(null);
      node.port.close();
      node.disconnect();
      mixer.dispose();
      audio.setStandIn(null);
    },
  };
  node.onprocessorerror = () => fail('DJ audio processor stopped.');
  node.port.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (data === 'ready') {
      ready = true;
      for (const command of pending) post(command);
      pending.length = 0;
    } else if ('error' in data) fail(data.error);
    else if ('returned' in data) {
      const recycle = borrowers.get(data.returned);
      borrowers.delete(data.returned);
      if (recycle && data.channels) {
        const channels = data.channels;
        const length = channels[0].length;
        recycle({
          sampleRate: context.sampleRate, length, duration: length / context.sampleRate,
          numberOfChannels: channels[0] === channels[1] ? 1 : 2,
          getChannelData: index => channels[index],
        });
      }
    } else if ('snapshot' in data) {
      report = data.snapshot;
      readers.shift()?.resolve(report);
    } else {
      report = data;
      engine.onReport?.();
    }
  };
  return engine;
}
