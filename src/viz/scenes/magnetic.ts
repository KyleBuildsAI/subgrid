import * as THREE from 'three/webgpu';
import type { VizFrame } from '../frame';
import { createDotMaterial, Ribbon, setColor, type GlowMaterial } from '../ribbon';
import { snapshotSpectrum, type CameraPose, type SceneColors, type VizScene } from '../scene-types';

const LAYERS = 12;
const POINTS = 220;
/** Seconds each layer trails the one in front of it (three frames at 60 Hz). */
const LAYER_DELAY = 0.05;
const SPEC = 48;
/** Shape snapshots kept; the oldest one a layer can ask for is (LAYERS - 1) * LAYER_DELAY old. */
const HISTORY = 256;
/** Shortest spacing between snapshots, so the history always reaches back far enough at any frame rate. */
const MIN_SNAPSHOT_GAP = ((LAYERS - 1) * LAYER_DELAY) / (HISTORY - 2);

/**
 * Per-point constants of the loop: the angle's harmonics and where each point reads the
 * spectrum snapshot (mirrored, bass at the top). Phases are added with the angle-sum identities,
 * so the per-frame loop needs no trigonometry per point.
 */
const SIN1 = new Float64Array(POINTS);
const COS1 = new Float64Array(POINTS);
const SIN2 = new Float64Array(POINTS);
const COS2 = new Float64Array(POINTS);
const SIN3 = new Float64Array(POINTS);
const COS3 = new Float64Array(POINTS);
const SIN5 = new Float64Array(POINTS);
const COS5 = new Float64Array(POINTS);
const SPEC_INDEX = new Uint16Array(POINTS);
const SPEC_NEXT = new Uint16Array(POINTS);
const SPEC_BLEND = new Float64Array(POINTS);
for (let j = 0; j < POINTS; j++) {
  const theta = (j / POINTS) * Math.PI * 2;
  SIN1[j] = Math.sin(theta);
  COS1[j] = Math.cos(theta);
  SIN2[j] = Math.sin(2 * theta);
  COS2[j] = Math.cos(2 * theta);
  SIN3[j] = Math.sin(3 * theta);
  COS3[j] = Math.cos(3 * theta);
  SIN5[j] = Math.sin(5 * theta);
  COS5[j] = Math.cos(5 * theta);
  const x = (Math.abs(theta - Math.PI) / Math.PI) * (SPEC - 1);
  const index = Math.min(SPEC - 1, Math.floor(x));
  SPEC_INDEX[j] = index;
  SPEC_NEXT[j] = Math.min(SPEC - 1, index + 1);
  SPEC_BLEND[j] = x - index;
}

interface ShapeState {
  time: number;
  r0: number;
  a: number;
  b: number;
  pa: number;
  pb: number;
  amp: number;
  spec: Float32Array;
}

function createState(time: number): ShapeState {
  return { time, r0: 2.15, a: 0.11, b: 0.07, pa: 0, pb: 0, amp: 0.4, spec: new Float32Array(SPEC) };
}

/**
 * Stacked, offset echo loops of an organic rounded-triangle shape. Each layer
 * replays the shape a fixed time later, so kicks ripple outward through the stack
 * at the same speed on every display rate.
 */
export class MagneticScene implements VizScene {
  readonly name = 'MAGNETIC';
  readonly group = new THREE.Group();
  readonly fogNear = 14;
  readonly fogFar = 42;
  private readonly ribbons: Ribbon[] = [];
  /** Ring of timestamped snapshots; `head` is the newest. Unused slots sit far in the past. */
  private readonly history: ShapeState[] = Array.from({ length: HISTORY }, () => createState(-1e6));
  private head = 0;
  private readonly echo = createState(0);
  private readonly halo: THREE.Mesh;
  private readonly haloGlow: GlowMaterial;
  private morph = 0;
  private lastKick = 0;

