import { DjCore, type PlatterState, type Stereo } from './dj-core';
import type { DeckId, DjDeck } from './dj-types';
import { registerEffects } from './fx-worklet';

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

type Method = Exclude<keyof DjDeck, 'id' | 'state'>;
type Player = DjCore['decks']['a'];
export type Command = {
  [Name in Method]: { id: DeckId; method: Name; args: Parameters<Player[Name]> };
}[Method] & { ticket?: number };

export interface Report {
  time: number;
  a: PlatterState;
  b: PlatterState;
  endedA: number;
  endedB: number;
}

type Released = { returned: number; channels?: Stereo };
export type Reply = Report | Released | { snapshot: Report } | 'ready' | { error: string };

class DeckProcessor extends AudioWorkletProcessor {
  private readonly core = new DjCore(sampleRate);
  private readonly report: Report = {
    time: 0, a: this.core.decks.a.state, b: this.core.decks.b.state, endedA: 0, endedB: 0,
  };
  // References only. No audio is copied and no extra work is done in process().
  private readonly inventory: Partial<Record<DeckId, Required<Released>>> = {};
  private running = true;
  private elapsed = 0;

  constructor() {
    super();
    this.core.onError = error => this.port.postMessage({ error });
    this.port.onmessage = ({ data }: MessageEvent<Command | 'snapshot' | null>) => {
      if (!data) {
        this.running = false;
        return;
      }
      if (data === 'snapshot') {
        // Port messages are ordered. A 60 Hz report could still describe the previous track or cue.
        this.report.time = currentTime;
        this.port.postMessage({ snapshot: this.report });
        return;
      }
      const deck = this.core.decks[data.id];
      const before = deck.state.loadId;
      Reflect.apply(deck[data.method], deck, data.args);
      if (data.method !== 'load' && data.method !== 'unload') return;
      if (data.method === 'load' && deck.state.loadId === before) {
        // Invalid buffers leave the current reader untouched.
        if (data.ticket) this.port.postMessage({ returned: data.ticket });
        return;
      }
      const previous = this.inventory[data.id];
      this.inventory[data.id] = data.method === 'load' && data.ticket
        ? { returned: data.ticket, channels: [data.args[0], data.args[1]] } : undefined;
      if (previous) {
        // The old reader has stopped. Only now can we detach its arrays.
        // Mono shares one ArrayBuffer.
        const [left, right] = previous.channels;
        this.port.postMessage(previous, left === right || left.buffer === right.buffer
          ? [left.buffer] : [left.buffer, right.buffer]);
      }
    };
    this.port.postMessage('ready');
  }

  process(_inputs: Float32Array[][], outputs: Stereo[]): boolean {
    if (!this.running) return false;
    const frames = outputs[0][0].length;
    this.core.render(outputs[0], outputs[1], frames);
    this.elapsed += frames * 60;
    if (this.elapsed >= sampleRate) {
      this.elapsed -= sampleRate;
      // currentTime denotes the start of this block. The heads have already advanced.
      this.report.time = currentTime + frames / sampleRate;
      this.report.endedA = this.core.decks.a.ended;
      this.report.endedB = this.core.decks.b.ended;
      this.port.postMessage(this.report);
    }
    return true;
  }
}

registerEffects();
registerProcessor('subgrid-dj', DeckProcessor);
