/** Always keep the lead-in to the button press. Recording only after ON would miss the hit. */
export class Roll {
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private readonly frozenLeft: Float32Array;
  private readonly frozenRight: Float32Array;
  private readonly fade: number;
  private head = 0;
  private end = 0;
  private live = 0;
  private length = 0;
  private remaining = 0;
  private releasing = 0;
  private quiet = Infinity;
  private armed = 0;
  private captured = 0;

  constructor(private readonly rate: number) {
    this.fade = Math.ceil(rate * 0.004);
    // Leave room for the splice before the slice.
    this.left = new Float32Array(Math.ceil(rate * 16) + this.fade);
    this.right = new Float32Array(this.left.length);
    this.frozenLeft = new Float32Array(this.left.length);
    this.frozenRight = new Float32Array(this.left.length);
  }

  setPeriod(seconds: number): void {
    if (!seconds) {
      this.armed = 0;
      if (this.length) this.releasing = 2 * this.fade;
      return;
    }
    const length = Math.max(1, Math.round(this.rate * Math.min(16, seconds)));
    if (!this.length || this.releasing) {
      // When engaged before the first note, looping the preceding silence would
      // mute the deck indefinitely. Monitor the first slice while recording it.
      if (this.armed || this.quiet >= length) {
        if (!this.armed) this.captured = 0;
        this.armed = length;
        this.length = this.releasing = 0;
        return;
      }
      this.end = this.head;
      this.live = this.left.length;
      this.releasing = 0;
      this.remaining = length;
    }
    // Finish the current pass before changing the loop point. The capture stays frozen.
    this.length = length;
  }

  process(input: Float32Array[], output: Float32Array[]): void {
    const capacity = this.left.length;
    const fade = Math.min(this.fade, (this.length || this.armed) >> 1);
    for (let i = 0; i < output[0].length; i++) {
      // Keep recording for a retrigger. Preserve only the frame about to be overwritten,
      // so even the longest capture costs one stereo copy per frame.
      if (this.length && this.live) {
        this.frozenLeft[this.head] = this.left[this.head];
        this.frozenRight[this.head] = this.right[this.head];
        this.live--;
      }
      const a = this.left[this.head] = input[0]?.[i] ?? 0;
      const b = this.right[this.head] = input[1]?.[i] ?? a;
      this.quiet = Math.abs(a) > 1e-6 || Math.abs(b) > 1e-6 ? 0 : this.quiet + 1;
      if (++this.head === capacity) this.head = 0;
      if (this.armed) {
        output[0][i] = a;
        output[1][i] = b;
        if ((this.captured || !this.quiet) && ++this.captured >= this.armed) {
          this.end = this.head;
          this.live = capacity;
          this.length = this.remaining = this.armed;
          this.armed = 0;
        }
        continue;
      }
      // The worklet supplies zeroed outputs. No need to write silence while recording.
      if (!this.length) continue;
      let read = this.end - this.remaining;
      if (read < 0) read += capacity;
      let left = this.remaining <= this.live ? this.left[read] : this.frozenLeft[read];
      let right = this.remaining <= this.live ? this.right[read] : this.frozenRight[read];
      if (this.remaining <= fade) {
        // Use the audio just before the start, keeping every pass the full beat length.
        let lead = read - this.length;
        if (lead < 0) lead += capacity;
        const mix = 1 - (this.remaining - 1) / fade;
        const live = this.remaining + this.length <= this.live;
        left += ((live ? this.left[lead] : this.frozenLeft[lead]) - left) * mix;
        right += ((live ? this.right[lead] : this.frozenRight[lead]) - right) * mix;
      }
      output[0][i] = left;
      output[1][i] = right;
      if (--this.remaining === 0) this.remaining = this.length;
      if (this.releasing && --this.releasing === 0) this.length = 0;
    }
  }
}

export class Crush {
  private levels = 32768;
  private hold = 1;
  private remaining = 0;
  private left = 0;
  private right = 0;

  setAmount(value: number): void {
    // Left favours longer holds, right favours grainier steps.
    const depth = Math.abs(value);
    this.hold = 1 + Math.round(depth * depth * (value < 0 ? 47 : 7));
    this.levels = 2 ** Math.round(15 - depth * (value < 0 ? 9 : 12));
  }

  process(input: Float32Array[], output: Float32Array[]): void {
    for (let i = 0; i < output[0].length; i++) {
      if (!this.remaining) {
        const left = input[0]?.[i] ?? 0;
        const right = input[1]?.[i] ?? left;
        this.left = Math.round(left * this.levels) / this.levels;
        this.right = Math.round(right * this.levels) / this.levels;
        this.remaining = this.hold;
      }
      this.remaining--;
      output[0][i] = this.left;
      output[1][i] = this.right;
    }
  }
}

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

/** Registered in the same module as the deck player. Neither processor allocates while rendering. */
export function registerEffects(): void {
  registerProcessor('subgrid-roll', class extends AudioWorkletProcessor {
    private readonly roll = new Roll(sampleRate);
    private running = true;

    constructor() {
      super();
      this.port.onmessage = event => {
        if (event.data === null) this.running = false;
        else this.roll.setPeriod(event.data);
      };
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      this.roll.process(inputs[0], outputs[0]);
      return this.running;
    }
  });

  registerProcessor('subgrid-crush', class extends AudioWorkletProcessor {
    private readonly crush = new Crush();
    private running = true;

    constructor() {
      super();
      this.port.onmessage = event => {
        if (event.data === null) this.running = false;
        else this.crush.setAmount(event.data);
      };
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      this.crush.process(inputs[0], outputs[0]);
      return this.running;
    }
  });
}
