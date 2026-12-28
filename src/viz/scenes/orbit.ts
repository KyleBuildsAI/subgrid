import * as THREE from 'three/webgpu';
import type { VizFrame } from '../frame';
import { createDotMaterial, Ribbon, setColor } from '../ribbon';
import { sampleSnapshot, smoothstep, snapshotSpectrum, type CameraPose, type SceneColors, type VizScene } from '../scene-types';

const RINGS = 30;
const POINTS = 180;
const SPEC = 40;
const SPAWN_Z = -100;
const END_Z = 10;
/** While nothing plays, a ring leaves this often and everything moves at IDLE_RATE of the playing speed. */
const IDLE_RING_SECONDS = 0.7;
const IDLE_RATE = 0.35;

interface RingState {
  active: boolean;
  z: number;
  kind: number;
  downbeat: boolean;
  spin: number;
  spec: Float32Array;
}

/** A longer gap between two updates means the scene was out of the picture. */
const RESUME_SECONDS = 0.1;

/** A tunnel of rings launched on every beat (bar starts glow hot), inside a slowly turning globe of orbit lines. */
export class OrbitScene implements VizScene {
  readonly name = 'ORBIT';
  readonly group = new THREE.Group();
  readonly fogNear = 22;
  readonly fogFar = 105;
  private readonly ribbons: Ribbon[] = [];
  private readonly rings: RingState[] = [];
  private readonly globe = new THREE.Group();
  private readonly glow = createDotMaterial(2.2);
  private readonly corona = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.glow.material);
  private readonly globeMaterials: THREE.LineBasicNodeMaterial[] = [];
  private lastTime = -Infinity;
  private lastBeat = Number.NaN;
  private lastKick = 0;
  private idleTimer = 0;
  private spawnCount = 0;

  constructor() {
    for (let i = 0; i < RINGS; i++) {
      const ribbon = new Ribbon(POINTS, true);
      ribbon.mesh.visible = false;
      this.ribbons.push(ribbon);
      this.group.add(ribbon.mesh);
      this.rings.push({ active: false, z: SPAWN_Z, kind: 0, downbeat: false, spin: 0, spec: new Float32Array(SPEC) });
    }
    // WebGPURenderer has no LineLoop; repeat the first point to close each Line.
    const addLoop = (points: THREE.Vector3[], rotate: (line: THREE.Line) => void) => {
      const material = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...points, points[0]]), material);
      rotate(line);
      line.frustumCulled = false;
      this.globe.add(line);
      this.globeMaterials.push(material);
    };
    const radius = 9.5;
    for (let m = 0; m < 12; m++) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 160; i++) {
        const a = (i / 160) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
      }
      addLoop(pts, (line) => (line.rotation.y = (m / 12) * Math.PI));
    }
    for (const lat of [-0.6, -0.25, 0.25, 0.6]) {
      const r = Math.cos(lat * (Math.PI / 2)) * radius;
      const y = Math.sin(lat * (Math.PI / 2)) * radius;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 160; i++) {
        const a = (i / 160) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
      }
      addLoop(pts, () => undefined);
    }
    this.globe.position.z = -16;
    this.corona.position.z = -20;
    this.group.add(this.globe, this.corona);
  }

  /** Starts a ring `lead` units along its way. Returns its slot, or -1 when every ring is in flight. */
  private spawn(f: VizFrame, downbeat: boolean, lead: number): number {
    const index = this.rings.findIndex((r) => !r.active);
    if (index < 0) return -1;
    const ring = this.rings[index];
    ring.active = true;
    ring.z = SPAWN_Z + lead;
    ring.downbeat = downbeat;
    ring.kind = downbeat ? 1 : this.spawnCount % 4 === 2 ? 2 : 0;
    ring.spin = this.spawnCount * 0.35;
    snapshotSpectrum(f.spectrum, ring.spec);
    this.spawnCount++;
    this.ribbons[index].mesh.visible = true;
    return index;
  }

  update(f: VizFrame, t: number, colors: SceneColors, fade: number): void {
    const period = f.bpm > 0 ? 60 / f.bpm : 0.42;
    const speed = (END_Z - SPAWN_Z) / (8 * period);
    // Back in the picture after a while: the beats that passed meanwhile are not a new one.
    const resumed = t - this.lastTime > RESUME_SECONDS;
    this.lastTime = t;
    const triggered = !resumed && (f.hasGrid ? f.beat !== this.lastBeat : f.kickCount !== this.lastKick);
    this.lastBeat = f.beat;
    this.lastKick = f.kickCount;
    // A new ring starts where it would be had it left exactly on time, so the frame that notices
    // the beat does not decide its position: ring spacing is the same at every display rate.
    let started = -1;
    if (f.playing && triggered) started = this.spawn(f, f.barBeat === 0, f.hasGrid ? speed * f.beatPhase * period : 0);
    if (!f.playing) {
      this.idleTimer += f.dt;
      if (this.idleTimer >= IDLE_RING_SECONDS) {
        this.idleTimer %= IDLE_RING_SECONDS;
        started = this.spawn(f, this.spawnCount % 4 === 0, speed * IDLE_RATE * this.idleTimer);
      }
    }

    const radius = 2.8 + 0.45 * f.sub;
    for (let i = 0; i < RINGS; i++) {
      const ring = this.rings[i];
      const ribbon = this.ribbons[i];
      if (!ring.active) continue;
      if (i !== started) ring.z += speed * f.dt * (f.playing ? 1 : IDLE_RATE);
      if (ring.z > END_Z) {
        ring.active = false;
        ribbon.mesh.visible = false;
        continue;
      }
      const p = ribbon.points;
      const pulse = ring.downbeat ? 0.35 * f.kick : 0;
      const spin = ring.spin + t * 0.1 * (i % 2 === 0 ? 1 : -1);
      for (let j = 0; j < POINTS; j++) {
        const theta = (j / POINTS) * Math.PI * 2;
        let shape = 1;
        if (ring.kind === 1) {
          const c = Math.abs(Math.cos(theta + spin));
          const s = Math.abs(Math.sin(theta + spin));
          shape = 1 / Math.pow(Math.pow(c, 4) + Math.pow(s, 4), 0.25);
        } else if (ring.kind === 2) {
          shape = 1 + 0.14 * Math.cos(3 * (theta + spin));
        }
        const u = Math.abs(theta - Math.PI) / Math.PI;
        const r = (radius + pulse) * shape + sampleSnapshot(ring.spec, u) * 1.15;
        p[j * 3] = Math.sin(theta) * r;
        p[j * 3 + 1] = Math.cos(theta) * r;
        p[j * 3 + 2] = ring.z;
      }
      ribbon.commit((ring.downbeat ? 0.12 : 0.065) * (1 + 0.4 * f.kick));
      if (ring.downbeat) setColor(ribbon.glow.color, colors.hot, 2.6 + 2 * f.kick);
      else setColor(ribbon.glow.color, colors.main, 1.5 + 0.7 * f.intensity);
      ribbon.glow.opacity.value = fade * smoothstep(SPAWN_Z, SPAWN_Z + 25, ring.z) * (1 - smoothstep(3, END_Z, ring.z));
    }

    this.globe.rotation.set(0.35 + Math.sin(t * 0.1) * 0.1, t * 0.06, 0);
    // Keep the orbit centre visible while the first rings are still in the distance.
    this.corona.scale.setScalar(26 + 2 * Math.sin(t * 0.83) + 3 * f.bass);
    this.glow.color.value.copy(colors.main).lerp(colors.hot, 0.08);
    this.glow.opacity.value = fade * (0.085 + 0.035 * f.sub + 0.072 * f.kick);
    const lineOpacity = fade * (0.24 + 0.25 * f.drop + 0.12 * f.kick * f.intensity);
    for (const m of this.globeMaterials) {
      m.color.copy(colors.main).multiplyScalar(1.4);
      m.opacity = lineOpacity;
    }
  }

  cameraPose(f: VizFrame, t: number, out: CameraPose): void {
    out.position.set(Math.sin(t * 0.23) * 0.5, Math.cos(t * 0.19) * 0.35, 10);
    out.target.set(Math.sin(t * 0.11) * 1.5, Math.cos(t * 0.09) * 1.0, -30);
    out.fov = 62 + 5 * f.kick * (0.4 + f.intensity);
    out.roll = Math.sin(t * 0.2) * 0.09;
  }
}
