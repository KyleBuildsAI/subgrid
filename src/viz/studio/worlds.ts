import * as THREE from 'three/webgpu';
import { abs, dot, exp, max, mix, normalView, oneMinus, positionViewDirection, pow, sin, smoothstep, texture, uniform, uv, vec2, vec3 } from 'three/tsl';
import { ease, hash, type StudioScene, type Tint } from './studio';

let map: THREE.DataTexture | undefined;

/** A periodic octave field shared by the oceans, cloud tops and stellar granules. */
export function field(): THREE.DataTexture {
  if (map) return map;
  const res = 256;
  const values = new Float32Array(res * res);
  const bytes = new Uint8Array(values.length);
  for (let cells = 4, amplitude = 0.63; cells <= 128; cells *= 2, amplitude *= 0.67) {
    const samples = Float32Array.from({ length: cells * cells }, (_, i) => hash(cells * 419 + i) - 0.5);
    for (let j = 0; j < res; j++) {
      const t = j * cells / res, v = Math.floor(t);
      const y1 = v * cells, y2 = ((v + 1) % cells) * cells;
      const b = ease(t - v);
      for (let i = 0; i < res; i++) {
        const x = i * cells / res;
        const x1 = Math.floor(x), x2 = (x1 + 1) % cells;
        const a = ease(x - x1);
        const p = samples[y1 + x1] * (1 - a) + samples[y1 + x2] * a;
        const q = samples[y2 + x1] * (1 - a) + samples[y2 + x2] * a;
        values[j * res + i] += (p * (1 - b) + q * b) * amplitude;
      }
    }
  }
  for (let i = 0; i < values.length; i++) bytes[i] = Math.round(255 * Math.max(0, Math.min(1, 0.51 + values[i])));
  map = new THREE.DataTexture(bytes, res, res, THREE.RedFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

type World = 'ocean' | 'star' | 'moon' | 'gas' | 'umbra';
const spheres = new WeakMap<StudioScene, Body[]>();

class Body {
  private readonly tint = uniform(new THREE.Color());
  private readonly detail = uniform(new THREE.Color());
  private readonly glow = uniform(1);
  private readonly drift = uniform(0);
  private readonly mesh: THREE.Mesh;
  constructor(scene: StudioScene, kind: World) {
    const material = new THREE.MeshBasicNodeMaterial();
    const map = field();
    const p = uv().mul(vec2(2, 1));
    const d = texture(map, p).r;
    const clouds = texture(map, p.mul(3).add(vec2(this.drift, 0)).add(d.mul(0.27))).r;
    const fine = texture(map, p.mul(11).add(clouds.mul(0.3))).r;
    const n = normalView;
    const eye = max(dot(n, positionViewDirection), 0.0001);
    const rim = oneMinus(eye).clamp(0, 1);
    const sunlight = dot(n, vec3(-0.89, 0.43, -0.17));
    const lit = smoothstep(-0.14, 0.89, sunlight);
    const base = this.tint;
    const top = this.detail;
    if (kind === 'star') {
      const filaments = exp(abs(d.sub(0.48).add(clouds.mul(0.14))).mul(-19));
      const surface = mix(base, top, clouds.mul(0.49).add(fine.mul(0.35)).add(filaments.mul(0.45)));
      material.colorNode = surface.mul(pow(d.mul(0.66).add(fine.mul(0.86)), 2.1).add(filaments.mul(0.94)).add(rim.mul(0.23))).mul(this.glow);
    } else if (kind === 'umbra') {
      material.colorNode = top.mul(pow(rim, 7)).mul(this.glow).add(base.mul(clouds.mul(0.006)));
    } else {
      const shoreline = smoothstep(0.51, 0.53, d.add(fine.mul(0.09)));
      const weather = smoothstep(0.39, 0.88, clouds.add(fine.mul(0.19)));
      const bands = sin(p.y.mul(92).add(clouds.mul(7)).add(d.mul(4))).mul(0.26).add(0.42);
      const terrain = kind === 'gas' ? mix(base, top, bands.add(fine.mul(0.16)))
        : kind === 'moon' ? top.mul(d.mul(0.8).add(fine.mul(0.74)).mul(weather.mul(0.6).add(0.4)))
        : mix(mix(base.mul(0.26), top, shoreline), vec3(0.86, 0.93, 1), weather.mul(0.91));
      const air = pow(rim, 3.7).mul(lit.mul(1.6).add(0.26));
      const corona = pow(rim, 10).mul(sunlight.add(1)).mul(1.2);
      const ports = smoothstep(0.76, 0.93, fine).mul(shoreline).mul(oneMinus(lit));
      material.colorNode = terrain.mul(lit.mul(1.1).add(0.024))
        .add(base.mul(air)).add(top.mul(corona)).add(top.mul(ports).mul(kind === 'ocean' ? 0.88 : 0)).mul(this.glow);
    }
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 80), material);
    scene.group.add(this.mesh);
  }

  pose(x: number, y: number, z: number, radius: number, tint: Tint, detail: Tint, t: number, level: number) {
    this.mesh.position.set(x, y, z);
    this.mesh.scale.setScalar(radius);
    this.mesh.rotation.set(0.12, t * 0.089, -0.28);
    this.tint.value.copy(tint);
    this.detail.value.copy(detail);
    this.glow.value = level;
    this.drift.value = t * 0.026;
  }
}

export function body(s: StudioScene, index: number, kind: World, x: number, y: number, z: number,
  radius: number, tint: Tint, detail: Tint, t: number, level = 1): void {
  let items = spheres.get(s);
  if (!items) spheres.set(s, items = []);
  const planet = items[index] ??= new Body(s, kind);
  planet.pose(x, y, z, radius, tint, detail, t, level);
}
