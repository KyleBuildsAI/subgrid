import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, dot,
  exp, float, Fn, fract, fwidth, length, max, min, mix, normalize, oneMinus, positionGeometry,
  reflect, refract, select, sin, smoothstep, sqrt, texture, uniform, varying, varyingProperty,
  vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector, type Vector2 } from './screen';

// Coordinates local to the prism. The two triangular ends are parallel to XY.
const R = 1.23;
const TOP = R * Math.sqrt(3);
const HALF = 1.058;
const COS = Math.sqrt(0.75);
const D = R * COS;
const IOR = 1.49;
const V = THREE.Vector3;
const AXIS = new V(0, 1, 0);
const WHITE = new THREE.Color(1, 1, 1);
const IN = new V(-COS, 0.5, 0);
const OUT = new V(COS, 0.5, 0);
const SOURCE = new V(-3.67, 0.213, 0.16);

function square(x: Scalar) { return x.mul(x); }
function soft(x: Scalar, k: number) { return exp(square(x).mul(-k)); }

/** Black slate with several strata, crushed seams and occasional hard inclusions.
 * Store the local slopes in the same mip chain as the grain. */
function* stone() {
  let seed = 0x10954;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const grain = new Float32Array(512 * 512);
  for (let i = 0; i < grain.length; i++) {
    if (!(i % 8192)) yield;
    grain[i] = random() - 0.5;
  }
  function noise(x: number, y: number, n: number) {
    const i = Math.floor(x * n), j = Math.floor(y * n), m = n - 1;
    const a = ease(0, 1, x * n - i), b = ease(0, 1, y * n - j);
    const l = i & m, r = (i + 1) & m, hi = (j & m) << 9, lo = ((j + 1) & m) << 9;
    const u = (1 - a) * grain[l + hi] + a * grain[r + hi];
    const v = (1 - a) * grain[l + lo] + a * grain[r + lo];
    return u + (v - u) * b;
  }
  const size = 768;
  const z = new Float32Array(size ** 2);
  const tex = new Uint8ClampedArray(size ** 2 * 4);
  for (let y = 0; y < size; y++) {
    if (!(y % 2)) yield;
    for (let x = 0; x < size; x++) {
      const k = y * size + x, u = x / size, v = y / size;
      const grit = random() - 0.5;
      const dx = noise(u, v, 32) * 0.016 + noise(u, v, 128) * 0.004;
      const a = u + dx + 0.068 * noise(v, u, 4), b = v + dx + 0.118 * noise(u, v, 4);
      const layer = noise(a, b, 8) + 0.31 * noise(a, b, 16) + 0.114 * noise(a, b, 32);
      const rock = noise(a, b, 64) + 0.63 * noise(a, b, 128) + 0.49 * noise(u, v, 256);
      const fleck = noise(v, u, 512) + 0.61 * grit;
      const vein = Math.exp(-1610 * (layer + 0.1) ** 2);
      z[k] = Math.floor((layer + 0.017 * rock) * 8) * 0.148 + rock * 0.145 + fleck * 0.073 - vein * 0.087;
      tex[4 * k] = 123 + 128 * layer + 65 * rock + 42 * fleck + 54 * vein;
      tex[4 * k + 1] = 94 + 147 * fleck + 76 * rock + 108 * grit;
    }
  }
  for (let y = 0; y < size; y++) {
    if (!(y % 24)) yield;
    const above = ((y + size - 1) % size) * size, below = ((y + 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const k = y * size + x;
      tex[4 * k + 2] = 128 + (z[k + (x === 0 ? size - 1 : -1)] - z[k + (x === size - 1 ? 1 - size : 1)]) * 593;
      tex[4 * k + 3] = 128 + (z[above + x] - z[below + x]) * 593;
    }
  }
  const map = new THREE.DataTexture(new Uint8Array(tex.buffer), size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.generateMipmaps = map.needsUpdate = true;
  return map;
}

/** Cut both end bevels into the actual silhouette. The same fissures must travel
 * with the glass as it turns, including those that disappear round the edge. */
function* lap() {
  const slate = yield* stone();
  let seed = 93527;
  const rand = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const centre = new V(0, TOP / 3, 0);
  const ends = [new V(-R, 0, 0), new V(R, 0, 0), new V(0, TOP, 0)];
  const path: THREE.Vector3[] = [];
  const bevel: number[] = [];
  const chips: number[][] = [[], []];
  const cuts = [
    [[0.122, 0.026, 0.054], [0.612, 0.028, 0.021], [0.91, 0.014, 0.051]],
    [[0.203, 0.033, 0.033], [0.716, 0.018, 0.057], [0.781, 0.009, 0.021]],
    [[0.089, 0.02, 0.021], [0.369, 0.028, 0.071], [0.871, 0.013, 0.026]],
  ];
  for (let i = 0; i < 3; i++) {
    const a = ends[i], b = ends[(i + 1) % 3], c = ends[(i + 2) % 3];
    const corner = 0.014;
    for (let j = 0; j < 344; j++) {
      const u = j / 336;
      const p = j < 336 ? a.clone().lerp(b, corner + u * (1 - 2 * corner))
        : b.clone().lerp(a, corner).lerp(b.clone().lerp(c, corner), (j - 336) / 8);
      path.push(p);
      bevel.push(j < 336 ? 0 : 0.45);
      for (let side = 0; side <= 1; side++) {
        let wear = 0;
        for (const [l, w, d] of cuts[(i + side) % 3]) {
          const f = (u - l) / w;
          if (Math.abs(f) < 1) wear += d * Math.sqrt(1 - f * f) * (0.7 + 0.31 * rand());
        }
        chips[side].push(wear + (rand() < 0.047 ? 0.012 * rand() : 0.0004 * rand()));
      }
    }
    yield;
  }
  const total = path.length;
  const points = new Float32Array(64 * total * 3);
  const finish = new Float32Array(points.length / 3);
  let count = 0;
  const cross = new V(), edge = new V(), tmp = new V();
  function triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, gloss: number) {
    const n = cross.subVectors(b, a).cross(edge.subVectors(c, a));
    const flip = n.dot(tmp.subVectors(a, centre)) < 0;
    a.toArray(points, count * 3);
    (flip ? c : b).toArray(points, count * 3 + 3);
    (flip ? b : c).toArray(points, count * 3 + 6);
    finish.fill(gloss, count, count + 3);
    count += 3;
  }
  const join = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, finish: number) => {
    triangle(a, b, d, finish);
    triangle(b, c, d, finish);
  };
  for (let side = 0; side < 2; side++) {
    const sign = side === 0 ? 1 : -1;
    const cap = centre.clone().setZ(HALF * sign);
    function sample(i: number) {
      const w = chips[side][i];
      // Interior and exterior scars break away at different angles.
      const flake = w * (0.517 + 0.316 * Math.sin(i * 2.79 + side) + 0.103 * Math.cos(i * 0.67));
      const rim = (shrink: number, inset: number) =>
        path[i].clone().lerp(centre, shrink / (TOP / 3)).setZ((HALF - inset) * sign);
      return [
        rim(0.026 + w, 0), rim(0.021 + 0.47 * w + flake * 0.457, 0.002 + 0.44 * flake),
        rim(0.003 + 0.379 * (w - flake), 0.02 + 0.42 * w + 0.534 * flake), rim(0, 0.026 + w),
        path[i],
      ];
    }
    const start = sample(0);
    let p = start;
    for (let i = 0; i < total; i++) {
      if (!(i % 64)) yield;
      const j = (i + 1) % total;
      const q = j ? sample(j) : start;
      triangle(cap, p[0], q[0], 0);
      const wear = Math.min(1, (chips[side][i] + chips[side][j]) * 16);
      for (let k = 0; k < 4; k++) {
        const grade = k === 3 ? bevel[i] : (k === 1 ? 0.44 : 0.28) + wear * 0.56;
        join(p[k], q[k], q[k + 1], p[k + 1], grade);
      }
      p = q;
    }
  }
  if (count > finish.length) throw Error('Insufficient space for the bevels');
  const glass = new THREE.BufferGeometry();
  glass.setAttribute('position', new THREE.BufferAttribute(points.slice(0, count * 3), 3));
  glass.setAttribute('cut', new THREE.BufferAttribute(finish.slice(0, count), 1));
  glass.computeVertexNormals();
  yield;
  const dust = new THREE.InstancedBufferGeometry();
  const plane = new THREE.PlaneGeometry(2, 2);
  dust.setIndex(plane.index);
  dust.setAttribute('position', plane.getAttribute('position'));
  const pointsInBeam = new Float32Array(1300 * 4);
  for (let i = 0; i < pointsInBeam.length; i++) pointsInBeam[i] = rand();
  dust.setAttribute('speck', new THREE.InstancedBufferAttribute(pointsInBeam, 4));
  dust.instanceCount = pointsInBeam.length / 4;
  return { glass, slate, dust };
}

