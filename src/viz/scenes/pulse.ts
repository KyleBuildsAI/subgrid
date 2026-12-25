import * as THREE from 'three/webgpu';
import { mix, pow, uniform, uv } from 'three/tsl';
import type { VizFrame } from '../frame';
import { Ribbon, setColor, type Uniform } from '../ribbon';
import { sampleSnapshot, snapshotSpectrum, type CameraPose, type SceneColors, type VizScene } from '../scene-types';

const BARS = 144;
const SPEC = 72;
const WAVES = 5;
const RING_POINTS = 200;
/** A shockwave leaves at this speed (units per second), slows down by WAVE_SLOWDOWN every second and fades out over WAVE_LIFE seconds. */
const WAVE_SPEED = 7;
const WAVE_SLOWDOWN = 4;
const WAVE_LIFE = 0.8;

interface Shockwave {
  active: boolean;
  /** Radius the wave started from. */
  origin: number;
  age: number;
}

/** Radius of a shockwave at a given age. Closed form, so the ring is in the same place at any frame rate. */
function shockwaveRadius(origin: number, age: number): number {
  return origin + age * (WAVE_SPEED - (WAVE_SLOWDOWN / 2) * age);
}

/** Radial spectrum around a lime knob-disc whose needle sweeps once per bar; kicks fire shockwave rings. */
export class PulseScene implements VizScene {
  readonly name = 'PULSE';
  readonly group = new THREE.Group();
  readonly fogNear = 20;
  readonly fogFar = 60;
  private readonly bars: THREE.InstancedMesh;
  private readonly barMain: Uniform<THREE.Color>;
  private readonly barHot: Uniform<THREE.Color>;
  private readonly barOpacity: Uniform<number>;
  private readonly inner: Ribbon;
  private readonly waves: Ribbon[] = [];
  private readonly waveState: Shockwave[] = [];
  private readonly disc = new THREE.Group();
  private readonly discMaterial: THREE.MeshBasicNodeMaterial;
  private readonly inkMaterial: THREE.MeshBasicNodeMaterial;
  private readonly needle: THREE.Mesh;
  private readonly snapshot = new Float32Array(SPEC);
  private lastKick = 0;

