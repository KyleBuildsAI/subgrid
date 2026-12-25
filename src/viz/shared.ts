import * as THREE from 'three/webgpu';
import type { VizFrame } from './frame';
import { createDotMaterial, setColor, type GlowMaterial } from './ribbon';
import type { SceneColors } from './scene-types';

const DUST = 650;

/** Drifting motes that get thrown outward by kicks. Present in every scene. */
export class Dust {
  readonly mesh: THREE.InstancedMesh;
  private readonly glow: GlowMaterial;
  private readonly pos = new Float32Array(DUST * 3);
  private readonly vel = new Float32Array(DUST * 3);
  private readonly size = new Float32Array(DUST);
  private lastKick = 0;

  constructor() {
    this.glow = createDotMaterial(1.8);
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.glow.material, DUST);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < DUST; i++) {
      this.pos[i * 3] = (Math.random() * 2 - 1) * 15;
      this.pos[i * 3 + 1] = (Math.random() * 2 - 1) * 9;
      this.pos[i * 3 + 2] = -32 + Math.random() * 38;
      this.vel[i * 3] = (Math.random() * 2 - 1) * 0.08;
      this.vel[i * 3 + 1] = 0.05 + Math.random() * 0.12;
      this.size[i] = 0.025 + Math.pow(Math.random(), 3) * 0.09;
    }
  }

  update(f: VizFrame, colors: SceneColors): void {
    const dt = f.dt;
    const kicked = f.kickCount !== this.lastKick;
    this.lastKick = f.kickCount;
    const impulse = kicked ? 2.4 * f.kick * (0.4 + f.intensity) : 0;
    const damp = Math.exp(-dt * 2.2);
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const grow = 1 + f.high * 1.4 + f.kick * 0.6;
    for (let i = 0; i < DUST; i++) {
      const o = i * 3;
      if (impulse > 0) {
        const x = this.pos[o];
        const y = this.pos[o + 1];
        const d = Math.hypot(x, y) + 0.5;
        this.vel[o] += (x / d) * impulse;
        this.vel[o + 1] += (y / d) * impulse;
      }
      // Horizontal motion dies out; vertical motion relaxes back to a slow upward drift.
      this.vel[o] *= damp;
      this.vel[o + 1] = this.vel[o + 1] * damp + (1 - damp) * 0.12;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      if (this.pos[o] > 15) this.pos[o] -= 30;
      else if (this.pos[o] < -15) this.pos[o] += 30;
      if (this.pos[o + 1] > 9) this.pos[o + 1] -= 18;
      else if (this.pos[o + 1] < -9) this.pos[o + 1] += 18;
      const s = this.size[i] * grow;
      const e = i * 16;
      m[e] = s;
      m[e + 1] = 0;
      m[e + 2] = 0;
      m[e + 3] = 0;
      m[e + 4] = 0;
      m[e + 5] = s;
      m[e + 6] = 0;
      m[e + 7] = 0;
      m[e + 8] = 0;
      m[e + 9] = 0;
      m[e + 10] = 1;
      m[e + 11] = 0;
      m[e + 12] = this.pos[o];
      m[e + 13] = this.pos[o + 1];
      m[e + 14] = this.pos[o + 2];
      m[e + 15] = 1;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    setColor(this.glow.color, colors.main, 1.8);
    this.glow.opacity.value = 0.35 + 0.35 * f.intensity;
  }
}

/** Large faint orbit ellipses behind everything, after the reference poster's line work. */
export class Backdrop {
  readonly group = new THREE.Group();
  private readonly materials: THREE.LineBasicNodeMaterial[] = [];
  private readonly base: number[] = [];

  constructor() {
    const specs = [
      { rx: 15, ry: 8.5, tilt: 0.0 },
      { rx: 20, ry: 11, tilt: 0.12 },
      { rx: 26, ry: 14, tilt: -0.08 },
      { rx: 11, ry: 17, tilt: 0.3 },
      { rx: 17, ry: 24, tilt: -0.25 },
      { rx: 33, ry: 18, tilt: 0.05 },
    ];
    for (const [index, s] of specs.entries()) {
      // WebGPURenderer has no LineLoop; a Line whose last point repeats the first closes it.
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 256; i++) {
        const a = (i / 256) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * s.rx, Math.sin(a) * s.ry, 0));
      }
      const material = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), material);
      line.rotation.z = s.tilt;
      line.position.z = -26 - index * 2;
      line.frustumCulled = false;
      this.group.add(line);
      this.materials.push(material);
      this.base.push(0.05 + (index % 3) * 0.015);
    }
  }

  update(f: VizFrame, time: number, colors: SceneColors): void {
    this.group.rotation.z = Math.sin(time * 0.03) * 0.08;
    this.group.scale.setScalar(1 + 0.03 * f.kick * f.intensity);
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].color.copy(colors.main);
      this.materials[i].opacity = this.base[i] * (1 + 1.5 * f.drop + 0.8 * f.sub);
    }
  }
}