const optics = sceneModel(lap);

/** The next crossing of one of the five polished planes from inside the glass.
 * Inward rays can start on a boundary, so reject back-facing planes explicitly. */
const facet = Fn(([origin, ray]: [Vector, Vector]) => {
  const t = float(1000).toVar(), surface = vec3(0, -1, 0).toVar();
  for (const [x, y, z, offset] of [
    [0, -1, 0, 0], [0, 0, 1, HALF], [0, 0, -1, HALF], [-COS, 0.5, 0, D], [COS, 0.5, 0, D],
  ]) {
    const n = vec3(x, y, z);
    const dn = dot(n, ray);
    const dist = float(offset).sub(dot(n, origin)).max(0).div(max(dn, 0.00001));
    const u = select(dn.greaterThan(0.00001), dist, float(1000)).toVar();
    surface.assign(select(u.lessThan(t), n, surface));
    t.assign(min(t, u));
  }
  return vec4(surface, t);
}).setLayout({ name: 'nextPrismFace', type: 'vec4', inputs: [
  { name: 'origin', type: 'vec3' }, { name: 'ray', type: 'vec3' },
] });

/** Shortest separation of a viewing ray and a piece of the laser, plus distance along it. */
const close = Fn(([eye, direction, limit, a, b]: [Vector, Vector, Scalar, Vector, Vector]) => {
  const u = a.sub(eye), v = b.sub(a);
  const delta = v.sub(direction.mul(dot(direction, v)));
  const along = clamp(dot(u, delta).negate().div(max(dot(delta, delta), 0.00001)), 0, 1);
  const x = u.add(v.mul(along));
  const d = x.sub(direction.mul(clamp(dot(direction, x), 0, limit))).toVar();
  return vec2(dot(d, d), along);
}).setLayout({ name: 'prismBeamGap', type: 'vec2', inputs: [
  { name: 'eye', type: 'vec3' }, { name: 'direction', type: 'vec3' },
  { name: 'limit', type: 'float' }, { name: 'a', type: 'vec3' }, { name: 'b', type: 'vec3' },
] });

