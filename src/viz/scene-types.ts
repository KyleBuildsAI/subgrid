import * as THREE from 'three/webgpu';
import type { VizFrame } from './frame';

export interface SceneColors {
  main: THREE.Color;
  hot: THREE.Color;
  deep: THREE.Color;
  background: THREE.Color;
}

export interface CameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  roll: number;
}

export function createPose(): CameraPose {
  return { position: new THREE.Vector3(0, 0, 10), target: new THREE.Vector3(), fov: 50, roll: 0 };
}

export interface VizScene {
  /** Scale the shared lens separation for subpixel features. Defaults to one. */
  readonly rgbShiftFactor?: number;
  readonly name: string;
  readonly group: THREE.Group;
  readonly fogNear: number;
  readonly fogFar: number;
  /** `fade` is 0..1 during scene transitions; scenes scale their opacity by it. */
  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void;
  cameraPose(frame: VizFrame, time: number, out: CameraPose): void;
}

/** Linear lookup into a small spectrum snapshot, u in 0..1. */
export function sampleSnapshot(data: Float32Array, u: number): number {
  const x = Math.max(0, Math.min(1, u)) * (data.length - 1);
  const i = Math.floor(x);
  const t = x - i;
  return data[i] + ((data[Math.min(data.length - 1, i + 1)] ?? data[i]) - data[i]) * t;
}

/** Copies the live 128-band spectrum into a smaller snapshot, emphasising lows. */
export function snapshotSpectrum(spectrum: Float32Array, out: Float32Array, reach = 0.9): void {
  for (let k = 0; k < out.length; k++) {
    const u = Math.pow(k / (out.length - 1), 1.25) * reach;
    const x = u * (spectrum.length - 1);
    const i = Math.floor(x);
    const t = x - i;
    out[k] = spectrum[i] + ((spectrum[Math.min(spectrum.length - 1, i + 1)] ?? 0) - spectrum[i]) * t;
  }
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
