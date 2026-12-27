import { EffectPath, ramp } from './color-fx';
import { ROLL_BEATS, type BeatFx } from './dj-types';

export function beatSeconds(bpm: number | null, beats: number, limit = 16): number {
  return Math.min(limit, 60 * beats / (bpm && bpm > 0 ? bpm : 120));
}

export function rollBeats(amount: number): number {
  return amount > 0 ? ROLL_BEATS[Math.ceil(Math.min(1, amount) * ROLL_BEATS.length) - 1] : 0;
}

/** Closing a send must not retune or cut off the repeats already in flight. */
export class EchoSend {
  private path?: EffectPath;
  private seconds: number;
  private feedback?: GainNode;
  private amount = 0;
  private expires = Infinity;

  constructor(private readonly context: AudioContext, private readonly input: GainNode,
    private readonly output: GainNode, private readonly blend = false) {
    this.seconds = blend ? 0.375 : 0.5;
  }

  setTime(bpm: number | null, beats: number): void {
    const seconds = beatSeconds(bpm, beats);
    const now = this.context.currentTime;
    if (now >= this.expires) this.dispose();
    if (this.amount && this.seconds !== seconds) this.path?.update(seconds, now);
    this.seconds = seconds;
  }

  setAmount(amount: number): void {
    if (amount === this.amount) return;
    const now = this.context.currentTime;
    this.amount = amount;
    if (!this.path) {
      this.path = new EffectPath(this.context, this.input, this.output, path => {
        const delay = path.keep(this.context.createDelay(16));
        const feedback = path.keep(this.context.createGain());
        delay.delayTime.value = this.seconds;
        feedback.gain.value = 0.5;
        path.send.connect(delay);
        let repeats: AudioNode = delay;
        if (this.blend) {
          const tone = path.keep(this.context.createBiquadFilter());
          tone.type = 'lowpass';
          tone.frequency.value = 5400;
          tone.Q.value = -3;
          repeats = delay.connect(tone);
        } else {
          // Repeats of the bass would pile up on the next kick.
          const tone = path.keep(this.context.createBiquadFilter());
          tone.type = 'highpass';
          tone.frequency.value = 180;
          tone.Q.value = -3;
          repeats = delay.connect(tone);
          this.feedback = feedback;
        }
        repeats.connect(feedback).connect(delay);
        repeats.connect(path.wet);
        path.wet.gain.value = this.blend ? 0.85 : 0.7;
        return (seconds, time) => ramp(delay.delayTime, seconds, time);
      });
    }
    if (amount) {
      this.path.update(this.seconds, now);
      if (this.feedback) ramp(this.feedback.gain, 0.35 + 0.25 * amount, now);
    }
    ramp(this.path.send.gain, amount, now);
    // After eighteen passes even the strongest feedback has fallen by 80 dB.
    this.expires = amount ? Infinity : now + 0.01 + 18 * this.seconds;
  }

  dispose(): void {
    this.path?.dispose();
    this.path = undefined;
    this.feedback = undefined;
    this.expires = Infinity;
  }
}

export class BeatEffects {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly rollDry: GainNode;
  private readonly rolled: GainNode;
  private readonly roll: EffectPath;
  private readonly flangeDry: GainNode;
  private readonly processed: GainNode;
  private readonly dry: GainNode;
  private readonly echo: EchoSend;
  private echoed = 0;
  private roomed = 0;
  private reverb?: EffectPath;
  private flanger?: EffectPath;
  private roomEnd = Infinity;
  private flangeEnd = Infinity;
  private bpm: number | null = null;
  private origin: number | null = null;
  private beats = 1;
  private length = 0;
  private oscillator?: OscillatorNode;
  private depth?: GainNode;
  private period = 0;
  private started = 0;

  constructor(private readonly context: AudioContext) {
    this.input = context.createGain();
    this.output = context.createGain();
    this.rollDry = context.createGain();
    this.input.connect(this.rollDry);
    this.rolled = context.createGain();
    this.rollDry.connect(this.rolled);
    this.flangeDry = context.createGain();
    this.rolled.connect(this.flangeDry);
    this.processed = context.createGain();
    this.flangeDry.connect(this.processed);
    this.dry = context.createGain();
    this.processed.connect(this.dry).connect(this.output);
    // Only the history recorder needs live input before the first knob movement.
    this.roll = new EffectPath(context, this.input, this.rolled, path => path.worklet('subgrid-roll'));
    this.roll.send.gain.value = 1;
    this.echo = new EchoSend(context, this.processed, this.output);
  }