function refractInto(out: THREE.Vector3, v: THREE.Vector3, n: THREE.Vector3, ratio: number) {
  const cos = v.dot(n);
  return out.copy(v).multiplyScalar(ratio)
    .addScaledVector(n, -(cos * ratio + Math.sqrt(1 - ratio * ratio * (1 - cos * cos))));
}

export class PrismScene implements VizScene {
  static readonly prepare = optics.prepare;
  readonly name = 'PRISM';
  readonly group = new THREE.Group();
  readonly rgbShiftFactor = 0.035;
  readonly fogNear = 2;
  readonly fogFar = 18;
  private readonly hit = new Reaction();
  private readonly model = optics.get();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly time = uniform(new THREE.Vector4());
  private readonly turn = uniform(new THREE.Vector4());
  private readonly spark = uniform(new THREE.Vector4());
  private readonly start = uniform(new V());
  private readonly enter = uniform(new V());
  private readonly leave = uniform(new V());
  private readonly outgoing = uniform(new V());
  private readonly beam = new V();
  private readonly inner = new V();
  private readonly inward = OUT.clone().negate();
  private readonly fade = uniform(1);
  private readonly paint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly glass: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
  private readonly solid: THREE.Material[];
  private last = -Infinity;
  private drop = -Infinity;
  private kick = -Infinity;
  private snap = -Infinity;

