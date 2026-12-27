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
}[Method];

export interface Report {
  time: number;
  a: PlatterState;
  b: PlatterState;
  endedA: number;
  endedB: number;
}

export type Reply = Report | { snapshot: Report } | 'ready' | { error: string };

class DeckProcessor extends AudioWorkletProcessor {
  private readonly core = new DjCore(sampleRate);
  private readonly report: Report = {
    time: 0, a: this.core.decks.a.state, b: this.core.decks.b.state, endedA: 0, endedB: 0,
  };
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
      Reflect.apply(deck[data.method], deck, data.args);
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
