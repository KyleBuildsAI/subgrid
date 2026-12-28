import * as THREE from 'three/webgpu';
import { oneMinus, pow, uniform, uv } from 'three/tsl';
import type { VizFrame } from '../frame';
import { Ribbon, setColor, type Uniform } from '../ribbon';
import { snapshotSpectrum, type CameraPose, type SceneColors, type VizScene } from '../scene-types';

const ROWS = 44;
const COLS = 240;
const SPEC = 60;
const SPACING = 0.9;
const FRONT_Z = 4.5;
/** Lines and curtains run past the frame edges (even for the farthest row) so no side edge is visible. */
const HALF_WIDTH = 40;
/** The spectrum spans the centre; beyond it the land is flat. */
const SPECTRUM_HALF_WIDTH = 12;
/** Rows are rebuilt when the landscape height drifts this far from the height they were built with. */
const HEIGHT_TOLERANCE = 0.01;

/**
 * Per-column constants: position, the bell that flattens the land towards the sides and where
 * the column reads a row's spectrum snapshot. None of them changes after start-up.
 */
const COLUMN_X = new Float32Array(COLS);
const COLUMN_BELL = new Float32Array(COLS);
const SPEC_INDEX = new Uint16Array(COLS);
const SPEC_NEXT = new Uint16Array(COLS);
const SPEC_BLEND = new Float32Array(COLS);
for (let j = 0; j < COLS; j++) {
  const x = -HALF_WIDTH + (2 * HALF_WIDTH * j) / (COLS - 1);
  COLUMN_X[j] = x;
  COLUMN_BELL[j] = Math.exp(-Math.pow(x / 6.8, 2));
  const at = Math.pow(Math.min(1, Math.abs(x) / SPECTRUM_HALF_WIDTH), 0.85) * (SPEC - 1);
  const index = Math.min(SPEC - 1, Math.floor(at));
  SPEC_INDEX[j] = index;
  SPEC_NEXT[j] = Math.min(SPEC - 1, index + 1);
  SPEC_BLEND[j] = at - index;
}

/**
 * Spectrogram landscape: each 16th note a new spectrum line appears at the
 * front and recedes; black curtains under each line hide the ones behind.
 *
 * A row's shape only changes when a new row arrives, so the rows are built then and the
 * continuous motion between arrivals is one transform on their parent: z for the scroll, a
 * y scale for the breathing height. Only the front row, which carries the kick, is rebuilt
 * every frame. That keeps the per-frame cost flat at any display rate.
 */
export class GridScene implements VizScene {
  readonly name = 'GRID';
  readonly group = new THREE.Group();
  readonly fogNear = 9;
  readonly fogFar = 44;
  private readonly rows = new THREE.Group();
  private readonly lines: Ribbon[] = [];
  private readonly curtains: THREE.BufferAttribute[] = [];
  private readonly curtainMaterial: THREE.MeshBasicNodeMaterial;
  private readonly history: Float32Array[] = [];
  private head = 0;
  private elapsed = 0;
  private readonly bins = new Float32Array(SPEC);
  private readonly sum = new Float32Array(SPEC);
  /** Landscape height the rows were last built with; 0 until the first build. */
  private builtHeight = 0;
  private readonly horizonColor: Uniform<THREE.Color>;
  private readonly horizonOpacity: Uniform<number>;

