/**
 * Playback graph. The media element streams the file from a blob URL (works for
 * hour-long mixes), Web Audio adds DJ-style EQ, filter, send FX and a safety limiter.
 *
 *  element -> trim -> EQ low/mid/high -> HP -> LP --+--> fx bus -> master -> limiter -> monitor -> out
 *                                                   +--> delay send --> delay loop --+   |          |
 *                                                   +--> reverb send -> convolver ---+   |          +--> live delay -> analyser
 *                                                                                        +--> PCM tap (MilkDrop)
 *
 * The fx bus carries the track with its effects before the volume control, so the picture does
 * not shrink when the owner turns the volume down. The live delay holds the analyser back until its
 * samples are heard.
 */
import djWorkletUrl from '../dj/dj-worklet.ts?worker&url';
import { MAX_TAP_DELAY_SECONDS, PcmTap, tapDelaySeconds } from '../milk/pcm-tap';
import type { CheckedEngine, LiveSnippet } from './clock-check';

export type DelayDivision = '1/4' | '1/8' | '1/8T' | '1/16' | '3/16';

export const DELAY_DIVISIONS: DelayDivision[] = ['1/4', '1/8', '1/8T', '1/16', '3/16'];

const DIVISION_BEATS: Record<DelayDivision, number> = {
  '1/4': 1,
  '1/8': 0.5,
  '1/8T': 1 / 3,
  '1/16': 0.25,
  '3/16': 0.75,
};

export type EqBand = 'low' | 'mid' | 'high';

const RAMP = 0.015;

/**
 * Chromium's DynamicsCompressorNode looks 6 ms ahead and delays its output by as much. The limiter
 * sits between the PCM tap and the speakers, so the tap has to wait for it.
 */
export const LIMITER_LOOKAHEAD_SECONDS = 0.006;

/**
 * How far the live levels trail the analyser's newest sample. They come from a window of 4096
 * samples, and a hit has to fill part of it before it shows: 31 to 46 ms measured on kicks and snares.
 */
export const LIVE_LEVEL_LAG_SECONDS = 0.04;

/** The live delay follows the audio device; steps below this are not worth a glitch in the delay line. */
const LIVE_DELAY_STEP_SECONDS = 0.004;

/** Long enough to hold several hits, short enough to be ready soon after a jump. */
const SNIPPET_SAMPLES = 32768;

function makeImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  const preDelay = Math.floor(ctx.sampleRate * 0.012);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let smooth = 0;
    for (let i = preDelay; i < length; i++) {
      const t = (i - preDelay) / (length - preDelay);
      smooth = smooth * 0.55 + (Math.random() * 2 - 1) * 0.45;
      data[i] = smooth * Math.pow(1 - t, decay);
    }
  }
  return impulse;
}

/** Knob 0..1 with 0.5 = 0 dB, down to -40 dB (near kill) and up to +6 dB. */
export function eqKnobToDb(value: number): number {
  if (value >= 0.5) return ((value - 0.5) / 0.5) * 6;
  return -40 * Math.pow((0.5 - value) / 0.5, 1.5);
}

export interface PlaybackClock {
  position: number;
  duration: number;
  playing: boolean;
}

export class AudioEngine implements CheckedEngine {
  readonly djInput: GainNode;
  private standIn: PlaybackClock | null = null;
  private mediaLead = 0;
  readonly ctx: AudioContext;
  readonly element: HTMLAudioElement;
  readonly analyser: AnalyserNode;
  /** Stereo samples after the effects and before the volume control, for the MilkDrop engine. */
  readonly pcmTap: PcmTap;

  private readonly outputReady: Promise<void>;
  private readonly liveDelay: DelayNode;
  private readonly recorder: AnalyserNode;
  private readonly trim: GainNode;
  private readonly eq: Record<EqBand, BiquadFilterNode>;
  private readonly highpass: BiquadFilterNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly master: GainNode;
  private readonly monitor: GainNode;
  private readonly delay: DelayNode;
  private readonly delaySend: GainNode;
  private readonly delayFeedback: GainNode;
  private readonly delayReturn: GainNode;
  private readonly reverbSend: GainNode;
  private readonly reverbReturn: GainNode;