  setAmount(type: BeatFx, value: number): void {
    const amount = Math.max(0, Math.min(1, value));
    const now = this.context.currentTime;
    switch (type) {
      case 'echo':
        this.echo.setAmount(amount);
        this.echoed = amount;
        this.duck(now);
        break;
      case 'reverb':
        if (!amount && !this.reverb) return;
        this.reverb ??= new EffectPath(this.context, this.processed, this.output, path => {
          path.room(path.send);
          path.wet.gain.value = 0.9;
          return (level, time) => ramp(path.send.gain, level, time);
        });
        this.reverb.update(amount, now);
        this.roomEnd = amount ? Infinity : now + 2.72;
        this.roomed = amount;
        this.duck(now);
        break;
      case 'roll': {
        const length = rollBeats(amount);
        if (this.length === length) return;
        this.length = length;
        this.roll.update(beatSeconds(this.bpm, length), now);
        ramp(this.rollDry.gain, length ? 0 : 1, now);
        ramp(this.roll.wet.gain, length ? 1 : 0, now);
        break;
      }
      case 'flanger':
        if (!amount && !this.flanger) return;
        this.flanger ??= new EffectPath(this.context, this.rolled, this.processed, path => {
          const delay = path.keep(this.context.createDelay(0.01));
          delay.delayTime.value = 0.0027;
          path.send.gain.value = 1;
          path.send.connect(delay).connect(path.wet);
          return (seconds, time) => this.modulate(delay, seconds, time);
        });
        if (amount) this.flanger.update(beatSeconds(this.bpm, this.beats, Infinity), now);
        else this.stopModulation();
        this.flangeEnd = amount ? Infinity : now + 0.01;
        // Equal direct and delayed levels give the deepest moving notch.
        ramp(this.flangeDry.gain, 1 - amount / 2, now);
        ramp(this.flanger.wet.gain, amount / 2, now);
    }
  }

  /** Make room for the tails, so that a turned up knob does not only get louder. */
  private duck(now: number): void {
    ramp(this.dry.gain, 1 - 0.2 * this.echoed - 0.3 * this.roomed, now);
  }

  setBeats(beats: number): void {
    this.beats = Math.max(1 / 8, Math.min(8, beats));
    this.timing();
  }

  setBpm(bpm: number | null, beat: number | null = null): void {
    const now = this.context.currentTime;
    if (this.bpm !== bpm && this.length) this.roll.update(beatSeconds(bpm, this.length), now);
    this.bpm = bpm;
    this.origin = bpm && beat !== null ? now - beat * 60 / bpm : null;
    if (this.reverb && now >= this.roomEnd) {
      this.reverb.dispose();
      this.reverb = undefined;
    }
    if (this.flanger && now >= this.flangeEnd) {
      this.flanger.dispose();
      this.flanger = undefined;
    }
    this.timing();
  }

  private timing(): void {
    this.echo.setTime(this.bpm, this.beats);
    if (this.oscillator) this.flanger?.update(beatSeconds(this.bpm, this.beats, Infinity), this.context.currentTime);
  }

  private stopModulation(): void {
    if (!this.oscillator || !this.depth) return;
    const now = this.context.currentTime;
    ramp(this.depth.gain, 0, now);
    this.oscillator.stop(now + 0.006);
    this.oscillator = this.depth = undefined;
  }

  private modulate(delay: DelayNode, seconds: number, now: number): void {
    const cycles = this.origin === null ? 0 : (now - this.origin) / seconds;
    const boundary = now + Math.max(0, Math.ceil(cycles - 1e-10) - cycles) * seconds;
    if (this.oscillator && this.period === seconds) {
      const elapsed = boundary - this.started;
      const drift = elapsed - Math.round(elapsed / seconds) * seconds;
      if (this.origin === null ? this.started <= now : Math.abs(drift) <= 0.01) return;
    }
    this.stopModulation();
    this.period = seconds;
    this.started = boundary;
    const oscillator = this.oscillator = this.context.createOscillator();
    const depth = this.depth = this.context.createGain();
    oscillator.frequency.value = 1 / seconds;
    depth.gain.value = 0.0024;
    oscillator.connect(depth).connect(delay.delayTime);
    oscillator.onended = () => { oscillator.disconnect(); depth.disconnect(); };
    oscillator.start(boundary);
  }

  dispose(): void {
    this.stopModulation();
    this.roll.dispose();
    this.flanger?.dispose();
    this.reverb?.dispose();
    this.echo.dispose();
    this.input.disconnect();
    this.rolled.disconnect();
    this.processed.disconnect();
    this.dry.disconnect();
    this.output.disconnect();
  }
}