  constructor() {
    const main = uniform(new THREE.Color());
    const hot = uniform(new THREE.Color());
    const opacity = uniform(1);
    const barMaterial = new THREE.MeshBasicNodeMaterial();
    barMaterial.colorNode = mix(main, hot, pow(uv().y, 2.0));
    barMaterial.opacityNode = opacity;
    barMaterial.transparent = true;
    barMaterial.depthWrite = false;
    barMaterial.blending = THREE.AdditiveBlending;
    this.barMain = main as unknown as Uniform<THREE.Color>;
    this.barHot = hot as unknown as Uniform<THREE.Color>;
    this.barOpacity = opacity as unknown as Uniform<number>;
    this.bars = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), barMaterial, BARS);
    this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bars.frustumCulled = false;
    this.bars.renderOrder = 10;
    this.group.add(this.bars);

    this.inner = new Ribbon(RING_POINTS, true);
    this.inner.mesh.renderOrder = 11;
    this.group.add(this.inner.mesh);

    for (let i = 0; i < WAVES; i++) {
      const wave = new Ribbon(RING_POINTS, true);
      wave.mesh.visible = false;
      wave.mesh.renderOrder = 9;
      this.waves.push(wave);
      this.waveState.push({ active: false, origin: 0, age: 0 });
      this.group.add(wave.mesh);
    }

    this.discMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    this.inkMaterial = new THREE.MeshBasicNodeMaterial({ color: 0x050505, transparent: true, depthWrite: false });
    const face = new THREE.Mesh(new THREE.CircleGeometry(1, 128), this.discMaterial);
    face.renderOrder = 12;
    this.needle = new THREE.Mesh(new THREE.PlaneGeometry(0.075, 0.62).translate(0, 0.31, 0), this.inkMaterial);
    this.needle.position.z = 0.01;
    this.needle.renderOrder = 13;
    const hub = new THREE.Mesh(new THREE.CircleGeometry(0.075, 32), this.inkMaterial);
    hub.position.z = 0.02;
    hub.renderOrder = 14;
    this.disc.add(face, this.needle, hub);
    this.disc.position.z = 0.05;
    this.group.add(this.disc);
  }

  update(f: VizFrame, t: number, colors: SceneColors, fade: number): void {
    snapshotSpectrum(f.spectrum, this.snapshot, 0.78);
    const energy = 0.6 + 0.6 * f.intensity;
    const radius = 2.35 + 0.28 * f.sub + 0.32 * f.kick * (0.5 + f.intensity);
    const m = this.bars.instanceMatrix.array as Float32Array;
    const width = ((2 * Math.PI * radius) / BARS) * 0.58;
    for (let k = 0; k < BARS; k++) {
      const a = ((k + 0.5) / BARS) * Math.PI * 2;
      // Bass at top and bottom, highs at the sides: symmetric on both axes even for bass-heavy tracks.
      const u = 1 - Math.abs(Math.cos(a));
      const length = 0.05 + sampleSnapshot(this.snapshot, u) * 2.2 * energy;
      const c = Math.cos(-a);
      const s = Math.sin(-a);
      const e = k * 16;
      m[e] = c * width;
      m[e + 1] = s * width;
      m[e + 2] = 0;
      m[e + 3] = 0;
      m[e + 4] = -s * length;
      m[e + 5] = c * length;
      m[e + 6] = 0;
      m[e + 7] = 0;
      m[e + 8] = 0;
      m[e + 9] = 0;
      m[e + 10] = 1;
      m[e + 11] = 0;
      m[e + 12] = Math.sin(a) * radius;
      m[e + 13] = Math.cos(a) * radius;
      m[e + 14] = 0;
      m[e + 15] = 1;
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.barMain.value.copy(colors.main).multiplyScalar(0.9);
    this.barHot.value.copy(colors.hot).multiplyScalar(1.7 + 1.2 * f.kick);
    this.barOpacity.value = fade;

    this.circle(this.inner, radius - 0.12, 0);
    this.inner.commit(0.06 + 0.04 * f.kick);
    setColor(this.inner.glow.color, colors.hot, 2.2 + 2.5 * f.kick);
    this.inner.glow.opacity.value = fade;

    let started = -1;
    if (f.kickCount !== this.lastKick) {
      this.lastKick = f.kickCount;
      started = this.waveState.findIndex((w) => !w.active);
      if (started >= 0) this.waveState[started] = { active: true, origin: radius, age: 0 };
    }
    for (let i = 0; i < WAVES; i++) {
      const w = this.waveState[i];
      const ribbon = this.waves[i];
      if (!w.active) continue;
      // A wave that starts in this frame has not travelled yet; ageing it here would move it a whole frame, more on a slow display.
      if (i !== started) w.age += f.dt;
      const life = 1 - w.age / WAVE_LIFE;
      if (life <= 0) {
        w.active = false;
        ribbon.mesh.visible = false;
        continue;
      }
      ribbon.mesh.visible = true;
      this.circle(ribbon, shockwaveRadius(w.origin, w.age), -0.1);
      ribbon.commit(0.02 + 0.08 * life);
      setColor(ribbon.glow.color, colors.main, 2.2);
      ribbon.glow.opacity.value = fade * life * life;
    }

    this.disc.scale.setScalar(radius * 0.64 * (1 + 0.04 * f.kick));
    this.discMaterial.color.copy(colors.main).multiplyScalar(0.62 + 0.3 * f.kick);
    this.discMaterial.opacity = fade;
    this.inkMaterial.opacity = fade;
    this.needle.rotation.z = -((f.barBeat + f.beatPhase) / 4) * Math.PI * 2;
    this.group.rotation.z = t * 0.03;
  }

  private circle(ribbon: Ribbon, radius: number, z: number): void {
    const p = ribbon.points;
    for (let j = 0; j < RING_POINTS; j++) {
      const a = (j / RING_POINTS) * Math.PI * 2;
      p[j * 3] = Math.sin(a) * radius;
      p[j * 3 + 1] = Math.cos(a) * radius;
      p[j * 3 + 2] = z;
    }
  }

  cameraPose(f: VizFrame, t: number, out: CameraPose): void {
    out.position.set(Math.sin(t * 0.17) * 0.9, Math.cos(t * 0.13) * 0.5, 9.2 - 0.45 * f.kick);
    out.target.set(0, 0, 0);
    out.fov = 50;
    out.roll = Math.sin(t * 0.11) * 0.04;
  }
}