  private objectUrl: string | null = null;
  /** Rejects the load() that is still waiting for its metadata. */
  private cancelLoad: ((reason: Error) => void) | null = null;
  private lastElementTime = 0;
  private lastElementStamp = 0;
  private tempo = 0;
  private division: DelayDivision = '1/8T';
  private delayAmount = 0;
  /** Extra visual offset in seconds (positive delays visuals). */
  avOffset = 0;
  /** How far the media clock is ahead of the samples it plays, in seconds. A jump can change it, see ClockCheck. */
  get clockLead(): number {
    return this.standIn ? 0 : this.mediaLead;
  }

  set clockLead(seconds: number) {
    this.mediaLead = seconds;
  }

  setStandIn(clock: PlaybackClock | null): void {
    this.standIn = clock;
  }
  /** After every jump inside the track. */
  onJump: (() => void) | null = null;
  onEnded: (() => void) | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    // The first worklet module makes Chromium close and reopen the sound output. Loaded together with the DJ deck,
    // that silenced the playing song for up to several seconds, so it is loaded before anything plays.
    this.outputReady = this.ctx.audioWorklet.addModule(djWorkletUrl).catch((error) => globalThis.reportError(error));
    this.element = new Audio();
    this.element.preload = 'auto';
    this.element.addEventListener('ended', () => this.onEnded?.());

    const ctx = this.ctx;
    const source = ctx.createMediaElementSource(this.element);
    this.trim = ctx.createGain();

    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 200;
    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1000;
    mid.Q.value = 0.7;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 4000;
    this.eq = { low, mid, high };

    this.highpass = ctx.createBiquadFilter();
    this.highpass.type = 'highpass';
    this.highpass.frequency.value = 10;
    this.highpass.Q.value = 0.707;
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 22000;
    this.lowpass.Q.value = 0.707;

    this.master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0;
    this.analyser.minDecibels = -110;
    this.analyser.maxDecibels = 0;
    this.monitor = ctx.createGain();
    this.liveDelay = ctx.createDelay(MAX_TAP_DELAY_SECONDS);
    this.recorder = ctx.createAnalyser();
    this.recorder.fftSize = SNIPPET_SAMPLES;
    this.trim.connect(this.recorder);

    const fxBus = ctx.createGain();
    // The DJ mixer has its own tone controls and sends. Share only the program output.
    this.djInput = ctx.createGain();
    this.djInput.connect(fxBus);
    source.connect(this.trim).connect(low).connect(mid).connect(high).connect(this.highpass).connect(this.lowpass);
    this.lowpass.connect(fxBus);

    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0;
    this.delay = ctx.createDelay(4);
    this.delayFeedback = ctx.createGain();
    const delayTone = ctx.createBiquadFilter();
    delayTone.type = 'bandpass';
    delayTone.frequency.value = 1800;
    delayTone.Q.value = 0.5;
    this.delayReturn = ctx.createGain();
    this.lowpass.connect(this.delaySend).connect(this.delay).connect(delayTone);
    delayTone.connect(this.delayFeedback).connect(this.delay);
    delayTone.connect(this.delayReturn).connect(fxBus);

    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0;
    const convolver = ctx.createConvolver();
    convolver.buffer = makeImpulse(ctx, 3.2, 2.6);
    const reverbTone = ctx.createBiquadFilter();
    reverbTone.type = 'highpass';
    reverbTone.frequency.value = 280;
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.9;
    this.lowpass.connect(this.reverbSend).connect(convolver).connect(reverbTone).connect(this.reverbReturn).connect(fxBus);

