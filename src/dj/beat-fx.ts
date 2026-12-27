import { EffectPath, ramp } from './color-fx';
import type { BeatFx, FxTarget } from './dj-types';

/** Eight beats at 30 BPM fill the longest delay and roll buffers. */
export function beatSeconds(bpm: number | null, beats: number, limit = 16): number {
  return Math.min(limit, 60 * beats / (bpm && bpm > 0 ? bpm : 120));
}

/** A phaser and a flanger need their own direct sound to make the moving notches, even at full wet. */
function combMix(context: AudioContext, path: EffectPath, shifted: AudioNode): void {
  const mix = path.keep(context.createGain());
  mix.gain.value = 0.5;
  path.send.connect(mix);
  shifted.connect(mix).connect(path.wet);
}

function makeBeat(context: AudioContext, path: EffectPath, type: BeatFx,
  modulate: (input: AudioNode) => EffectPath['update']): EffectPath['update'] {
  switch (type) {
    case 'roll':
      path.send.gain.value = 1;
      return path.worklet('subgrid-roll');
    case 'echo': {
      const delay = path.keep(context.createDelay(16));
      const feedback = path.keep(context.createGain());
      feedback.gain.value = 0.55;
      path.send.connect(delay).connect(feedback).connect(delay);
      delay.connect(path.wet);
      return (seconds, now) => ramp(delay.delayTime, seconds, now);
    }
    case 'reverb': {
      // Place early reflections on a subdivision of the selected beat.
      const preDelay = path.keep(context.createDelay(4));
      path.send.connect(preDelay);
      path.room(preDelay);
      return (seconds, now) => ramp(preDelay.delayTime, seconds / 4, now);
    }
    case 'trans':
      return modulate(path.gate(true));
    case 'flanger':
    case 'phaser':
    case 'filter': {
      const motion = path.keep(context.createGain());
      if (type === 'flanger') {
        const delay = path.keep(context.createDelay(0.01));
        delay.delayTime.value = 0.0027;
        motion.gain.value = 0.0024;
        motion.connect(delay.delayTime);
        path.send.connect(delay);
        combMix(context, path, delay);
      } else if (type === 'phaser') {
        let stage: AudioNode = path.send;
        motion.gain.value = 1800;
        for (const frequency of [350, 650, 1100, 2200]) {
          const allpass = path.keep(context.createBiquadFilter());
          allpass.type = 'allpass';
          allpass.frequency.value = frequency;
          allpass.Q.value = 0.65;
          motion.connect(allpass.detune);
          stage = stage.connect(allpass);
        }
        combMix(context, path, stage);
      } else {
        const filter = path.keep(context.createBiquadFilter());
        filter.type = 'lowpass';
        filter.frequency.value = 1600;
        filter.Q.value = 4;
        motion.gain.value = 3400;
        motion.connect(filter.detune);
        path.send.connect(filter).connect(path.wet);
      }
      return modulate(motion);
    }
  }
}

function gains(context: AudioContext): Record<FxTarget, GainNode> {
  return { a: context.createGain(), b: context.createGain(), master: context.createGain() };
}

export class BeatEffects {
  readonly input: Record<FxTarget, GainNode>;
  readonly output: Record<FxTarget, GainNode>;
  private readonly dry: Record<FxTarget, GainNode>;
  private readonly bpm: Record<FxTarget, number | null> = { a: null, b: null, master: null };
  private readonly origin: Record<FxTarget, number | null> = { a: null, b: null, master: null };
  private oscillator?: OscillatorNode;
  private started = 0;
  private period = 0;
  private readonly paths = new Map<string, EffectPath>();
  private active?: EffectPath;
  private type: BeatFx = 'echo';
  private target: FxTarget = 'master';
  private beats = 1;
  private depth = 0.5;

  constructor(private readonly context: AudioContext) {
    this.input = gains(context);
    this.output = gains(context);
    this.dry = gains(context);
    for (const target of ['a', 'b', 'master'] as const) {
      this.input[target].connect(this.dry[target]).connect(this.output[target]);
      // History belongs to the original bus. Sharing a processor would feed the master back to a deck.
      this.path(target, 'roll');
    }
  }

