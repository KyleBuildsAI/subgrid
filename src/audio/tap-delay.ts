/** Longest delay the tap can apply, in seconds. Covers Bluetooth output plus the largest sync offset. */
export const MAX_TAP_DELAY_SECONDS = 1;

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
  /** How far the engine's picture trails the samples handed to it. */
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
