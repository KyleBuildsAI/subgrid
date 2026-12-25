/**
 * Audio for the MilkDrop engine: a stereo tap on the playback graph, delayed so that the samples
 * it hands out are the ones the owner is hearing at that moment.
 *
 *   source -> delay (forced stereo) -> splitter -+-> analyser L
 *                                                +-> analyser R
 *
 * An AnalyserNode keeps the newest samples of its input and copies them into a caller's array,
 * which is exactly the form the engine wants (newest last) and allocates nothing. The chain is
 * only connected while the tap is active, so it costs nothing while MilkDrop is not showing.
 */
import { MILK_PCM_SAMPLES, type MilkPcm } from './milk-types';

/** Longest delay the tap can apply, in seconds. Covers Bluetooth output plus the largest sync offset. */
export const MAX_TAP_DELAY_SECONDS = 1;

/** A change of the delay below this is not worth a glitch in the delay line. */
const DELAY_STEP_SECONDS = 0.0005;

/** Everything that separates the tap from the owner's ears on one side and from the picture on the other. */
export interface TapTiming {
  /** AudioContext.outputLatency: the audio device. */
  outputLatency: number;
  /** AudioContext.baseLatency: the context's own buffering. */
  baseLatency: number;
  /** Delay of the nodes between the tap point and the destination. */
  graphLatency: number;
  /** The owner's sync offset; positive shows the picture later. */
  avOffset: number;
  /** How far the engine's picture trails the samples handed to it (MilkEngine.latencySeconds). */
  engineLatency: number;
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Delay that lines the picture up with the sound: the time the tapped samples still need to
 * reach the speakers, plus the owner's offset, minus the time the engine itself adds. Never
 * negative (the tap cannot look ahead) and never above MAX_TAP_DELAY_SECONDS.
 */
export function tapDelaySeconds(timing: TapTiming): number {
  const toSpeakers = finite(timing.outputLatency) + finite(timing.baseLatency) + finite(timing.graphLatency);
  const delay = toSpeakers + finite(timing.avOffset) - finite(timing.engineLatency);
  return Math.max(0, Math.min(MAX_TAP_DELAY_SECONDS, delay));
}

/** Two arrays of the size the engine reads, backed by their own buffers. */
export function createMilkPcm(): MilkPcm {
  return { left: new Float32Array(MILK_PCM_SAMPLES), right: new Float32Array(MILK_PCM_SAMPLES) };
}

export class PcmTap {
  private readonly delay: DelayNode;
  private readonly splitter: ChannelSplitterNode;
  private readonly left: AnalyserNode;
  private readonly right: AnalyserNode;
  private active = false;
  private currentDelay = 0;

  /**
   * @param source Node to listen to. Nothing is connected to it until setActive(true).
   */
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly source: AudioNode,
  ) {
    this.delay = ctx.createDelay(MAX_TAP_DELAY_SECONDS);
    this.delay.delayTime.value = 0;
    // A mono track reaches the tap as one channel. Mixing up here puts it on both sides; the
    // splitter alone would leave the right side silent.
    this.delay.channelCount = 2;
    this.delay.channelCountMode = 'explicit';
    this.delay.channelInterpretation = 'speakers';
    this.splitter = ctx.createChannelSplitter(2);
    this.left = this.createAnalyser();
    this.right = this.createAnalyser();
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Delay in use, in seconds. */
  get delaySeconds(): number {
    return this.currentDelay;
  }

  /** Connects or disconnects the whole chain. While inactive no node of the tap is processed. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    if (on) {
      this.source.connect(this.delay);
      this.delay.connect(this.splitter);
      this.splitter.connect(this.left, 0);
      this.splitter.connect(this.right, 1);
    } else {
      this.source.disconnect(this.delay);
      this.delay.disconnect();
      this.splitter.disconnect();
    }
  }

  /** Sets the delay from tapDelaySeconds(). Small changes are ignored. */
  setDelay(seconds: number): void {
    const next = Math.max(0, Math.min(MAX_TAP_DELAY_SECONDS, finite(seconds)));
    if (Math.abs(next - this.currentDelay) < DELAY_STEP_SECONDS) return;
    this.currentDelay = next;
    this.delay.delayTime.setValueAtTime(next, this.ctx.currentTime);
  }

  /**
   * Fills `target` with the newest MILK_PCM_SAMPLES samples per channel, newest last, without
   * allocating. Silence while the tap is inactive.
   */
  read(target: MilkPcm): void {
    if (!this.active) {
      target.left.fill(0);
      target.right.fill(0);
      return;
    }
    this.left.getFloatTimeDomainData(target.left as Float32Array<ArrayBuffer>);
    this.right.getFloatTimeDomainData(target.right as Float32Array<ArrayBuffer>);
  }

  private createAnalyser(): AnalyserNode {
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = MILK_PCM_SAMPLES;
    analyser.smoothingTimeConstant = 0;
    return analyser;
  }
}