  constructor() {
    const back = screenPlate('PRISM black slate and scattered light', () => this.room(), 10);
    back.geometry.setAttribute('color', this.paint.setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true, fog: false, side: THREE.FrontSide, depthWrite: true,
    });
    mat.name = 'PRISM flint glass';
    mat.fragmentNode = Fn(() => this.crystal())();
    this.glass = new THREE.Mesh(this.model.glass, mat);
    this.glass.renderOrder = 11;
    this.solid = [back.material as THREE.Material, mat];
    for (const material of this.solid) material.blending = THREE.NoBlending;
    this.group.add(back, this.glass, this.motes());
  }

  private local(p: Vector) {
    const c = this.turn.x, s = this.turn.y;
    return vec3(c.mul(p.x).sub(s.mul(p.z)), p.y, s.mul(p.x).add(c.mul(p.z))).toVar();
  }

  private world(p: Vector) {
    const c = this.turn.x, s = this.turn.y;
    return vec3(c.mul(p.x).add(s.mul(p.z)), p.y, c.mul(p.z).sub(s.mul(p.x))).toVar();
  }

  /** Only the attack moves through the material. Keep the light source on in silence. */
  private pulse(x: Scalar) {
    return soft(x.sub(this.spark.x), 6.18).mul(this.spark.y);
  }

  private fanColour(t: Scalar) {
    return mix(mix(this.side, this.main, smoothstep(0.145, 0.507, t)), this.hot, smoothstep(0.649, 1, t));
  }

  private fanCoords(p: Vector) {
    const d = p.sub(this.leave);
    const u = normalize(this.outgoing.xz);
    const x = dot(d.xz, u).toVar(), z = d.x.mul(u.y).sub(d.z.mul(u.x));
    const slope = this.outgoing.y.div(length(this.outgoing.xz));
    const span = this.spark.z.mul(x.max(0)).add(0.018);
    const w = d.y.sub(slope.mul(x)).div(span).mul(0.5).add(0.5);
    return vec3(x, w, z).toVar();
  }

  private fan(eye: Vector, ray: Vector, limit: Scalar) {
    const axis = this.outgoing.xz;
    const to = this.leave.xz.sub(eye.xz);
    const gap = to.x.mul(axis.y).sub(to.y.mul(axis.x));
    const den = ray.x.mul(axis.y).sub(ray.z.mul(axis.x));
    const distance = clamp(gap.div(max(0.0001, den)), 0, limit);
    const p = eye.add(ray.mul(distance)).toVar();
    const q = this.fanCoords(p);
    const x = q.x, u = q.y;
    const mask = smoothstep(-0.013, 0.035, min(u, oneMinus(u))).mul(smoothstep(-0.04, 0.045, x))
      .mul(soft(q.z, 1650)).mul(smoothstep(-0.007, 0.018, p.y));
    const grain = texture(this.model.slate, vec2(u.mul(0.252), 0.239)).toVar();
    const fine = soft(u.sub(0.976), 7292).mul(0.956).add(soft(u.sub(0.178), 2262).mul(0.703))
      .add(soft(u.sub(0.505), 1751).mul(0.598));
    const freeze = oneMinus(smoothstep(0.032, 0.066, fwidth(u)));
    const veil = grain.r.mul(0.368).add(grain.g.mul(0.307)).add(square(grain.g).mul(0.397));
    const bundle = mix(float(0.068), fine, freeze);
    const dust = texture(this.model.slate, p.xy.mul(0.32).add(this.time.x.mul(0.016))).r;
    const scatter = bundle.add(veil.mul(dust.mul(0.749).add(0.387))).mul(mask)
      .mul(this.pulse(x.add(1.2)).mul(0.814).add(1.184)).div(x.max(0).mul(0.483).add(0.852));
    return this.fanColour(u).mul(scatter);
  }

  private grain(p: Vector2) {
    const uv = vec2(p.x.mul(0.193).add(p.y.mul(0.057)), p.y.mul(0.393).sub(p.x.mul(0.119)));
    return texture(this.model.slate, uv).toVar();
  }

  private stoneLight(p: Vector) {
    const world = this.world(p);
    const rock = this.grain(world.xz);
    const grit = texture(this.model.slate, world.zx.mul(vec2(1.19, 0.62))).toVar();
    const height = rock.r.mul(0.77).add(grit.r.mul(0.23));
    const sheen = rock.ba.sub(0.5).add(grit.ba.sub(0.5).mul(0.48));
    const tooth = height.mul(0.73).add(rock.g.mul(0.56)).add(grit.g.mul(0.31)).mul(0.76);
    const fleck = smoothstep(0.863, 1.07, sheen.y.add(sheen.x.mul(0.58)).add(height));
    const x = p.x, z = p.z;
    const edge = max(abs(x).sub(R), abs(z).sub(HALF)).toVar();
    const contact = smoothstep(-0.084, 0.22, edge);
    const q = this.fanCoords(p);
    const a = q.x, u = q.y;
    const spread = a.max(0).mul(0.137).add(0.051);
    const offset = q.z.add(sheen.x.mul(0.034)).div(spread);
    const footprint = smoothstep(-0.069, 0.096, min(u, oneMinus(u))).mul(smoothstep(0, 0.26, a));
    const bend = rock.r.sub(0.434).add(grit.r.mul(0.23));
    const ring = offset.add(sin(a.mul(3.91)).mul(0.127)).add(bend.mul(0.239));
    const ridge = soft(ring.sub(0.543), 137).add(soft(ring.add(0.331).sub(u.mul(0.763)), 62));
    const strip = soft(offset, 3.9).mul(0.451).add(soft(offset, 0.336).mul(0.174))
      .add(ridge.mul(0.592).mul(grit.g.add(0.416)));
    const exit = this.fanColour(u).mul(strip.mul(footprint).mul(this.pulse(a.add(1.21)).mul(1.35).add(1.16)));
    // An astigmatic pair of folds at the ends of the polished bevel.
    const qx = x.add(z.mul(0.268)).sub(0.086);
    const skew = z.sub(1.401).add(x.mul(0.129)).add(this.leave.y.sub(1.17).mul(0.45));
    const arch = abs(skew.sub(square(qx.sub(0.69)).mul(0.268)).add(rock.r.sub(0.49).mul(0.081)).add(grit.g.mul(0.031)));
    const drift = abs(skew.add(0.178).sub(sin(qx.mul(4.41)).mul(0.129)).add(sheen.y.mul(0.037)));
    const lines = soft(arch, 2636).mul(1.234).add(soft(arch, 142).mul(0.327))
      .add(soft(drift, 1546).mul(0.617)).mul(soft(qx.sub(0.83), 1.49));
    const lens = soft(z.sub(this.leave.z).add(x.mul(0.173)), 1.861).mul(soft(x.sub(1.38), 0.78));
    const rim = soft(z.sub(HALF + 0.012), 60).mul(soft(x, 1.86)).mul(0.145);
    const shatter = soft(x.sub(1.286).sub(z.mul(0.181)).add(sheen.x.mul(0.037)), 513)
      .mul(soft(z.sub(0.19), 1.24)).mul(0.421);
    const lowRail = world.x.add(world.z.mul(0.48)).add(1.45);
    const ghost = soft(lowRail, 5.9).mul(soft(world.z, 0.23));
    const scratch = soft(world.z.sub(0.314).sub(lowRail.mul(0.047)).add(rock.g.mul(0.079)), 592);
    const bounce = scratch.mul(soft(lowRail.add(0.843), 2.73)).mul(sheen.y.mul(2.9).add(height).max(0));
    // A grazing pool from the incident line and reflected glints in the rough layers.
    const raking = soft(world.z.sub(0.4).add(world.x.mul(0.28)), 0.71)
      .mul(soft(world.x.add(1.21), 0.08));
    const plane = soft(z.sub(1.316), 2.4).mul(soft(x.sub(0.127), 0.51));
    const low = height.add(sheen.y.mul(1.374)).add(sheen.x.mul(0.51)).sub(0.08).max(0);
    const glints = square(low).mul(raking.mul(0.129).add(plane.mul(0.227)));
    const shine = this.main.mul(lens.mul(0.352).add(shatter).add(lines).add(rim).add(plane.mul(0.198)))
      .add(this.side.mul(ghost.mul(0.361).add(lines.mul(0.38)).add(raking.mul(0.162)).add(0.036)));
    const light = shine.add(exit).mul(contact.mul(tooth.mul(0.69).add(fleck.mul(1.139))));
    return light.add(this.hot.mul(glints.add(bounce.mul(0.74)).mul(contact)))
      .add(this.hot.mul(fleck.mul(tooth).mul(lines.add(strip.mul(footprint)).mul(0.861))));
  }

  private room() {
    const bounce = varying(attribute<'vec3'>('color', 'vec3'));
    const eye = this.local(cameraPosition);
    const ray = this.local(normalize(screenRay()));
    const t = eye.y.div(max(0.002, ray.y.negate())).min(42).toVar();
    const point = eye.add(ray.mul(t)).toVar();
    const slate = this.stoneLight(point).mul(oneMinus(smoothstep(6, 15, t)));
    // Look over the back of the slab at a defocused pair of bench lamps.
    const wr = this.world(ray);
    const reach = cameraPosition.z.add(3.53).div(max(0.3, wr.z.negate()));
    const back = cameraPosition.xy.add(wr.xy.mul(reach));
    const u = back.x.sub(2.137), v = back.y.sub(1.028).add(back.x.mul(0.058));
    const r = length(vec2(u, v));
    const neighbour = length(vec2(u.sub(0.496), v.add(0.036)));
    const lamp = oneMinus(smoothstep(0.041, 0.236, r)).mul(0.068)
      .add(oneMinus(smoothstep(0.048, 0.191, neighbour)).mul(0.029))
      .add(soft(r, 2.53).mul(0.074));
    const shelf = soft(v.add(0.247), 16).mul(soft(u.add(1.11), 0.146));
    const dust = bounce.mul(smoothstep(4.8, 7.48, t).mul(0.028))
      .add(this.side.mul(lamp.mul(2.56))).add(this.main.mul(shelf.mul(0.069)));

    // The source defines a point on the incoming ray, upstream of the field of view.
    const upstream = this.start.add(this.start.sub(this.enter).mul(0.421));
    const laser = close(eye, ray, t, upstream, this.enter);
    const width = laser.x;
    const flash = this.pulse(laser.y.sub(1).mul(4.26));
    const line = exp(width.mul(-26983)).mul(3.78).add(exp(width.mul(-2219)).mul(0.358))
      .add(exp(width.mul(-31.2)).mul(0.082)).mul(flash.mul(1.85).add(0.89));
    const incoming = mix(this.hot, this.main, 0.163).mul(line);
    const view = this.fan(eye, ray, t).add(incoming);
    return vec4(slate.add(dust).add(view), this.fade);
  }

  /** Reflections of an overhead strip, two shuttered side lights and the bench. */
  private surround(p: Vector, r: Vector) {
    const v = this.world(r);
    const i = v.x.add(p.x.mul(0.101)), j = v.y.add(p.y.mul(0.083));
    const strip = soft(j.sub(0.418).add(i.mul(0.183)), 3957).mul(soft(i.add(0.296), 16.72));
    const side = soft(i.sub(0.71), 312).mul(soft(j.sub(0.184), 3.71));
    const louvre = soft(i.add(0.429), 1519).mul(soft(j.sub(0.056), 16.92));
    const sky = soft(j.sub(0.673), 8.53).mul(soft(i.add(0.23), 1.44));
    const cross = soft(i.add(j.mul(0.78)).sub(0.293), 82).mul(soft(j.sub(0.215), 9.3));
    const wash = soft(j.add(0.438), 31).mul(soft(i.sub(0.237), 3.13));
    return this.main.mul(sky.mul(0.226).add(louvre.mul(0.273)).add(strip.mul(0.414)).add(0.045))
      .add(this.side.mul(side.mul(0.773).add(wash.mul(0.136)).add(cross.mul(0.661))))
      .add(this.hot.mul(strip.mul(0.314).add(side.mul(0.317)).add(louvre.mul(0.214))));
  }

  private edge(p: Vector) {
    // Second-smallest distance to the five planes, including reflected edges.
    const s = float(D).sub(p.y.mul(0.5)).sub(abs(p.x).mul(COS));
    const e = float(HALF).sub(abs(p.z));
    const end = max(s, e).min(max(p.y, min(s, e)));
    return abs(min(end, float(TOP).sub(p.y)));
  }

  private inside(p: Vector, d: Vector, t: Scalar) {
    const cut = close(p, d, t, this.enter, this.leave);
    const along = cut.y;
    const streak = exp(cut.x.mul(-6475)).mul(1.379).add(exp(cut.x.mul(-592)).mul(0.28))
      .add(exp(cut.x.mul(-29)).mul(0.136));
    return mix(this.main, this.hot, along.mul(0.36).add(0.184))
      .mul(streak.mul(this.pulse(along.mul(1.18)).mul(2.12).add(1)));
  }

  private image(p: Vector, ray: Vector) {
    const hit = facet(p, ray).toVar();
    const q = p.add(ray.mul(hit.w)).toVar();
    const n = hit.xyz;
    const cosine = dot(n, ray).clamp(0, 1);
    const through = float(1).sub(oneMinus(square(cosine)).mul(IOR * IOR)).toVar();
    const out = refract(ray, n.negate(), float(IOR)).toVar();
    const reflectance = oneMinus(smoothstep(-0.004, 0.089, through)
      .mul(float(0.77).add(sqrt(max(through, 0)).mul(0.176))));
    const env = this.surround(q, out);
    const distance = q.y.div(max(out.y.negate(), 0.141)).min(5.4);
    const ground = this.world(q.add(out.mul(distance)));
    const grain = this.grain(ground.xz);
    const lamp = soft(ground.x.sub(1.27).sub(ground.z.mul(0.221)), 13.7);
    const gleam = soft(ground.z.sub(0.336), 5.71);
    const floor = mix(this.main, this.side, grain.r)
      .mul(lamp.mul(0.438).add(gleam.mul(0.12)).add(0.036)).mul(grain.r.add(grain.g.mul(0.376)));
    const edge = this.edge(q).toVar();
    const lip = soft(edge.sub(0.018), 5471).mul(0.46).add(soft(edge, 693).mul(0.116));
    const oblique = mix(env, floor, smoothstep(0.009, 0.33, out.y.negate())).mul(oneMinus(reflectance));
    const echo = mix(this.main, this.hot, 0.28).mul(lip.mul(q.x.mul(0.224).add(0.571)));
    const scar = q.sub(this.enter);
    const upstream = close(q, out, float(5.4), this.start, this.enter);
    const entry = exp(dot(scar, scar).mul(-192)).mul(0.718)
      .add(exp(upstream.x.mul(-9714)).mul(oneMinus(reflectance)).mul(0.936));
    const colour = oblique.add(echo).add(this.inside(p, ray, hit.w)).add(this.hot.mul(entry))
      .mul(exp(hit.w.mul(-0.194)));
    return { colour: colour.toVar(), q, ray: reflect(ray, n).toVar(), weight: reflectance.mul(0.899).toVar() };
  }

  private crystal() {
    const p = varying(positionGeometry);
    const finish = varying(attribute<'float'>('cut', 'float'));
    const n = normalize(varying(attribute<'vec3'>('normal', 'vec3'))).toVar();
    const eye = this.local(cameraPosition);
    const d = normalize(p.sub(eye)).toVar();
    const inside = refract(d, n, float(1 / IOR)).toVar();
    const first = this.image(p, inside);
    const second = this.image(first.q, first.ray);
    const lower = this.grain(this.world(second.q).xz);
    const facing = dot(second.ray, vec3(0.029, 0.41, -0.893)).max(0);
    const stria = lower.r.mul(0.617).add(lower.g.mul(0.353)).add(facing.mul(0.231));
    const tail = this.surround(second.q, second.ray).mul(second.weight).mul(stria);
    const path = first.colour.add(second.colour.add(tail).mul(first.weight));
    const outside = this.surround(p, reflect(d, n));
    const grazing = oneMinus(abs(dot(n, d))).max(0);
    const fresnel = square(square(grazing)).mul(0.873).add(0.051).add(finish.mul(0.206)).min(1);
    const e = this.edge(p);
    const face = p.xy.add(p.z.mul(vec2(0.721, -0.261)));
    const grain = texture(this.model.slate, face.mul(0.397)).toVar();
    const thin = oneMinus(smoothstep(0.009, 0.033, fwidth(e)));
    const etch = soft(e.sub(0.045), 13386).mul(grain.g).mul(thin);
    const pit = smoothstep(0.691, 0.914, grain.g).mul(grain.r);
    const hand = face.y.add(face.x.mul(0.314));
    const abrasive = texture(this.model.slate, vec2(hand.mul(0.482), face.x.mul(0.129))).toVar();
    const polish = smoothstep(0.397, 0.913, abrasive.b).mul(abrasive.r).mul(thin);
    const lap = grain.g.mul(0.886).add(0.364);
    const facetLight = dot(n, vec3(-0.617, 0.679, 0.4)).max(0);
    const sky = this.world(reflect(d, n));
    const u = sky.y.sub(0.326).add(sky.x.mul(0.268)), v = sky.x.sub(0.349);
    const arch = soft(u, 260).mul(soft(v, 188)).mul(smoothstep(0.18, 0.34, sky.x));
    const slat = soft(u.add(0.042), 8192).mul(soft(v.add(0.021), 306));
    const over = this.side.mul(arch.mul(grain.r.mul(0.23).add(0.103)))
      .add(mix(this.hot, this.main, 0.536).mul(slat.mul(grain.r.mul(0.164).add(0.117))));
    const split = abs(reflect(d, n).y.sub(0.437).add(p.x.mul(0.206)));
    const shutter = soft(p.y.sub(1.741).add(this.turn.y.mul(0.853)), 13.21)
      .add(soft(p.y.sub(0.381).sub(this.turn.y.mul(0.53)), 39.19).mul(0.541));
    const glint = smoothstep(0.524, 0.935, finish);
    const streak = soft(split, 121).mul(finish).mul(lap).mul(this.time.z.mul(3.98).add(2.01))
      .mul(shutter.mul(0.764).add(0.034).add(glint.mul(1.39)));
    const chip = finish.mul(grain.r.add(facetLight.mul(0.76)).add(0.057)).mul(this.time.z.mul(0.783).add(0.794)).mul(lap);
    const reflection = mix(path, outside, fresnel).add(over).mul(grain.r.mul(0.34).add(0.785))
      .add(this.side.mul(etch.mul(0.728).add(chip.mul(0.386)).add(polish.mul(0.181))))
      .add(this.hot.mul(pit.mul(0.487).add(chip.mul(chip).mul(0.58))));
    const scar = p.sub(this.leave), entry = p.sub(this.enter);
    const exit = dot(scar, scar), start = dot(entry, entry);
    const sparkle = exp(exit.mul(-3218)).mul(4.61).add(exp(exit.mul(-93)).mul(0.279))
      .add(exp(start.mul(-712)).mul(3.18));
    const edgeLight = this.main.mul(soft(e, 124).mul(grain.r.mul(0.524)));
    const nicks = this.hot.mul(streak.mul(0.93).add(square(soft(e.sub(0.067), 849).mul(polish)).mul(0.372)));
    return vec4(ceiling(reflection.add(edgeLight), 1.31).add(nicks)
      .add(this.hot.mul(sparkle.mul(this.pulse(float(1.21)).mul(1.66).add(1))))
      .add(this.fan(eye, d, length(p.sub(eye)))), this.fade);
  }

  private motes() {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    mat.name = 'PRISM suspended grains';
    const ink = varyingProperty('vec3', 'prismSpeck');
    mat.vertexNode = Fn(() => {
      const s = attribute<'vec4'>('speck', 'vec4');
      const t = this.time.x;
      const x = s.x.mul(7.8).sub(3.53).add(sin(t.mul(0.539).add(s.z.mul(36))).mul(0.14));
      const y = fract(s.y.sub(t.mul(s.w.mul(0.044).add(0.017)))).mul(2.31);
      const z = s.z.mul(1.82).sub(0.363).add(cos(t.mul(0.49).add(s.x.mul(29))).mul(0.123));
      const p = this.local(vec3(x, y, z));
      const q = this.fanCoords(p);
      const main = smoothstep(-0.1, 0.117, min(q.y, oneMinus(q.y))).mul(smoothstep(0, 0.264, q.x))
        .mul(soft(q.z, 83));
      const d = this.enter.sub(this.start), a = p.sub(this.start);
      const diff = a.sub(d.mul(clamp(dot(a, d).div(dot(d, d)), 0, 1)));
      const before = exp(dot(diff, diff).mul(-52));
      const safe = smoothstep(0, 0.153, min(y, float(2.31).sub(y)));
      const glow = main.add(before).mul(safe).mul(this.time.z.mul(3.36).add(0.311));
      const view = cameraViewMatrix.mul(vec4(x, y, z, 1));
      const corner = positionGeometry.xy;
      const size = s.w.mul(0.011).add(0.004);
      ink.assign(vec3(corner, glow));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(corner.mul(size)), view.z, 1));
    })();
    mat.fragmentNode = Fn(() => {
      const energy = exp(dot(ink.xy, ink.xy).mul(-5.71)).mul(ink.z);
      return vec4(mix(this.main, this.hot, 0.617).mul(energy), this.fade);
    })();
    const dust = new THREE.Mesh(this.model.dust, mat);
    dust.renderOrder = 12;
    dust.frustumCulled = false;
    return dust;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const gap = time - this.last;
    this.last = time;
    if (gap < 0 || gap > 0.105 || gap > frame.dt * 2 + 0.001) this.kick = this.snap = this.drop = -Infinity;
    const { kickCount, snareCount, dropCount } = this.hit;
    this.hit.update(frame, time);
    const kick = time - this.hit.kickAge, snap = time - this.hit.snareAge, drop = time - this.hit.dropAge;
    if (this.hit.kickCount !== kickCount && kick - this.kick >= 0.34) this.kick = kick;
    if (this.hit.snareCount !== snareCount && snap - this.snap >= 0.236) this.snap = snap;
    if (this.hit.dropCount !== dropCount && drop - this.drop >= 2) this.drop = drop;
    const age = time - this.drop;
    const amount = ease(0, 0.715, age) * (1 - ease(0.938, 2, age));
    const k = Math.min(0.411, time - this.kick), s = time - this.snap;
    const weight = ease(0, 0.028, k) * (1 - ease(0.21, 0.36, k));
    const snare = ease(0, 0.073, s) * (1 - ease(0.085, 0.236, s));
    const yaw = 0.01 + 0.033 * Math.sin(time * 0.24) - 0.51 * amount;
    this.glass.rotation.y = yaw;
    this.turn.value.set(Math.cos(yaw), Math.sin(yaw), amount, snare);
    this.time.value.set(time, frame.bass, frame.high, frame.level);
    this.spark.value.set(-1.23 + k * 25.8, weight, 0.26 + 0.245 * frame.bass + 0.091 * amount, k);

    // Transform the fixed source into the turning block. Each interface
    // changes direction once. Both the glass and the slate use these points.
    const a = this.start.value.copy(SOURCE).applyAxisAngle(AXIS, -yaw);
    const lift = 0.302 + 0.012 * Math.sin(time * 0.56) - 0.071 * snare;
    const dir = this.beam.set(1, lift, 0.045).normalize().applyAxisAngle(AXIS, -yaw);
    const entry = this.enter.value.copy(a).addScaledVector(dir, (D - a.dot(IN)) / dir.dot(IN));
    refractInto(this.inner, dir, IN, 1 / IOR);
    this.leave.value.copy(entry).addScaledVector(this.inner, (D - entry.dot(OUT)) / this.inner.dot(OUT));
    refractInto(this.outgoing.value, this.inner, this.inward, IOR);

    level(this.main.value.copy(colors.main), 0.54);
    level(companion(this.side.value, colors.main), 0.44);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.93);
    this.fade.value = fade;
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      const power = 0.88 + 0.53 * frame.level;
      this.paint.setXYZ(i, c.r * power, c.g * power, c.b * power);
    }
    this.paint.needsUpdate = true;
    for (const mat of this.solid) mat.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(2.5 + 0.18 * Math.sin(time * 0.32), 2.98 + 0.1 * Math.cos(time * 0.29), 5.5);
    pose.target.set(0.58 + 0.066 * Math.sin(time * 0.257), 0.714 + 0.04 * Math.sin(time * 0.339), 0);
    pose.roll = -0.04 + 0.015 * Math.sin(time * 0.31);
    pose.fov = 33.39 + this.turn.value.z * 1.47;
  }
}