  constructor() {
    for (let i = 0; i < LAYERS; i++) {
      const ribbon = new Ribbon(POINTS, true);
      ribbon.mesh.renderOrder = 20 + LAYERS - i;
      this.ribbons.push(ribbon);
      this.group.add(ribbon.mesh);
    }
    this.haloGlow = createDotMaterial(1.5);
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.haloGlow.material);
    this.halo.position.z = -4;
    this.halo.renderOrder = 5;
    this.group.add(this.halo);
  }

  update(f: VizFrame, t: number, colors: SceneColors, fade: number): void {
    if (f.kickCount !== this.lastKick) {
      // Phase follows the hit, not how far its envelope decayed before this display refreshed.
      // The radius still follows the live kick envelope.
      this.morph += 0.5 * Math.min(4, Math.max(0, f.kickCount - this.lastKick));
      this.lastKick = f.kickCount;
    }
    const energy = 0.45 + 0.55 * f.intensity;
    if (t - this.history[this.head].time >= MIN_SNAPSHOT_GAP) this.head = (this.head + 1) % HISTORY;
    const s = this.history[this.head];
    s.time = t;
    s.r0 = 1.9 + 0.45 * f.sub + 0.55 * f.kick * energy + 0.25 * f.drop;
    s.a = 0.11 + 0.07 * f.bass + 0.04 * Math.sin(t * 0.37);
    s.b = 0.07 + 0.06 * f.mid + 0.03 * Math.sin(t * 0.23 + 1.3);
    s.pa = t * 0.21 + this.morph;
    s.pb = -t * 0.13 + this.morph * 0.6;
    s.amp = 0.35 + 0.8 * energy;
    snapshotSpectrum(f.spectrum, s.spec);

    const drift = t * 0.11 + 0.8;
    const dx = Math.cos(drift) * 0.075;
    const dy = Math.sin(drift) * 0.075;
    const rippleCos = Math.cos(1.7 * t);
    const rippleSin = Math.sin(1.7 * t);
    let cursor = this.head;
    let steps = 0;
    for (let i = 0; i < LAYERS; i++) {
      const delayed = t - i * LAYER_DELAY;
      // Layers only ever look further back, so the search continues where the previous layer stopped.
      while (steps < HISTORY - 1 && this.history[cursor].time > delayed) {
        cursor = (cursor + HISTORY - 1) % HISTORY;
        steps++;
      }
      const h = this.stateAt(cursor, steps, delayed);
      const ribbon = this.ribbons[i];
      const p = ribbon.points;
      const scale = 1 + i * 0.055;
      const spectrum = h.spec;
      const aCos = h.a * Math.cos(h.pa);
      const aSin = h.a * Math.sin(h.pa);
      const bCos = h.b * Math.cos(h.pb);
      const bSin = h.b * Math.sin(h.pb);
      for (let j = 0; j < POINTS; j++) {
        const low = spectrum[SPEC_INDEX[j]];
        const spec = low + (spectrum[SPEC_NEXT[j]] - low) * SPEC_BLEND[j];
        // cos(3θ + pa), cos(2θ + pb) and sin(5θ - 1.7t), expanded so only table lookups remain.
        const lobes = aCos * COS3[j] - aSin * SIN3[j] + bCos * COS2[j] - bSin * SIN2[j] + 0.03 * (SIN5[j] * rippleCos - COS5[j] * rippleSin);
        const r = h.r0 * (1 + lobes) + spec * h.amp;
        p[j * 3] = r * scale * SIN1[j] + dx * i;
        p[j * 3 + 1] = r * scale * COS1[j] + dy * i;
        p[j * 3 + 2] = -i * 0.34;
      }
      const lead = i === 0;
      ribbon.commit(lead ? 0.075 + 0.07 * f.kick : 0.045);
      if (lead) setColor(ribbon.glow.color, colors.hot, 2.4 + 3 * f.kick);
      else setColor(ribbon.glow.color, colors.main, 1.7 * Math.pow(1 - i / LAYERS, 1.25) + 0.1);
      ribbon.glow.opacity.value = fade * (lead ? 1 : 0.95 - (0.5 * i) / LAYERS);
    }

    this.group.rotation.set(Math.sin(t * 0.19) * 0.3, Math.sin(t * 0.15 + 1) * 0.42, t * 0.035);
    this.halo.scale.setScalar(11 + 3 * f.sub + 2 * f.kick);
    setColor(this.haloGlow.color, colors.main, 0.5);
    this.haloGlow.opacity.value = fade * (0.06 + 0.18 * f.sub + 0.14 * f.kick);
  }

  /**
   * The shape as it was at `time`: the snapshot at `index` is the newest one not after it,
   * blended towards the next newer snapshot. `stepsBack` is how far `index` is behind the head.
   */
  private stateAt(index: number, stepsBack: number, time: number): ShapeState {
    const older = this.history[index];
    if (stepsBack === 0) return older;
    const newer = this.history[(index + 1) % HISTORY];
    const gap = newer.time - older.time;
    const w = gap > 0 ? Math.max(0, Math.min(1, (time - older.time) / gap)) : 1;
    const out = this.echo;
    out.r0 = older.r0 + (newer.r0 - older.r0) * w;
    out.a = older.a + (newer.a - older.a) * w;
    out.b = older.b + (newer.b - older.b) * w;
    out.pa = older.pa + (newer.pa - older.pa) * w;
    out.pb = older.pb + (newer.pb - older.pb) * w;
    out.amp = older.amp + (newer.amp - older.amp) * w;
    for (let k = 0; k < SPEC; k++) out.spec[k] = older.spec[k] + (newer.spec[k] - older.spec[k]) * w;
    return out;
  }

  cameraPose(f: VizFrame, t: number, out: CameraPose): void {
    out.position.set(Math.sin(t * 0.1) * 0.6, Math.cos(t * 0.13) * 0.4, 11.5 - 0.6 * f.kick);
    out.target.set(0, 0, -1);
    out.fov = 50;
    out.roll = Math.sin(t * 0.07) * 0.05;
  }
}