  constructor() {
    this.curtainMaterial = new THREE.MeshBasicNodeMaterial({ color: 0x000000, transparent: true, depthWrite: true });
    this.curtainMaterial.side = THREE.DoubleSide;
    for (let r = 0; r < ROWS; r++) {
      this.history.push(new Float32Array(SPEC));
      const line = new Ribbon(COLS, false);
      line.mesh.renderOrder = (ROWS - r) * 2 + 1;
      this.lines.push(line);
      this.rows.add(line.mesh);

      const geometry = new THREE.BufferGeometry();
      const position = new THREE.BufferAttribute(new Float32Array(COLS * 2 * 3), 3);
      position.setUsage(THREE.DynamicDrawUsage);
      const index: number[] = [];
      for (let j = 0; j < COLS - 1; j++) {
        const a = j * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      geometry.setAttribute('position', position);
      geometry.setIndex(index);
      const curtain = new THREE.Mesh(geometry, this.curtainMaterial);
      curtain.frustumCulled = false;
      curtain.renderOrder = (ROWS - r) * 2;
      this.curtains.push(position);
      this.rows.add(curtain);
    }
    this.group.add(this.rows);

    const color = uniform(new THREE.Color());
    const opacity = uniform(0.3);
    const horizonMaterial = new THREE.MeshBasicNodeMaterial();
    horizonMaterial.colorNode = color;
    horizonMaterial.opacityNode = opacity.mul(pow(oneMinus(uv().y), 2.5));
    horizonMaterial.transparent = true;
    horizonMaterial.depthWrite = false;
    horizonMaterial.blending = THREE.AdditiveBlending;
    horizonMaterial.fog = false;
    // A low band of light sitting on the horizon behind the farthest rows.
    const horizon = new THREE.Mesh(new THREE.PlaneGeometry(120, 7), horizonMaterial);
    horizon.position.set(0, 1.5, -40);
    horizon.renderOrder = 1;
    this.group.add(horizon);
    this.horizonColor = color as unknown as Uniform<THREE.Color>;
    this.horizonOpacity = opacity as unknown as Uniform<number>;
  }

  update(f: VizFrame, t: number, colors: SceneColors, fade: number): void {
    const interval = f.bpm > 0 ? 60 / f.bpm / 4 : 0.085;
    // Sample each sixteenth over its actual duration. A single frame at its end aliases
    // a snare or a rapidly moving peak into a different ridge at different refresh rates.
    let remaining = Math.min(t, f.dt) * (f.playing ? 1 : 0.35);
    let arrived = false;
    snapshotSpectrum(f.spectrum, this.bins, 0.85);
    while (remaining > 0) {
      const dt = Math.max(0, Math.min(remaining, interval - this.elapsed));
      for (let i = 0; i < SPEC; i++) this.sum[i] += this.bins[i] * dt;
      this.elapsed += dt;
      remaining -= dt;
      if (this.elapsed < interval - 1e-9) break;
      this.head = (this.head + 1) % ROWS;
      const row = this.history[this.head];
      for (let i = 0; i < SPEC; i++) row[i] = this.sum[i] / this.elapsed;
      this.sum.fill(0);
      this.elapsed = 0;
      arrived = true;
    }
    const frac = this.elapsed / interval;
    const height = 2.0 + 1.9 * f.intensity;
    this.curtainMaterial.opacity = fade;

    if (arrived || this.builtHeight === 0 || Math.abs(height / this.builtHeight - 1) > HEIGHT_TOLERANCE) {
      this.builtHeight = height;
      for (let r = 1; r < ROWS; r++) this.buildRow(r, 0);
    }
    // The parent's y scale turns the built height into the current one; the kick lift of the
    // front row is not part of that height, so it is divided by the scale to stay absolute.
    const stretch = height / this.builtHeight;
    this.buildRow(0, (0.3 * f.kick) / stretch);
    this.rows.position.z = -frac * SPACING;
    this.rows.scale.y = stretch;

    for (let r = 0; r < ROWS; r++) {
      const line = this.lines[r];
      if (r === 0) setColor(line.glow.color, colors.hot, 2.6 + 2.5 * f.kick);
      else setColor(line.glow.color, colors.main, 2.0 * Math.pow(1 - r / ROWS, 1.4) + 0.15);
      line.glow.opacity.value = fade;
    }

    this.horizonColor.value.copy(colors.main);
    this.horizonOpacity.value = fade * (0.08 + 0.22 * f.sub + 0.3 * f.drop);
  }

  /** Writes one row's line and curtain at the built height. `lift` raises the row's centre (front row on a kick). */
  private buildRow(r: number, lift: number): void {
    const data = this.history[(this.head - r + ROWS) % ROWS];
    const z = FRONT_Z - r * SPACING;
    const line = this.lines[r];
    const p = line.points;
    const curtain = this.curtains[r].array as Float32Array;
    const height = this.builtHeight;
    for (let j = 0; j < COLS; j++) {
      const x = COLUMN_X[j];
      const low = data[SPEC_INDEX[j]];
      const v = low + (data[SPEC_NEXT[j]] - low) * SPEC_BLEND[j];
      const y = (v * height + lift) * COLUMN_BELL[j];
      p[j * 3] = x;
      p[j * 3 + 1] = y;
      p[j * 3 + 2] = z;
      curtain[j * 6] = x;
      curtain[j * 6 + 1] = y - 0.02;
      curtain[j * 6 + 2] = z - 0.03;
      curtain[j * 6 + 3] = x;
      curtain[j * 6 + 4] = -3;
      curtain[j * 6 + 5] = z - 0.03;
    }
    this.curtains[r].needsUpdate = true;
    line.commit(0.055 - r * 0.0006);
  }

  cameraPose(f: VizFrame, t: number, out: CameraPose): void {
    out.position.set(Math.sin(t * 0.08) * 1.2, 3.4 - 0.15 * f.kick, 9.5);
    out.target.set(0, 0.5, -14);
    out.fov = 55;
    out.roll = Math.sin(t * 0.09) * 0.03;
  }
}
