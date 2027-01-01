import * as THREE from 'three/webgpu';
import { abs, dot, exp, max, mix, normalView, oneMinus, positionGeometry, positionViewDirection, pow, sin, smoothstep, texture, uniform, vec3 } from 'three/tsl';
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
    // Project from all three axes in local space. No polar pinch, longitude
    // seam or mirrored storm abruptly appearing as a ball rotates past camera.
    const p = positionGeometry.normalize();
    const w = p.mul(p);
    const d = texture(map, p.xy.mul(0.74)).r.mul(w.z)
      .add(texture(map, p.yz.mul(0.74)).r.mul(w.x))
      .add(texture(map, p.xz.mul(0.74)).r.mul(w.y));
    const drift = this.drift.add(p.y.mul(3).sin().mul(0.064));
    const flow = p.mul(2.4).add(d.mul(0.19)).add(vec3(drift, 0, this.drift.mul(0.74)));
    const clouds = texture(map, flow.xy).r.mul(w.z).add(texture(map, flow.yz).r.mul(w.x))
      .add(texture(map, flow.xz).r.mul(w.y));
    const fine = texture(map, p.xz.mul(8.9).add(p.y.mul(4.52)).add(clouds.mul(0.42))).r;
    const micro = texture(map, p.yx.mul(29.1).sub(p.z.mul(19.7)).add(fine.mul(0.31))).r;
    const n = normalView;
    const eye = max(dot(n, positionViewDirection), 0.0001);
    const rim = oneMinus(eye).clamp(0, 1);
    const sunlight = dot(n, vec3(-0.89, 0.43, -0.17));
    const lit = smoothstep(-0.14, 0.89, sunlight);
    const base = this.tint;
    const top = this.detail;
    if (kind === 'star') {
      const filaments = exp(abs(d.sub(0.51).add(clouds.mul(0.13)).sub(fine.mul(0.1))).mul(-39));
      const core = clouds.mul(0.42).add(fine.mul(0.36)).add(micro.mul(0.28));
      const granules = smoothstep(0.43, 0.89, core);
      const surface = mix(base, top, core.mul(0.54).add(filaments.mul(0.41)));
      const glow = core.mul(0.56).add(granules.mul(1.38)).add(filaments.mul(0.94)).add(rim.mul(0.26));
      const spots = smoothstep(0.18, 0.42, d.add(fine.mul(0.17)));
      material.colorNode = surface.mul(glow).mul(spots.mul(0.83).add(0.17))
        .add(top.mul(pow(rim, 6).mul(0.71))).mul(this.glow);
    } else if (kind === 'umbra') {
      material.colorNode = top.mul(pow(rim, 7)).mul(this.glow).add(base.mul(clouds.mul(0.006)));
    } else {
      const shoreline = smoothstep(0.51, 0.53, d.add(fine.mul(0.09)));
      const weather = smoothstep(0.39, 0.88, clouds.add(fine.mul(0.19)));
      const latitude = p.y.add(clouds.sub(0.5).mul(0.047)).add(fine.mul(0.016));
      const belts = sin(latitude.mul(56).add(d.mul(7))).mul(0.24).add(0.42);
      const bands = belts.add(sin(latitude.mul(283).add(fine.mul(1.53))).mul(0.091)).add(micro.mul(0.14));
      const storms = smoothstep(0.53, 0.87, clouds.mul(0.74).add(fine.mul(0.31)));
      const terrain = kind === 'gas' ? mix(mix(base, top, bands), vec3(0.88, 0.84, 0.76), storms.mul(0.74))
        : kind === 'moon' ? top.mul(d.mul(0.8).add(fine.mul(0.74)).mul(weather.mul(0.6).add(0.4)))
        : mix(mix(base.mul(0.26), top, shoreline), vec3(0.86, 0.93, 1), weather.mul(0.91));
      const air = pow(rim, 3.7).mul(lit.mul(1.38).add(0.23));
      const umbra = kind === 'gas'
        ? oneMinus(smoothstep(0.16, 0.32, latitude).mul(oneMinus(smoothstep(0.36, 0.43, latitude))).mul(0.48))
        : oneMinus(smoothstep(0.37, 0.55, d).mul(weather).mul(0.13));
      const corona = pow(rim, 10).mul(sunlight.add(1)).mul(1.2);
      const ports = smoothstep(0.76, 0.93, fine).mul(shoreline).mul(oneMinus(lit));
      material.colorNode = terrain.mul(lit.mul(1.17).add(0.071)).mul(umbra)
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