    fxBus.connect(this.master);
    this.pcmTap = new PcmTap(ctx, fxBus);
    this.master.connect(limiter).connect(this.monitor).connect(ctx.destination);
    limiter.connect(this.liveDelay).connect(this.analyser);
    this.setVolume(0.85);
    this.updateDelay();
  }

  /** Loads a track. Rejects when the file cannot be played, or when unload() or a newer load() overtakes it. */
  async load(url: string): Promise<void> {
    this.cancelLoad?.(new Error('Loading was overtaken by another track.'));
    if (this.objectUrl && this.objectUrl !== url) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = url.startsWith('blob:') ? url : null;
    this.element.src = url;
    this.clockLead = 0;
    this.lastElementTime = 0;
    this.lastElementStamp = performance.now();
    await new Promise<void>((resolve, reject) => {
      const settle = () => {
        this.element.removeEventListener('loadedmetadata', done);
        this.element.removeEventListener('error', fail);
        this.cancelLoad = null;
      };
      const done = () => {
        settle();
        resolve();
      };
      const fail = () => {
        settle();
        reject(new Error(this.element.error?.message || 'This file format is not supported.'));
      };
      this.cancelLoad = (reason) => {
        settle();
        reject(reason);
      };
      this.element.addEventListener('loadedmetadata', done);
      this.element.addEventListener('error', fail);
      this.element.load();
    });
  }

  /** Lets go of the current track: playback stops, the source is released and hasTrack is false again. */
  unload(): void {
    this.cancelLoad?.(new Error('Loading was cancelled.'));
    this.element.pause();
    this.element.removeAttribute('src');
    this.element.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.lastElementTime = 0;
    this.lastElementStamp = performance.now();
  }

  async play(): Promise<void> {
    await this.outputReady;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    await this.element.play();
  }

  pause(): void {
    this.element.pause();
  }

  get playing(): boolean {
    return this.standIn?.playing ?? (!this.element.paused && !this.element.ended);
  }

  get duration(): number {
    return this.standIn?.duration ?? (Number.isFinite(this.element.duration) ? this.element.duration : 0);
  }

  get hasTrack(): boolean {
    return this.standIn ? this.standIn.duration > 0 : !!this.element.src;
  }

  seek(seconds: number): void {
    if (!this.hasTrack) return;
    this.element.currentTime = Math.max(0, Math.min(this.duration || 0, seconds));
    this.lastElementTime = this.element.currentTime;
    this.lastElementStamp = performance.now();
    this.clockLead = 0;
    this.onJump?.();
  }

  /** Raw playback position in seconds, interpolated between media-clock updates. */
  get position(): number {
    if (this.standIn) return this.standIn.position;
    const elementTime = this.element.currentTime;
    const now = performance.now();
    if (elementTime !== this.lastElementTime) {
      this.lastElementTime = elementTime;
      this.lastElementStamp = now;
    }
    if (!this.playing) return elementTime;
    const ahead = Math.min(0.1, (now - this.lastElementStamp) / 1000) * this.element.playbackRate;
    return elementTime + ahead;
  }

  /** Position of what is audible right now, for visuals. */
  get audiblePosition(): number {
    const latency = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) + LIMITER_LOOKAHEAD_SECONDS;
    return Math.max(0, this.position - latency - this.avOffset - this.clockLead);
  }

  get clockOffset(): number {
    return this.position - this.ctx.currentTime;
  }

  snippet(clockOffset: number): LiveSnippet {
    const samples = new Float32Array(SNIPPET_SAMPLES);
    this.recorder.getFloatTimeDomainData(samples);
    return { samples, sampleRate: this.ctx.sampleRate, position: this.ctx.currentTime + clockOffset };
  }

  /** Holds the live levels back until they are heard. Call when the sync offset changes, and now and then: the output latency follows the audio device. */
  syncLiveLevels(): void {
    const next = tapDelaySeconds({
      outputLatency: this.ctx.outputLatency,
      baseLatency: this.ctx.baseLatency,
      graphLatency: 0,
      avOffset: this.avOffset,
      engineLatency: LIVE_LEVEL_LAG_SECONDS,
    });
    const { delayTime } = this.liveDelay;
    if (Math.abs(next - delayTime.value) >= LIVE_DELAY_STEP_SECONDS) delayTime.value = next;
  }

  /**
   * Re-times the PCM tap so that the MilkDrop picture lines up with the sound. Call when the
   * sync offset or the engine's latency changes, and now and then while the tap is in use: the
   * output latency follows the audio device.
   *
   * @param engineLatency How far the engine's picture trails its input, in seconds (MilkEngine.latencySeconds).
   */
  syncPcmTap(engineLatency: number): void {
    this.pcmTap.setDelay(
      tapDelaySeconds({
        outputLatency: this.ctx.outputLatency,
        baseLatency: this.ctx.baseLatency,
        graphLatency: LIMITER_LOOKAHEAD_SECONDS,
        avOffset: this.avOffset,
        engineLatency,
      }),
    );
  }

  setVolume(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, RAMP);
  }

  setEq(band: EqBand, value: number): void {
    this.eq[band].gain.setTargetAtTime(eqKnobToDb(value), this.ctx.currentTime, RAMP);
  }

  /** -1 = low-pass sweep, 0 = off, +1 = high-pass sweep. */
  setFilter(value: number): void {
    const x = Math.max(-1, Math.min(1, value));
    const now = this.ctx.currentTime;
    const dead = 0.03;
    const amount = Math.max(0, (Math.abs(x) - dead) / (1 - dead));
    const q = 0.707 + 2.2 * amount * amount;
    if (x < -dead) {
      this.lowpass.frequency.setTargetAtTime(20000 * Math.pow(70 / 20000, amount), now, RAMP);
      this.lowpass.Q.setTargetAtTime(q, now, RAMP);
      this.highpass.frequency.setTargetAtTime(10, now, RAMP);
      this.highpass.Q.setTargetAtTime(0.707, now, RAMP);
    } else if (x > dead) {
      this.highpass.frequency.setTargetAtTime(20 * Math.pow(9000 / 20, amount), now, RAMP);
      this.highpass.Q.setTargetAtTime(q, now, RAMP);
      this.lowpass.frequency.setTargetAtTime(22000, now, RAMP);
      this.lowpass.Q.setTargetAtTime(0.707, now, RAMP);
    } else {
      this.lowpass.frequency.setTargetAtTime(22000, now, RAMP);
      this.lowpass.Q.setTargetAtTime(0.707, now, RAMP);
      this.highpass.frequency.setTargetAtTime(10, now, RAMP);
      this.highpass.Q.setTargetAtTime(0.707, now, RAMP);
    }
  }

  setReverb(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    this.reverbSend.gain.setTargetAtTime(v * 0.9, this.ctx.currentTime, RAMP);
  }

  setDelay(value: number): void {
    this.delayAmount = Math.max(0, Math.min(1, value));
    this.updateDelay();
  }

  setDelayDivision(division: DelayDivision): void {
    this.division = division;
    this.updateDelay();
  }

  setTempo(bpm: number): void {
    this.tempo = bpm > 0 ? bpm : 0;
    this.updateDelay();
  }

  /** Silences the speakers while visuals keep running (used by automated checks). */
  setMonitorMuted(muted: boolean): void {
    this.monitor.gain.value = muted ? 0 : 1;
  }

  private updateDelay(): void {
    const now = this.ctx.currentTime;
    const beat = 60 / (this.tempo || 120);
    const time = Math.min(3.9, beat * DIVISION_BEATS[this.division]);
    this.delay.delayTime.setTargetAtTime(time, now, 0.05);
    const v = this.delayAmount;
    this.delaySend.gain.setTargetAtTime(v * 0.8, now, RAMP);
    this.delayFeedback.gain.setTargetAtTime(0.35 + 0.3 * v, now, RAMP);
    this.delayReturn.gain.setTargetAtTime(v > 0 ? 0.9 : 0, now, RAMP);
  }
}
