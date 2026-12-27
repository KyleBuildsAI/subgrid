import type { GridOverride } from '../audio/features';
import { HOT_CUES, TEMPO_RANGES, type DeckId, type DeckState, type DjDeck, type TempoRange, type Touch } from './dj-types';
import { Hand } from './hand';
import { Resampler } from './resample';
import { TimeStretch } from './time-stretch';

export type Stereo = [Float32Array, Float32Array];

/** Extra clock data carried in the worklet report. */
export interface PlatterState extends DeckState {
  gridOrigin: number;
  loopTurns: number;
}

export function emptyDeck(): PlatterState {
  return {
    gridOrigin: 0, loopTurns: 0,
    loaded: false, loadId: 0, duration: 0, position: 0, audiblePosition: 0,
    playing: false, previewing: false, scratching: false, pushing: false, speed: 0,
    tempo: 0, tempoRange: 0.1, trackBpm: null, bpm: null, keyLock: false,
    quantize: false, slip: false, reverse: false, synced: false, master: false,
    cue: 0, hotCues: Array(HOT_CUES).fill(null), loop: null,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function smooth(fraction: number): number {
  return fraction * fraction * (3 - 2 * fraction);
}

const SILENCE = new Float32Array(1);
/** Tempo and sync are settled once per this many frames. */
const BLOCK = 128;

/** All motion is in source frames. Only the public clock, grid and cue points use seconds. */
class Platter implements Omit<DjDeck, 'load'> {
  readonly state = emptyDeck();
  ended = 0;
  private left: Float32Array = SILENCE;
  private right: Float32Array = SILENCE;
  private head = 0;
  private grid: GridOverride | null = null;
  private beat = 0;
  private loopStart = 0;
  private loopEnd = 0;
  private pendingIn: number | null = null;
  private previewPad = -1;
  private heldPad = -1;
  private slipHead: number | null = null;

  private drive = 1;
  private target = 1;
  private ramp = 0;
  private bend = 0;
  private waitingForPlay = false;
  private keepPhase = false;
  private phaseOffset = 0;
  private ratio = 1;
  private correction = 0;
  private gradualSync = false;
  private initialCuePending = false;

  private readonly ring: Hand;
  private readonly lip: Hand;
  private ringSpeed = 0;
  private brake = 0;
  private brakeSpeed = 0;
  private readonly brakeFrames: number;
  private push = 0;
  private readonly pushRate: number;
  private release = 0;
  private readonly releaseFrames: number;

  private readonly stretch: TimeStretch;
  private readonly reader = new Resampler();
  private lockMix = 0;
  private readonly tail: Stereo;
  private fade = 0;
  private readonly fadeFrames: number;
  private readonly rampFrames: number;
  private easing: { tempo: number; step: number } | null = null;

  constructor(readonly id: DeckId, private readonly rate: number, private readonly core: DjCore) {
    this.fadeFrames = Math.round(rate * 0.004);
    this.tail = [new Float32Array(this.fadeFrames), new Float32Array(this.fadeFrames)];
    this.rampFrames = Math.round(rate * 0.01);
    this.ring = new Hand(rate);
    this.lip = new Hand(rate);
    this.pushRate = 1 - Math.exp(-1 / (rate * 0.06));
    this.brakeFrames = Math.round(rate * 0.025);
    this.releaseFrames = Math.round(rate * 0.09);
    this.stretch = new TimeStretch(rate);
  }

  private get other(): Platter {
    return this.core.decks[this.id === 'a' ? 'b' : 'a'];
  }

  load(left: Float32Array, right: Float32Array, grid: GridOverride | null, startAt = 0): void {
    if (!left.length || right.length !== left.length) {
      this.core.onError?.('Expected two channels of equal, nonzero length.');
      return;
    }
    this.reset();
    // A join from the old record must not play over a newly loaded track.
    this.fade = 0;
    this.left = left;
    this.right = right;
    this.state.loaded = true;
    this.state.loadId++;
    this.initialCuePending = true;
    this.state.duration = left.length / this.rate;
    this.move(startAt * this.rate);
    this.setGrid(grid);
    if (!this.other.state.master) this.setMaster();
  }

  unload(): void {
    this.reset();
    if (this.other.state.loaded) this.other.setMaster();
  }

  private reset(): void {
    this.pause();
    this.setSync(false);
    this.other.waitingForPlay = false;
    const { loadId, tempo, tempoRange, keyLock, quantize } = this.state;
    Object.assign(this.state, emptyDeck(), { loadId, tempo, tempoRange, keyLock, quantize });
    this.left = this.right = SILENCE;
    this.head = this.beat = this.bend = this.ramp = this.release = 0;
    this.loopStart = this.loopEnd = 0;
    this.drive = this.target = 1 + tempo;
    this.grid = this.pendingIn = this.slipHead = this.easing = null;
    this.previewPad = this.heldPad = -1;
  }

  private move(frame: number): void {
    this.head = clamp(frame, 0, this.left.length);
    this.state.position = this.state.audiblePosition = this.head / this.rate;
  }

  private get origin(): number {
    return (this.grid?.offset ?? 0) * this.rate;
  }

  private get beats(): number {
    return (this.head - this.origin) / this.beat;
  }

  setGrid(grid: GridOverride | null): void {
    this.grid = grid && grid.bpm > 0 && Number.isFinite(grid.bpm) ? grid : null;
    this.beat = this.grid ? this.rate * 60 / this.grid.bpm : 0;
    this.state.trackBpm = this.grid?.bpm ?? null;
    this.state.gridOrigin = this.grid ? this.grid.offset + this.grid.downbeat * this.beat / this.rate : 0;
    this.updateBpm();
    if (this.beat && this.initialCuePending) {
      this.initialCuePending = false;
      this.state.cue = clamp(this.origin - Math.floor(this.origin / this.beat) * this.beat, 0, this.left.length) / this.rate;
    }
    if (!this.grid) {
      this.setSync(false);
      this.other.setSync(false);
    }
  }

  private point(division = 1): number {
    if (!this.beat || !this.state.quantize) return this.head;
    return clamp(this.origin + Math.round(this.beats / division) * division * this.beat, 0, this.left.length);
  }

  private jump(frame: number): void {
    this.join();
    this.move(frame);
    this.state.loopTurns = 0;
    if (this.state.loop?.active && (this.head < this.loopStart || this.head >= this.loopEnd)) this.state.loop.active = false;
    if (!this.slipping) this.slipHead = null;
    this.resetHands();
  }

  seek(seconds: number): void {
    if (!this.state.loaded) return;
    let frame = seconds * this.rate;
    if (this.state.playing && this.state.quantize && this.beat) {
      const beat = Math.round((frame - this.origin) / this.beat);
      // A fractional speed can leave the head a rounding error short of a beat.
      const phase = this.beats - Math.floor(this.beats);
      frame = this.origin + (beat + ((1 - phase) * this.beat < 0.5 ? 0 : phase)) * this.beat;
    }
    this.jump(frame);
  }

  seekBy(seconds: number): void {
    if (this.state.loaded) this.jump(this.head + seconds * this.rate);
  }

  beatJump(beats: number): void {
    if (this.beat) this.jump(this.head + beats * this.beat);
  }

  play(): void {
    this.start(false);
  }

  private start(preview: boolean): void {
    const state = this.state;
    if (!state.loaded) return;
    state.previewing = preview;
    if (state.playing) return;
    if (!this.other.state.playing && !state.master) this.setMaster();
    if (this.head >= this.left.length && !state.reverse) this.move(0);
    if (!preview && state.synced && state.quantize && this.other.canLeadPhase) {
      const barError = this.phaseError(4);
      let frame = this.head + barError * this.beat;
      if (frame < 0) frame += 4 * this.beat;
      this.move(frame);
    }
    this.join();
    state.playing = true;
    this.drive = this.target = this.baseSpeed;
    this.ramp = this.release = 0;
    state.speed = state.scratching ? 0 : state.reverse ? -this.drive : this.drive;
    this.beginSlip();
    if (this.other.waitingForPlay) this.other.setSync(true);
  }

  private resetHands(): void {
    this.ring.reset();
    this.lip.reset();
    this.ringSpeed = this.brake = this.push = 0;
  }

  pause(): void {
    if (this.state.playing || this.state.scratching || this.pushing || this.release || this.ring.moving) this.join();
    this.waitingForPlay = false;
    this.state.playing = this.state.previewing = this.state.scratching = this.state.pushing = false;
    this.resetHands();
    this.state.speed = this.release = 0;
    this.heldPad = -1;
    this.slipHead = null;
    if (this.state.master && this.other.state.playing) this.other.setMaster();
  }

  cueDown(): void {
    if (!this.state.loaded) return;
    this.initialCuePending = false;
    if (this.state.playing) {
      this.pause();
      this.jump(this.state.cue * this.rate);
    } else if (Math.abs(this.head - this.state.cue * this.rate) < 0.5) {
      this.preview(-1);
    } else {
      this.state.cue = this.point() / this.rate;
      this.jump(this.state.cue * this.rate);
    }
  }

  private preview(index: number): void {
    this.previewPad = index;
    this.start(true);
  }

  cueUp(): void {
    if (this.state.previewing && this.previewPad === -1) this.cueDown();
  }

  hotCueDown(index: number): void {
    if (!this.state.loaded || index < 0 || index >= HOT_CUES) return;
    const stored = this.state.hotCues[index];
    if (stored === null) {
      this.state.hotCues[index] = this.point() / this.rate;
      return;
    }
    if (!this.state.playing) {
      this.seek(stored);
      this.preview(index);
    } else {
      this.heldPad = index;
      this.beginSlip();
      this.seek(stored);
    }
  }

  hotCueUp(index: number): void {
    if (this.state.previewing && this.previewPad === index) {
      this.pause();
      this.seek(this.state.hotCues[index] ?? this.state.position);
    } else if (this.heldPad === index) {
      this.heldPad = -1;
      this.endSlip();
    }
  }

  clearHotCue(index: number): void {
    if (index >= 0 && index < HOT_CUES) this.state.hotCues[index] = null;
  }

  setHotCues(cues: readonly (number | null)[]): void {
    for (let i = 0; i < HOT_CUES; i++) this.state.hotCues[i] = cues[i] ?? null;
  }

  setQuantize(on: boolean): void {
    this.state.quantize = on;
  }

  setKeyLock(on: boolean): void {
    this.state.keyLock = on;
  }

  setTempoRange(range: TempoRange): void {
    this.state.tempoRange = range;
    if (!this.state.synced) this.setTempo(this.state.tempo);
  }

  setTempo(tempo: number): void {
    this.easing = null;
    if (this.state.synced) this.setSync(false);
    this.state.tempo = clamp(tempo, -this.state.tempoRange, this.state.tempoRange);
    this.updateBpm();
  }

  easeTempo(tempo: number, seconds: number): void {
    this.setTempo(this.state.tempo);
    const { tempo: now, tempoRange } = this.state;
    const target = clamp(tempo, -tempoRange, tempoRange);
    this.easing = { tempo: target, step: Math.abs(target - now) * BLOCK / (seconds * this.rate) };
  }

  private ease(): void {
    if (!this.easing || !this.state.playing) return;
    const { tempo, step } = this.easing;
    const rest = tempo - this.state.tempo;
    if (Math.abs(rest) <= step) this.easing = null;
    this.state.tempo = Math.abs(rest) <= step ? tempo : this.state.tempo + Math.sign(rest) * step;
    this.updateBpm();
  }

  private updateBpm(): void {
    this.state.bpm = this.grid ? this.grid.bpm * (1 + this.state.tempo) : null;
  }

  nudge(amount: number): void {
    this.bend = clamp(amount, -1, 1) * 0.04;
    if (this.state.synced && this.bend) this.keepPhase = true;
  }

  scratchStart(touch: Touch = 'ring'): void {
    const state = this.state;
    if (!state.loaded || state.scratching || (touch === 'lip' && state.pushing)) return;
    state.pushing = touch === 'lip';
    if (state.pushing) {
      if (!this.lip.moving) this.lip.reset();
      return;
    }
    state.scratching = true;
    this.beginSlip();
    // A quick second press can arrive before the previous stroke reaches the needle.
    // Keep that travel and brake only the part of the speed supplied by the motor.
    if (!this.ring.moving) this.ring.reset();
    if (state.playing) this.lip.reset();
    this.brakeSpeed = state.playing ? state.speed - this.ringSpeed : 0;
    this.brake = this.brakeFrames;
    this.release = this.push = 0;
  }

  scratchBy(seconds: number, elapsed?: number): void {
    const state = this.state;
    if (!state.scratching && !state.pushing) return;
    if (!Number.isFinite(seconds)) {
      this.core.onError?.('Expected a finite turn of the wheel.');
      return;
    }
    if (state.pushing && state.synced && seconds) this.keepPhase = true;
    const hand = state.pushing ? this.lip : this.ring;
    hand.push(seconds * this.rate * (state.pushing ? 0.35 : 1), elapsed === undefined ? undefined : elapsed * this.rate);
  }

  scratchEnd(): void {
    this.state.pushing = false;
    if (!this.state.scratching) return;
    this.state.scratching = false;
    this.release = this.releaseFrames;
    this.endSlip();
  }

  private get slipping(): boolean {
    return !!(this.state.loop?.active || this.state.scratching || this.state.reverse || this.heldPad >= 0);
  }

  private beginSlip(): void {
    if (this.state.slip && this.state.playing && this.slipHead === null && this.slipping) this.slipHead = this.head;
  }

  private endSlip(): void {
    if (this.slipHead === null || this.slipping) return;
    const resume = this.slipHead;
    this.slipHead = null;
    this.release = 0;
    this.jump(resume);
  }

  setSlip(on: boolean): void {
    this.state.slip = on;
    if (on) this.beginSlip();
    else this.slipHead = null;
  }

  setReverse(on: boolean): void {
    if (on === this.state.reverse) return;
    this.join();
    this.state.reverse = on;
    if (on) this.beginSlip();
    else this.endSlip();
  }

  loopIn(): void {
    if (!this.state.loaded) return;
    this.pendingIn = this.point();
    if (this.state.loop?.active) this.loopToggle();
  }

  loopOut(): void {
    const start = this.pendingIn;
    if (start === null) return;
    const end = this.point();
    if (end > start) this.loop(start, end, null);
  }

  loopBeats(beats: number): void {
    if (!this.beat || !(beats > 0)) return;
    if (this.state.loop?.active && this.state.loop.beats === beats) {
      this.loopToggle();
      return;
    }
    const start = this.point(Math.min(1, beats));
    this.loop(start, start + beats * this.beat, beats);
  }

  loopScale(factor: 0.5 | 2): void {
    const loop = this.state.loop;
    if (!loop?.active) return;
    this.loop(this.loopStart, this.loopStart + (this.loopEnd - this.loopStart) * factor, loop.beats && loop.beats * factor);
    if (this.head < this.loopStart) this.wrap();
    this.state.loopTurns = 0;
  }

  loopToggle(): void {
    const loop = this.state.loop;
    if (!loop) return;
    loop.active = !loop.active;
    if (!loop.active) this.endSlip();
    else {
      this.beginSlip();
      this.wrap();
      this.state.loopTurns = 0;
    }
  }

  private loop(start: number, end: number, beats: number | null): void {
    if (end > this.left.length || end - start < 1) return;
    this.pendingIn = null;
    this.loopStart = start;
    this.loopEnd = end;
    this.state.loop = { start: start / this.rate, end: end / this.rate, beats, active: true };
    this.beginSlip();
    // A snapped IN can be just ahead. Let playback reach it naturally.
    if (this.head >= end) this.wrap();
    this.state.loopTurns = 0;
  }

  private wrap(): void {
    const length = this.loopEnd - this.loopStart;
    const distance = this.head - this.loopStart;
    if (distance >= 0 && this.head < this.loopEnd) return;
    this.join();
    const turns = Math.floor(distance / length);
    this.state.loopTurns += turns;
    const shift = turns * length;
    this.move(this.head - shift);
  }

  setMaster(): void {
    if (!this.state.loaded || (!this.state.playing && this.other.state.playing)) return;
    this.other.waitingForPlay = false;
    this.state.master = true;
    this.other.state.master = false;
    this.setSync(false);
  }

  setSync(on: boolean, gradual = false): void {
    this.gradualSync = on && gradual;
    this.waitingForPlay = false;
    this.phaseOffset = this.correction = 0;
    this.keepPhase = false;
    if (on && (!this.beat || !this.other.beat)) {
      this.core.onError?.('SYNC needs a beat grid on both decks.');
      return;
    }
    if (!on) {
      const state = this.state;
      state.synced = false;
      const amount = Math.abs(state.tempo);
      if (amount > state.tempoRange + 1e-12) {
        state.tempoRange = TEMPO_RANGES.find(range => range + 1e-12 >= amount) ?? 1;
      }
      return;
    }
    // Keep MASTER lit and SYNC dark until there is a playing deck to follow.
    if (this.state.playing && !this.other.state.playing) {
      this.waitingForPlay = true;
      return;
    }
    if (this.state.master) this.other.setMaster();
    this.easing = null;
    this.state.synced = true;
    this.matchTempo();
  }

  private matchTempo(): void {
    const master = this.other.state.bpm!;
    const natural = this.state.trackBpm!;
    this.ratio = natural < master * 0.75 ? 0.5 : natural > master * 1.5 ? 2 : 1;
    this.state.bpm = master * this.ratio;
    this.state.tempo = this.state.bpm / natural - 1;
  }

  /** Express the error in beats of this track, even when matching at half time. */
  private phaseError(period: number): number {
    const reference = (this.other.beats - this.other.grid!.downbeat) * this.ratio;
    const difference = reference - (this.beats - this.grid!.downbeat) + this.phaseOffset;
    return difference - period * Math.round(difference / period);
  }

  private get baseSpeed(): number {
    return (1 + this.state.tempo) * (1 + this.bend);
  }

  private get pushing(): boolean {
    return this.state.pushing || this.push !== 0 || this.lip.moving;
  }

  private get canLeadPhase(): boolean {
    const state = this.state;
    return state.playing && !state.scratching && !this.pushing && !state.reverse && !state.previewing &&
      !this.release && !this.bend && this.heldPad < 0 && this.slipHead === null &&
      (!state.loop?.active || this.loopEnd - this.loopStart >= this.beat - 1e-8);
  }

  prepare(): void {
    this.correction = 0;
    this.ease();
    if (this.state.synced) {
      this.matchTempo();
      if (this.state.playing && !this.state.previewing && this.other.canLeadPhase && !this.keepPhase && !this.pushing && !this.slipping && !this.release) {
        const error = this.phaseError(1);
        if (Math.abs(error) < 0.001) this.gradualSync = false;
        if (Math.abs(error) > 0.05 && !this.gradualSync) {
          // Use the adjacent beat if the nearest one would run off the record.
          let frame = this.head + error * this.beat;
          if (frame < 0) frame += this.beat;
          else if (frame >= this.left.length) frame -= this.beat;
          if (frame >= 0 && frame < this.left.length) this.jump(frame);
        } else if (Math.abs(error) > 1e-8) {
          const pull = error * this.beat * this.other.state.bpm! / (9 * this.rate);
          // A grid can arrive after PLAY. Limit the pull to a normal nudge until in phase.
          const limit = this.baseSpeed * (this.gradualSync ? 0.04 : 0.85);
          this.correction = clamp(pull, -limit, limit);
        }
      }
    }
    const wanted = this.baseSpeed + this.correction;
    if (wanted !== this.target) {
      this.target = wanted;
      this.ramp = this.rampFrames;
    }
  }

  finish(): void {
    if (this.keepPhase) {
      this.phaseOffset -= this.phaseError(1);
      if (this.bend === 0 && !this.ramp && !this.pushing) this.keepPhase = false;
    }
  }

  private soundLeft = 0;
  private soundRight = 0;

  private read(frame: number, speed: number): void {
    if (speed === 0) {
      this.soundLeft = this.soundRight = 0;
    } else {
      if (this.lockMix < 1) this.reader.read(this.left, this.right, frame, speed);
      if (this.lockMix > 0) this.stretch.read(this.left, this.right, frame, clamp(speed, 0.5, 1.5));
      const mix = smooth(this.lockMix);
      const gain = smooth(Math.min(1, Math.abs(speed) / 0.3));
      this.soundLeft = (this.reader.left * (1 - mix) + this.stretch.left * mix) * gain;
      this.soundRight = (this.reader.right * (1 - mix) + this.stretch.right * mix) * gain;
    }
    if (this.fade > 0) {
      const index = this.fadeFrames - this.fade;
      const outgoing = this.fade-- / this.fadeFrames;
      this.soundLeft += outgoing * (this.tail[0][index] - this.soundLeft);
      this.soundRight += outgoing * (this.tail[1][index] - this.soundRight);
    }
  }

  /** Save the departing sound, including any unfinished join, before moving either reader. */
  private join(): void {
    // Several commands can arrive together before the first frame of the join.
    if (this.fade === this.fadeFrames) return;
    const speed = this.state.speed;
    for (let i = 0; i < this.fadeFrames; i++) {
      this.read(this.head + speed * i, speed);
      this.tail[0][i] = this.soundLeft;
      this.tail[1][i] = this.soundRight;
    }
    this.fade = this.fadeFrames;
    this.stretch.reset();
    this.lockMix = 0;
  }

  private motion(): number {
    if (this.ramp > 0) {
      this.drive += (this.target - this.drive) / this.ramp;
      if (--this.ramp === 0) this.drive = this.target;
    }
    if (this.slipHead !== null) this.slipHead += this.drive;
    let speed = this.state.playing ? this.state.reverse ? -this.drive : this.drive : 0;
    if (this.slipHead !== null && !this.state.scratching &&
        (speed < 0 ? this.head <= 0 : this.head >= this.left.length) && !this.state.loop?.active) return 0;
    if (this.state.scratching || this.release || this.ring.moving) {
      // Finish the hand's distance independently of the motor, even on a quick release.
      const brake = this.brake ? smooth(--this.brake / this.brakeFrames) : 0;
      const motor = this.state.scratching ? 0 : this.release ? smooth(1 - --this.release / this.releaseFrames) : 1;
      this.ringSpeed = this.ring.step();
      speed = this.ringSpeed + brake * this.brakeSpeed * (1 - motor) + motor * speed;
    }
    if (this.pushing) {
      const movement = this.lip.step();
      if (!this.state.playing) return speed + movement;
      this.push += (movement - this.push) * this.pushRate;
      if (!this.lip.moving && Math.abs(this.push) < 1e-6) this.push = 0;
      if (this.push) speed = clamp(speed + this.push, -0.5, 2.5);
    }
    return speed;
  }

  render(output: Stereo, start: number, end: number): void {
    const state = this.state;
    for (let i = start; i < end; i++) {
      const speed = this.motion();
      // Keep both readers live through a change of range. A bend can cross the
      // stretch limit repeatedly without restarting a join or cutting off a grain.
      const lock = state.keyLock && state.playing && !state.scratching && !this.release &&
        (state.tempo !== 0 || this.push !== 0) && Math.abs(state.tempo) <= 0.5 && speed >= 0.5 && speed <= 1.5;
      if (lock && this.lockMix < 1) this.lockMix = Math.min(1, this.lockMix + 1 / this.fadeFrames);
      if (!lock && this.lockMix > 0) {
        this.lockMix = Math.max(0, this.lockMix - 1 / this.fadeFrames);
        if (!this.lockMix) this.stretch.reset();
      }
      state.speed = speed;
      this.read(this.head, speed);
      output[0][i] = this.soundLeft;
      output[1][i] = this.soundRight;
      if (!speed) continue;
      this.head += speed;
      if (state.loop?.active && (speed > 0 ? this.head >= this.loopEnd : this.head < this.loopStart)) this.wrap();
      if (this.head >= this.left.length || this.head < 0 || (this.head === 0 && speed < 0 && this.slipHead !== null)) {
        this.move(this.head);
        if (this.slipHead !== null && !state.scratching) {
          // Reverse and temporary pad playback can run out before the hidden playhead does.
          this.join();
          state.speed = 0;
        } else if (state.playing && !state.scratching) {
          this.pause();
          if (this.head >= this.left.length) this.ended++;
        }
      }
    }
    this.move(this.head);
  }
}

/** Prepare both controllers against the same instant, before advancing either deck. */
export class DjCore {
  readonly decks: Record<DeckId, Platter>;
  onError: ((message: string) => void) | null = null;

  constructor(sampleRate: number) {
    this.decks = { a: new Platter('a', sampleRate, this), b: new Platter('b', sampleRate, this) };
  }

  render(outA: Stereo, outB: Stereo, frames: number): void {
    const first = this.decks.a;
    const second = this.decks.b;
    for (let start = 0; start < frames; start += BLOCK) {
      const end = Math.min(start + BLOCK, frames);
      first.prepare();
      second.prepare();
      first.render(outA, start, end);
      second.render(outB, start, end);
      first.finish();
      second.finish();
    }
  }
}