  private path(target: FxTarget, type: BeatFx): EffectPath {
    const key = target + '-' + type;
    let path = this.paths.get(key);
    if (!path) {
      path = new EffectPath(this.context, this.input[target], this.output[target], unit =>
        makeBeat(this.context, unit, type, input => (seconds, now) => this.modulate(input, seconds, now)));
      this.paths.set(key, path);
    }
    return path;
  }

  setType(type: BeatFx): void {
    if (this.type === type) return;
    const on = !!this.active;
    this.setOn(false);
    this.type = type;
    this.setOn(on);
  }

  setTarget(target: FxTarget): void {
    if (this.target === target) return;
    const on = !!this.active;
    this.setOn(false);
    this.target = target;
    this.setOn(on);
  }

  setBeats(beats: number): void {
    const length = Math.max(1 / 8, Math.min(8, beats));
    if (length === this.beats) return;
    this.beats = length;
    this.timing();
  }

  setBpm(target: FxTarget, bpm: number | null, beat: number | null = null): void {
    const changed = this.bpm[target] !== bpm;
    this.bpm[target] = bpm;
    // Keep an absolute anchor so ON between two screen frames still lands on the grid.
    this.origin[target] = bpm && beat !== null ? this.context.currentTime - beat * 60 / bpm : null;
    if (target === this.target && (changed || this.oscillator)) this.timing();
  }

  private stopModulation(): void {
    this.oscillator?.stop();
    this.oscillator?.disconnect();
    this.oscillator = undefined;
  }

  private modulate(input: AudioNode, seconds: number, now: number): void {
    const origin = this.origin[this.target];
    const cycles = origin === null ? 0 : (now - origin) / seconds;
    const wait = (Math.ceil(cycles - 1e-10) - cycles) * seconds;
    const boundary = now + Math.max(0, wait);
    if (this.oscillator && this.period === seconds) {
      if (origin === null) {
        if (this.started <= now) return;
      } else {
        // Measure against the closest cycle, including just across a beat boundary.
        const elapsed = boundary - this.started;
        const drift = elapsed - Math.round(elapsed / seconds) * seconds;
        if (Math.abs(drift) <= 0.01) return;
      }
    }
    this.stopModulation();
    this.period = seconds;
    this.started = boundary;
    this.oscillator = this.context.createOscillator();
    this.oscillator.frequency.value = 1 / seconds;
    this.oscillator.connect(input);
    this.oscillator.start(boundary);
  }

  private timing(): void {
    const buffered = this.type === 'echo' || this.type === 'roll' || this.type === 'reverb';
    this.active?.update(beatSeconds(this.bpm[this.target], this.beats, buffered ? 16 : Infinity), this.context.currentTime);
  }

  setDepth(depth: number): void {
    this.depth = Math.max(0, Math.min(1, depth));
    if (!this.active) return;
    const now = this.context.currentTime;
    ramp(this.dry[this.target].gain, 1 - this.depth, now);
    ramp(this.active.wet.gain, this.depth, now);
  }

  setOn(on: boolean): void {
    if (on === !!this.active) return;
    if (on) {
      this.active = this.path(this.target, this.type);
      this.timing();
      if (this.type !== 'roll') ramp(this.active.send.gain, 1, this.context.currentTime);
      this.setDepth(this.depth);
    } else if (this.active) {
      this.stopModulation();
      const now = this.context.currentTime;
      ramp(this.dry[this.target].gain, 1, now);
      if (this.type === 'roll') this.active.update(0, now);
      else ramp(this.active.send.gain, 0, now);
      if (this.type !== 'echo' && this.type !== 'reverb') ramp(this.active.wet.gain, 0, now);
      this.active = undefined;
    }
  }

  dispose(): void {
    this.stopModulation();
    for (const path of this.paths.values()) path.dispose();
    for (const target of ['a', 'b', 'master'] as const) {
      this.input[target].disconnect();
      this.dry[target].disconnect();
      this.output[target].disconnect();
    }
  }
}
