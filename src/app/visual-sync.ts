import { isPlaybackDeviceId, type PersistedState } from './state';

type Device = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'groupId' | 'label'>;
type Calibration = Pick<PersistedState, 'avOffsetMs' | 'avOffsetsByDevice'>;

/**
 * The main AudioContext follows the system default. Only the DJ cue bus can select
 * another sink. Use the default's group to find its real ID within this enumeration.
 * The group changes on restart, and neither alias identifies a physical endpoint.
 */
export function playbackOutput(devices: readonly Device[]): Device | null {
  const outputs = devices.filter((device) => device.kind === 'audiooutput');
  const group = outputs.find((device) => device.deviceId === 'default')?.groupId;
  if (!group) return null;
  const matches = outputs.filter((device) => device.groupId === group && isPlaybackDeviceId(device.deviceId));
  return matches.length === 1 ? matches[0] : null;
}

export class VisualSync {
  private output: Device | null = null;
  private pending: { edit?: number } | null = null;
  private anonymousMs = 0;

  constructor(
    private readonly state: Calibration,
    private readonly enumerate: () => Promise<readonly Device[]>,
    private readonly apply: (ms: number, label: string | null) => void,
    private readonly changed?: () => void,
  ) {}

  async refresh(deviceChanged = false): Promise<void> {
    // A focus check may overlap a device event. Only the latest result may update the controls.
    if (deviceChanged || this.output) this.anonymousMs = 0;
    const request = { edit: deviceChanged ? undefined : this.pending?.edit };
    this.pending = request;
    let output: Device | null = null;
    try {
      output = playbackOutput(await this.enumerate());
    } catch {
      // Browser previews may withhold device identities. Allow temporary adjustment.
    }
    if (this.pending !== request) return;
    this.pending = null;
    this.output = output;
    if (request.edit !== undefined || (output && this.state.avOffsetMs)) this.set(request.edit ?? this.state.avOffsetMs);
    else this.apply(output ? this.state.avOffsetsByDevice[output.deviceId] ?? 0 : this.anonymousMs, output?.label ?? null);
  }

  set(ms: number): void {
    // Preview immediately, but never overwrite the previous speaker during a switch.
    if (this.pending) this.pending.edit = ms;
    else if (this.output) {
      this.state.avOffsetMs = 0;
      this.state.avOffsetsByDevice[this.output.deviceId] = ms;
      this.changed?.();
    } else this.anonymousMs = ms;
    this.apply(ms, this.pending ? null : this.output?.label ?? null);
  }
}
