/** The regular player's trim and the DJ bus are upstream of the shared master. */
interface Inputs {
  readonly ctx: BaseAudioContext;
  readonly playerGain: AudioParam;
  readonly djInput: GainNode;
}

type Source = 'player' | 'dj';
const DURATION_SECONDS = 0.04;

/** The inactive transport is silent while it starts. Cancel ramps on teardown or a failed switch. */
export function selectInputs(audio: Inputs, active: Source): void {
  const player = audio.playerGain;
  const dj = audio.djInput.gain;
  player.cancelScheduledValues(0);
  dj.cancelScheduledValues(0);
  player.value = active === 'dj' ? 0 : 1;
  dj.value = active === 'player' ? 0 : 1;
}

/** Use the same sample clock for both paths. JS volume steps can click, especially during a busy frame. */
export function scheduleHandoff(audio: Inputs, target: Source): number {
  const player = audio.playerGain;
  const dj = audio.djInput.gain;
  // Keep the initial mute in place. Give both paths two render blocks to receive
  // the automation before the ramp starts, including when play() resolves immediately.
  const start = audio.ctx.currentTime + 256 / audio.ctx.sampleRate;
  const end = start + DURATION_SECONDS;
  const toDeck = target === 'dj';
  player.setValueAtTime(toDeck ? 1 : 0, start);
  dj.setValueAtTime(toDeck ? 0 : 1, start);
  player.linearRampToValueAtTime(toDeck ? 0 : 1, end);
  dj.linearRampToValueAtTime(toDeck ? 1 : 0, end);
  return end;
}

export async function crossfade(audio: Inputs, target: Source): Promise<void> {
  const end = scheduleHandoff(audio, target);
  const deadline = performance.now() + 250;
  // The timer only waits to release the outgoing source. It never drives a gain.
  while (audio.ctx.currentTime < end) {
    if (audio.ctx.state !== 'running' || performance.now() >= deadline) {
      throw new Error('The audio clock stopped during the switch.');
    }
    await new Promise<void>(resolve => setTimeout(resolve, Math.max(4, Math.ceil((end - audio.ctx.currentTime) * 1000))));
  }
}
