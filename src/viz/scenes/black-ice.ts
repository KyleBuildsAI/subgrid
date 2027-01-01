import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dFdx, dFdy, dot, exp, float, floor, Fn, fract,
  fwidth, If, int, length, log2, mix, normalize, oneMinus, positionGeometry, smoothstep, sqrt, step,
  texture, uniform, uniformArray, varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { sceneModel } from '../scene-model';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector } from './screen';

// One metre of ice. Coordinates on the sheet are relative to the moving eye.
const SCALE = 14;
const ETA = 1 / 1.31;
const PERIOD = 24;
const SPEED = 0.241;
const FACES = 18;
const BREAKS = 32;
const BARS = 4;
const WHITE = new THREE.Color(1, 1, 1);
const sq = (x: Scalar) => x.mul(x);
const lobe = (x: Scalar, k: number) => exp(sq(x).mul(-k));
const wrap = (z: number) => z - PERIOD * Math.floor((z + 17) / PERIOD);
const eyeX = (t: number) => 0.46 * Math.sin(0.29 * t) + 0.198 * Math.sin(t * 0.52);
function stream(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
function* field() {
  const rng = stream(1903);
  const cells = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < cells.length; i++) {
    if ((i & 32767) === 0) yield;
    cells[i] = rng() * 256;
  }
  // The fourth channel holds tiny shearing marks, tiled at the same
  // physical period as the frost. The mip chain filters both at grazing.
  for (let i = 3; i < cells.length; i += 4) cells[i] = 0;
  for (let i = 0; i < 63; i++) {
    let x = rng() * 256, z = rng() * 256, angle = rng() * 6.283;
    const n = 12 + Math.floor(rng() ** 2 * 96);
    for (let j = 0; j < n; j++) {
      if (j % 14 === 0) angle += (rng() - 0.5) * 0.44;
      x += Math.cos(angle) * 0.68;
      z += Math.sin(angle) * 0.68;
      const slot = ((Math.floor(x) & 255) + (Math.floor(z) & 255) * 256) * 4 + 3;
      cells[slot] = (122 + 132 * rng()) * Math.sin(Math.PI * j / n);
    }
  }
  const map = new THREE.DataTexture(cells, 256, 256);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.generateMipmaps = map.needsUpdate = true;
  return map;
}

/** Two folded shores. The reflected and direct angles sample the same
 * profile, including the small notches in the black near bank. */
function skyline() {
  const n = 2048, values = new Uint8Array(n * 4), random = stream(312497);
  const crest = (gain: number, fall: number) => {
    const samples = new Float32Array(n + 1);
    for (let stride = n; stride >= 2; stride /= 2) {
      for (let i = 0; i < n; i += stride) {
        samples[i + stride / 2] = 0.5 * (samples[i] + samples[i + stride]) + (random() - 0.5) * gain;
      }
      gain *= fall;
    }
    return samples;
  };
  const near = crest(0.28, 0.762), far = crest(0.59, 0.676);
  for (let i = 0; i < n; i++) {
    const x = i / n * 3.2 - 1.6, cove = 1 - Math.exp(-((x + 0.23) ** 2) * 9.6);
    const foothill = cove * (0.094 + 0.068 * Math.abs(Math.sin(10 * x + 0.713)));
    values[i * 4] = 255 * (0.008 + foothill + Math.abs(near[i]) * 0.63 + 0.012 * random());
    values[i * 4 + 1] = 255 * (0.034 + foothill + cove * 0.24 + Math.abs(far[i]) * 0.81);
    values[i * 4 + 2] = 255 * (0.6 * random() + 0.4 * Math.abs(Math.sin(91 * x)));
    const sky = x + 0.25;
    values[i * 4 + 3] = 255 * (0.12 + 0.69 * Math.exp(-11 * sky * sky) + 0.34 * Math.exp(-7.2 * (sky - 0.81) ** 2));
  }
  const map = new THREE.DataTexture(values, n, 1);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// An angular light field, generated from the same noise as the ice.
// Three channels hold square-root radiance for haze, horizon and the
// near-white source. Alpha carries optical density. The skyline remains
// independent so thin silhouetted trees still resolve at stage resolution.
function* atmosphere(noise: THREE.DataTexture) {
  const data = noise.image.data as Uint8Array;
  const width = 384, height = 160;
  const dome = new Uint8Array(width * height * 4);
  const sample = (x: number, y: number, c: number) => {
    const u = x * 256 - 0.5, v = y * 256 - 0.5;
    const i = Math.floor(u), j = Math.floor(v), dx = u - i, dy = v - j;
    const x0 = (i & 255) * 4 + c, x1 = ((i + 1) & 255) * 4 + c;
    const y0 = (j & 255) * 1024, y1 = ((j + 1) & 255) * 1024;
    const a = data[x0 + y0] * (1 - dx) + data[x1 + y0] * dx;
    const b = data[x0 + y1] * (1 - dx) + data[x1 + y1] * dx;
    return (a + (b - a) * dy) / 255;
  };
  const encode = (x: number) => Math.min(255, Math.round(Math.sqrt(x) * 255));
  for (let j = 0; j < height; j++) {
    if (j % 4 === 0) yield;
    const y = 0.48 * (j + 0.5) / height, d = y - 0.024;
    for (let i = 0; i < width; i++) {
      const x = 3.2 * ((i + 0.5) / width - 0.5), g = x + 0.25;
      const r = sample(x * 0.044, y * 0.16, 0), s = sample(x * 0.044, y * 0.16, 1);
      const a = x * 0.127 + r * 0.008, b = y * 0.74 + s * 0.008;
      const wisp = sample(a, b, 1);
      const haze = sample(x * 0.025 + sample(a, b, 0) * 0.004, y * 0.14 + wisp * 0.004, 0);
      const plume = haze * 0.58 + r * 0.37 + wisp * 0.32;
      const cover = 1 - ease(0.61, 1.17, plume) * 0.64;
      const glow = 1.79 * Math.exp(-9201 * d * d - 31 * g * g) + 0.71 * Math.exp(-390 * d * d - 2.4 * g * g);
      const edge = d - (s - 0.5) * 0.011 - (wisp - 0.5) * 0.003;
      const light = Math.exp(-279 * g * g - 15500 * edge * edge) * (s * s * 5.3 + 3.7);
      const p = 4 * (j * width + i);
      dome[p] = encode(Math.exp(-37 * d * d) * plume * plume * 0.69);
      dome[p + 1] = encode(glow * cover / 2.5);
      dome[p + 2] = encode(light * cover / 9);
      dome[p + 3] = plume * 200;
    }
  }
  const map = new THREE.DataTexture(dome, width, height);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

interface Point { x: number; z: number; delay: number; depth?: number }
interface Strike { start: number; beat: number; offset: number }

/** A stress plane extends down INTO the ice. Each join has the same upper
 * and lower vertex on both sides, but adjacent faces catch different light.
 * Branches share their parent's travel time at the fork. */
function* cleavages() {
  const random = stream(18574), signed = () => random() * 2 - 1;
  // Share the lip and foot. Fresh splits also get a bevel for glancing views.
  // Bound subdivisions, branches and tips up front for the first stage cue.
  const fixed = FACES * (112 * 5 + 10), fresh = BREAKS * (51 * 2 + 92 * 3 + 13);
  const maxVertices = 2 * fixed + 3 * fresh;
  const pos = new Float32Array(maxVertices * 3);
  const closure = new Float32Array(maxVertices * 3);
  const fibre = new Float32Array(maxVertices * 4), fault = new Float32Array(maxVertices * 4);
  const indices = new Uint16Array(6 * fixed + 12 * fresh);
  let vertices = 0, index = 0;
  const ends = new Uint32Array(FACES + BREAKS);
  const chips = stream(7971), forks = stream(932);
  // Small brittle deflections lie between the long stress runs. Keep
  // the original fork points, including their true depth in the sheet.
  function splinter(line: Point[], scale: number) {
    const broken: Point[] = [line[0]];
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const dx = b.x - a.x, dz = b.z - a.z, m = Math.hypot(dx, dz);
      const n = Math.max(1, Math.min(scale, Math.ceil(m * 39)));
      for (let k = 1; k < n; k++) {
        const t = k / n, shift = (chips() - 0.5) * Math.min(0.28, 0.041 / m);
        broken.push({ x: a.x + t * dx - shift * dz, z: a.z + t * dz + shift * dx,
          delay: a.delay + t * (b.delay - a.delay) });
      }
      broken.push(b);
    }
    return broken;
  }
  function trace(line: Point[], id: number, depth: number, height: number, width: number, branch: number) {
    const bevel = id >= FACES;
    const points = splinter(line, bevel ? (branch ? 3 : 2) : 5);
    const stride = bevel ? 3 : 2;
    // Stop at the end of the scattering layer. Hairline branches
    // penetrate less deeply than the main plane.
    const reach = (bevel ? 0.70 : 0.75) * (branch ? 0.74 : 1);
    const lean = signed() * 0.61, shear = signed() * 0.27, drift = random() * 11;
    let u = random() * 2;
    let shine = 0.5;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], t = i / (points.length - 1);
      const taper = (1 - ease(0.69, 1, t) * 0.95) * (branch ? 1 : 0.3 + ease(0, 0.21, t) * 0.7);
      const up = p.depth ??= Math.max(0.004, depth * (1 + 0.12 * Math.sin(i * 0.21 + drift)) + signed() * 0.004);
      const drop = reach * Math.min(0.994 - up, height * (0.78 + 0.13 * Math.sin(u * 6.3 + drift) + signed() * 0.039) * taper);
      const base = vertices;
      pos.set([p.x, -up, p.z, p.x + drop * lean, -up - drop, p.z + drop * shear], base * 3);
      if (i) {
        const q = points[i - 1], dx = p.x - q.x, dz = p.z - q.z;
        const distance = Math.hypot(dx, dz);
        shine = 0.19 + 0.65 * Math.abs((dx * 0.91 - dz * 0.46) / Math.max(0.001, distance)) + 0.21 * random();
        const start = base - stride;
        indices.set([start, start + 1, base, start + 1, base + 1, base], index);
        index += 6;
        if (bevel) {
          indices.set([start, base, start + 2, start + 2, base, base + 2], index);
          index += 6;
        }
        u += distance;
      }
      const w = width * taper;
      fibre.set([u, 0, w, shine, u, 1, w, shine], base * 4);
      fault.set([id, p.delay, branch, drift, id, p.delay, branch, drift], base * 4);
      if (bevel) {
        closure.set([-drop * lean, drop, -drop * shear], (base + 1) * 3);
        const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
        const dx = b.x - a.x, dz = b.z - a.z;
        const r = (0.0041 + 0.002 * shine) * w / Math.max(Math.hypot(dx, dz), 0.0001);
        pos.set([p.x - r * dz, -up - 0.001, p.z + r * dx], (base + 2) * 3);
        fibre.set([u, -0.074, w, shine], (base + 2) * 4);
        fault.set([id, p.delay, branch, drift], (base + 2) * 4);
      }
      vertices += stride;
    }
  }
  function twig(p: Point, direction: number, span: number, n: number): Point[] {
    const path = [p];
    let a = direction;
    for (let i = 1; i <= n; i++) {
      const prev = path[i - 1], step = span * (0.54 + 0.92 * random()) / n;
      a += (direction - a) * 0.24 + 0.521 * signed();
      path.push({ x: prev.x + Math.cos(a) * step, z: prev.z + Math.sin(a) * step,
        delay: prev.delay + 0.031 * step });
    }
    return path;
  }
  for (let id = 0; id < FACES + BREAKS; id++) {
    yield;
    const old = id < FACES;
    const floor = old ? 0.014 + 0.29 * random() ** 2 : 0.011;
    const size = old ? 0.28 + 0.43 * random() : 0.143 + 0.176 * random();
    let spine: Point[];
    if (old) {
      const side = id % 2 ? -1 : 1, reach = 2.1 + random() * 2.84;
      const theta = (side > 0 ? 0 : Math.PI) + signed() * 0.78;
      spine = twig({ x: -side * reach * 0.5, z: 0, delay: 0 }, theta, reach, 43);
    } else {
      spine = [];
      const start = signed() * 3.7, end = signed() * 0.63;
      let walk = 0, turn = signed() * 0.11;
      for (let j = 0; j <= 51; j++) {
        const t = j / 51, d = 32 * Math.pow(0.009, t);
        turn = 0.71 * turn + 0.115 * signed();
        walk = 0.78 * walk + turn + signed() * 0.05;
        const x = end + (start - end) * d / 32 + walk * (0.48 + d * 0.32);
        spine.push({ x, z: -d, delay: 0.18 * (1.23 / (1.23 + d) - 1.23 / 33.23) });
      }
    }
    trace(spine, id, floor, size, 1, 0);
    for (let k = 0; k < (old ? 6 : 8); k++) {
      const anchor = random();
      const j = old ? 3 + Math.floor(32 * anchor) : 15 + k * 4 + Math.floor(4 * anchor);
      const root = spine[j], next = spine[j + 1];
      const heading = Math.atan2(next.z - root.z, next.x - root.x);
      const direction = heading + (0.41 + random() * 1.02) * (k % 2 ? -1 : 1);
      const span = (0.18 + 1.16 * random()) * (old ? 1 : 0.44 - 0.16 * root.z);
      const side = twig(root, direction, old ? span : span * (1.43 + forks() * 0.68), 9);
      trace(side, id, floor, size * 0.47, 0.46 + random() * 0.38, 1);
      if (k % 2 === 0) trace(twig(side[4], direction + signed() * 1.24, span * 0.37, 5), id, floor, size * 0.22, 0.37, 2);
    }
    ends[id] = index;
  }
  return {
    ends,
    index: new THREE.BufferAttribute(indices.subarray(0, index), 1),
    position: new THREE.BufferAttribute(pos.subarray(0, vertices * 3), 3),
    closure: new THREE.BufferAttribute(closure.subarray(0, vertices * 3), 3),
    grain: new THREE.BufferAttribute(fibre.subarray(0, vertices * 4), 4),
    fault: new THREE.BufferAttribute(fault.subarray(0, vertices * 4), 4),
  };
}

/** Flattened gas pockets, oldest first. A larger release can have a collar
 * of much smaller pockets. The stacks are coherent as the lake scrolls. */
function* pockets() {
  const random = stream(72618), gaps = stream(7554), values: number[][] = [];
  for (let i = 0; i < 92; i++) {
    if (i % 23 === 0) yield;
    const z = -(i + random()) * PERIOD / 92;
    const x = (random() - 0.5) * (i % 3 ? 3.73 : 10);
    const n = Math.floor(5 + random() * 8), size = 0.021 + 0.068 * random() ** 2;
    const top = 0.031 + random() * 0.21, step = (0.34 + gaps() * 0.32) / n;
    const drift = (gaps() - 0.5) * size * 1.6;
    let depth = top;
    for (let j = 0; j < n; j++) {
      const layer = j / n;
      depth = Math.min(0.96, depth + (0.14 + random() ** 2 * 1.79) * step);
      const r = size * (0.43 + 0.93 * random()) * (0.98 - 0.42 * layer);
      const u = x + r * (random() - 0.48) + drift * layer, v = z + r * (random() - 0.5);
      const light = 0.42 + random() * 0.58;
      values.push([u, -depth, v, r, light, random(), random(), i]);
      if (random() < 0.58) {
        for (let k = 0; k < 3; k++) {
          const a = 6.283 * random(), d = (1.1 + random() * 0.74) * r;
          values.push([u + d * Math.cos(a), -depth - 0.014, v + d * Math.sin(a),
            r * (0.139 + random() * 0.24), light, random(), random(), i]);
        }
      }
    }
  }
  values.sort((a, b) => a[1] - b[1]);
  yield;
  const geo = new THREE.InstancedBufferGeometry();
  const face = new THREE.PlaneGeometry(2, 2, 2, 2);
  geo.index = face.index;
  geo.setAttribute('position', face.getAttribute('position'));
  geo.instanceCount = values.length;
  const pocket = new THREE.InstancedBufferAttribute(new Float32Array(values.length * 4), 4);
  const gas = new THREE.InstancedBufferAttribute(new Float32Array(values.length * 4), 4);
  values.forEach(([x, y, z, r, light, a, b, id], j) => {
    pocket.setXYZW(j, x, y, z, r);
    gas.setXYZW(j, light, a, b, id);
  });
  geo.setAttribute('pocket', pocket);
  geo.setAttribute('gas', gas);
  return geo;
}

// Immutable data may be shared by multiple views. Keep all event state,
// materials and uniforms local to the view. No draw or GPU upload here.
function* model() {
  const faces = yield* cleavages();
  const bubbles = yield* pockets();
  const noise = yield* field();
  yield;
  return { faces, bubbles, noise, shore: skyline(), dome: yield* atmosphere(noise) };
}
const lakeModel = sceneModel(model);

/** Find the point at which a ray from the eye enters the sheet and bends
 * towards a submerged vertex. Solve Snell's law in the vertical plane
 * containing the eye and the vertex. Project this entry point, keeping
 * different apparent depths across the field of view even at grazing angles. */
function transmit(point: Vector) {
  const eye = cameraPosition.div(SCALE).toVar();
  const dx = point.xz.sub(eye.xz).toVar(), distance = length(dx).max(0.0001).toVar();
  const h2 = sq(eye.y).toVar(), depth = point.y.mul(-ETA).toVar();
  const curve = (r: Scalar) => sqrt(h2.add(sq(r).mul(1 - ETA * ETA)));
  const s = distance.div(depth.div(curve(distance)).add(1)).toVar();
  for (let i = 0; i < 2; i++) {
    const root = curve(s).toVar();
    const residual = s.add(s.mul(depth).div(root)).sub(distance);
    const slope = depth.mul(h2).div(root.mul(root).mul(root)).add(1);
    s.subAssign(residual.div(slope));
  }
  const where = eye.xz.add(dx.mul(s.div(distance))).toVar();
  const projected = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(where.x.mul(SCALE), 0, where.y.mul(SCALE), 1)));
  const elevation = eye.y.div(sqrt(sq(s).add(h2)));
  const visible = smoothstep(0.013, 0.16, elevation).mul(oneMinus(smoothstep(10, 14, distance)));
  return { projected, visible, elevation };
}

export class BlackIceScene implements VizScene {
  static readonly prepare = lakeModel.prepare;
  readonly name = 'BLACK ICE';
  readonly group = new THREE.Group();
  readonly fogNear = 4;
  readonly fogFar = 186;
  private readonly reaction = new Reaction();
  private readonly model = lakeModel.get();
  private readonly noise = this.model.noise;
  private readonly shore = this.model.shore;
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly travel = uniform(0);
  private readonly rise = uniform(0);
  private readonly deep = uniform(0);
  private readonly frost = uniform(0);
  private readonly fade = uniform(1);
  private readonly air = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly plate: THREE.Material;
  private readonly splits = new THREE.BufferGeometry();
  private readonly states = Array.from({ length: FACES + BREAKS }, () => new THREE.Vector4());
  private readonly patches = uniformArray<'vec4'>(this.states, 'vec4');
  private readonly strikes: Strike[] = Array.from({ length: BREAKS }, () => ({ start: -Infinity, beat: -Infinity, offset: 0 }));
  private last = -Infinity;
  private beats = 0;
  private bank = 0;
  private glints = 0;
  private kicks = 0;
  private snares = 0;
  private drops = 0;
  private opening = -Infinity;
  private snare = -Infinity;
  private caught = -1;

  constructor() {
    const sheet = screenPlate('BLACK ICE lake', () => this.lake(), 10);
    this.plate = sheet.material as THREE.Material;
    this.plate.blending = THREE.NoBlending;
    sheet.geometry.setAttribute('color', this.air.setUsage(THREE.DynamicDrawUsage));
    this.group.add(sheet, this.bubbles(), this.fractures());
  }

  private bubbles() {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    mat.forceSinglePass = true;
    mat.name = 'BLACK ICE air';
    const loc = varyingProperty('vec2', 'lensUV');
    const optics = varyingProperty('vec4', 'lensField');
    mat.vertexNode = Fn(() => {
      const p = attribute<'vec4'>('pocket', 'vec4');
      const a = attribute<'vec4'>('gas', 'vec4');
      const z = fract(p.z.add(this.travel).add(17).div(PERIOD)).mul(PERIOD).sub(17);
      loc.assign(positionGeometry.xy);
      const sample = vec3(p.x.add(loc.x.mul(p.w)), p.y, z.add(loc.y.mul(p.w).mul(a.z.mul(0.35).add(0.64))));
      const { projected, visible } = transmit(sample);
      optics.assign(vec4(a.x.mul(visible).mul(visible), a.y, a.z, p.y.negate()));
      return projected;
    })();
    mat.fragmentNode = Fn(() => {
      const u = loc.toVar();
      const grain = texture(this.noise, u.mul(0.0137).add(optics.yz)).xy.toVar();
      const fine = texture(this.noise, u.mul(0.075).add(optics.yz)).rgb.toVar();
      const r = length(u).add(grain.x.sub(0.5).mul(0.131)).add(fine.x.sub(0.5).mul(0.054)).toVar();
      const foot = fwidth(r).max(0.015).toVar();
      const alpha = oneMinus(smoothstep(float(0.845).sub(foot), float(0.845).add(foot), r));
      const edge = lobe(r.sub(0.787).div(foot.add(0.051)), 1.61);
      const relief = dot(u, vec2(-0.46, 0.83)).mul(0.56).add(0.52).toVar();
      const lit = smoothstep(0.38, 0.93, relief.add(grain.y.sub(0.5).mul(0.84))).toVar();
      const rim = edge.mul(lit.mul(0.99).add(0.041)).mul(fine.y.mul(0.83).add(0.46));
      const cloud = grain.y.mul(0.67).add(fine.z.mul(0.38)).add(grain.x.mul(0.41));
      const crown = lobe(r, 3.21).mul(cloud.mul(0.72).add(0.128));
      const light = rim.add(crown).add(oneMinus(relief).mul(smoothstep(0.29, 0.73, r)).mul(0.067));
      const milk = mix(this.main, this.hot, relief.mul(0.35).add(0.56));
      const dim = oneMinus(optics.w.mul(0.58)).mul(optics.x);
      const intensity = this.deep.mul(0.28).add(this.rise.mul(0.22)).add(0.85);
      return vec4(milk.mul(light).mul(intensity), alpha.mul(dim).mul(this.fade).mul(0.91));
    })();
    const mesh = new THREE.Mesh(this.model.bubbles, mat);
    mesh.renderOrder = 11;
    mesh.frustumCulled = false;
    return mesh;
  }

  private fractures() {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: false, depthWrite: false, fog: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    mat.forceSinglePass = true;
    mat.name = 'BLACK ICE fissures';
    const path = varyingProperty('vec4', 'icePath');
    const material = varyingProperty('vec2', 'iceMaterial');
    // Life and impulse vary along the crack. All the illumination terms
    // multiplying cut, lip and veins are linear in those two quantities.
    // Interpolate the three weights, keeping spatial detail per fragment.
    const stress = varyingProperty('vec4', 'iceStress');
    mat.vertexNode = Fn(() => {
      const a = attribute<'vec4'>('fault', 'vec4'), b = attribute<'vec4'>('grain', 'vec4');
      const state = this.patches.element(int(a.x)).toVar();
      const clip = vec4(0, 0, 0, 1).toVar();
      If(state.z.greaterThan(0.0000001), () => {
        // A healing fracture knits upward from its foot. Each lower
        // vertex approaches the lip directly above it. Keep the surface
        // fork fixed and the last glimmer thin until beat sixteen.
        const closure = attribute<'vec3'>('closure', 'vec3');
        const heal = oneMinus(sq(state.z)).mul(0.795);
        const p = positionGeometry.add(closure.mul(heal)).add(vec3(state.x, 0, state.y)).toVar();
        const { projected, visible, elevation } = transmit(p);
        const young = step(FACES, a.x);
        const distant = smoothstep(0.014, 0.078, elevation);
        const near = mix(visible, distant, young);
        path.assign(b);
        // Delays at adjacent knots differ by only a few milliseconds.
        // Integrate colour and propagation at the knots, then interpolate.
        const age = state.w.sub(a.y).toVar();
        const head = lobe(age.sub(0.016), 787).mul(smoothstep(-0.013, 0.008, age));
        const reveal = smoothstep(-0.011, 0.007, age).mul(exp(age.max(0).mul(-4.2)).mul(0.75).add(0.25));
        const pulse = mix(state.w.mul(3.66), head.mul(float(5.42).sub(a.z.mul(0.93))), young);
        const life = mix(float(1), reveal, young).mul(state.z);
        material.assign(vec2(near.mul(p.y.mul(0.38).add(1)), a.w));
        const under = this.rise.mul(life).toVar();
        stress.assign(vec4(life.mul(0.74), under.mul(0.81).add(pulse.mul(0.38)),
          under.mul(1.86).add(pulse.mul(0.88)).add(life.mul(0.098)), under.mul(1.31)));
        clip.assign(projected);
      });
      return clip;
    })();
    mat.fragmentNode = Fn(() => {
      const u = path.x, v = path.y, cap = path.z;
      const slant = u.add(v.mul(0.081)).add(material.y).toVar();
      const grain = texture(this.noise, vec2(slant.mul(0.59), v.mul(0.056))).toVar();
      const bubbles = texture(this.noise, vec2(u.mul(1.84), v.mul(0.67)).add(material.y)).xy.toVar();
      const fracture = texture(this.noise, vec2(u.mul(0.067), v.mul(0.027)).add(material.y)).toVar();
      const foot = fwidth(v).max(0.001).toVar();
      const band = (offset: Scalar, width: number) => {
        const d = cap.mul(width).add(0.003), w = d.add(foot.mul(0.87)).toVar();
        return lobe(offset.div(w), 1.37).mul(d.div(w));
      };
      // The chalky microcracks following the split are discontinuous. A
      // second, displaced reflection winks in and out behind the first.
      const chips = grain.g.mul(0.48).add(bubbles.x.mul(0.41)).add(fracture.x.mul(0.38)).toVar();
      const line = v.sub(grain.z.mul(0.019)).toVar();
      const lip = band(line, 0.028).mul(smoothstep(0.38, 0.901, chips).mul(1.36).add(0.32)).toVar();
      const twin = line.sub(0.073).sub(fracture.y.mul(0.18)).sub(grain.g.mul(0.035));
      const echo = band(twin, 0.021).mul(grain.x.mul(0.76).add(0.29));
      const depth = oneMinus(smoothstep(0.13, 0.96, v.add(fracture.g.mul(0.26)))).toVar();
      const furrows = smoothstep(0.62, 0.91, grain.x).mul(bubbles.y.mul(0.62).add(0.21));
      const veins = furrows.add(smoothstep(0.67, 0.94, chips).mul(0.39)).add(0.071).mul(depth);
      const lace = band(line.sub(0.064).sub(fracture.z.mul(0.32)), 0.051).mul(grain.y).mul(depth);
      const cut = veins.mul(cap).add(lip).add(echo.mul(0.89)).add(lace.mul(0.32)).toVar();
      const light = path.w.mul(fracture.x.mul(0.91).add(0.58)).mul(material.x);
      const body = this.hot.mul(cut.mul(stress.x).add(lip.mul(stress.y)));
      const transmitted = this.main.mul(cut.add(veins.mul(0.42)).mul(stress.z).sub(lip.mul(stress.w)));
      const color = body.add(transmitted).mul(light);
      return vec4(color, this.fade);
    })();
    const { index, position, grain, fault, closure } = this.model.faces;
    this.splits.setIndex(index);
    this.splits.setAttribute('position', position);
    this.splits.setAttribute('closure', closure);
    this.splits.setAttribute('grain', grain);
    this.splits.setAttribute('fault', fault);
    this.splits.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 64 * SCALE);
    const mesh = new THREE.Mesh(this.splits, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 12;
    return mesh;
  }

  private lake() {
    const ray = normalize(screenRay()).toVar();
    const eye = cameraPosition.div(SCALE);
    const fall = ray.y.negate().toVar();
    const flat = eye.xz.add(ray.xz.mul(eye.y.div(fall.max(0.009)))).sub(vec2(0, this.travel)).toVar();
    const slope = ray.x.div(ray.z.negate()).toVar();
    // Only downward rays touch the surface. Derive the gradients in
    // uniform control flow so horizon pixels select the same mip as before.
    const dx = dFdx(flat).toVar(), dy = dFdy(flat).toVar();
    const patches = vec4(0.5).toVar(), frost = vec4(0.5).toVar();
    If(fall.greaterThan(0), () => {
      const plane = (s: number) => texture(this.noise, flat.mul(s)).grad(dx.mul(s), dy.mul(s));
      frost.assign(plane(9 / PERIOD));
      patches.assign(plane(1 / PERIOD));
    });
    const glancing = smoothstep(0, 0.03, fall).toVar();
    const broken = frost.g.sub(0.5).mul(0.027).add(patches.r.sub(0.5).mul(0.048)).mul(glancing);
    const elevation = abs(fall.add(broken)).toVar();
    const air = varying(attribute<'vec3'>('color', 'vec3'));
    const F = fall.max(0);
    const far = F.oneMinus().toVar();
    const fresnel = sq(sq(far)).mul(far).mul(0.982).add(0.018).toVar();
    const grad = abs(dx).add(abs(dy)).toVar();
    const water = vec3(0).toVar();
    const sky = vec3(0).toVar();
    const pixel = fwidth(elevation).mul(0.64).add(0.00042).toVar();
    const footprint = grad.mul(6 * 256 / PERIOD).toVar();
    If(elevation.lessThan(0.48), () => {
      const skyU = slope.mul(1 / 3.2).add(0.5).toVar();
      const bank = texture(this.shore, vec2(skyU, 0.5), float(0)).toVar();
      const light = texture(this.model.dome, vec2(skyU, elevation.div(0.48)), float(0)).toVar();
      const distant = bank.g.mul(0.214);
      const ridge = bank.r.mul(0.21);
      const cliffs = smoothstep(ridge.sub(pixel), ridge.add(pixel), elevation);
      const mountains = smoothstep(distant.sub(pixel), distant.add(pixel), elevation);
      const glimpse = mountains.mul(0.83).add(0.09).mul(cliffs).mul(bank.b.mul(0.114).add(0.91));
      const fog = sq(light.r).mul(bank.w).mul(mountains.add(0.12));
      const source = sq(light.b).mul(oneMinus(glancing.mul(0.61))).mul(9);
      const skyLight = this.main.mul(sq(light.g).mul(2.5)).add(this.hot.mul(source)).mul(glimpse);
      const veil = mix(this.main, this.side, light.a.mul(0.663)).mul(fog);
      sky.assign(skyLight.add(veil).add(air.mul(light.a.mul(0.118).add(0.029))));
      If(fall.lessThan(-0.068), () => {
        const field = vec2(slope, elevation).mul(22).toVar();
        const seed = texture(this.noise, floor(field).add(0.5).mul(1 / 256), float(0)).toVar();
        const centre = fract(field).sub(seed.xy.mul(0.78).add(0.11)).toVar();
        const radius = pixel.mul(19).add(0.011).add(seed.g.mul(0.006));
        const shape = exp(dot(centre, centre).mul(-1.82).div(sq(radius)));
        const stars = shape.mul(smoothstep(0.51, 1, seed.b)).mul(smoothstep(0.086, 0.211, elevation));
        sky.addAssign(this.hot.mul(stars.mul(0.38)).mul(oneMinus(light.a.mul(0.49))).mul(mountains));
      });
    });
    If(fall.greaterThan(0), () => {
      // At the lower face of the metre-thick layer, fine ripples from the
      // water are no longer in register with the frost on the top face.
      const bend = ray.xz.mul(ETA).div(sqrt(sq(F).mul(ETA * ETA).add(1 - ETA * ETA)));
      const below = flat.add(bend).toVar();
      // Estimate the texel footprint before branching. The lower interface
      // varies more slowly than the top one, especially near the horizon.
      const lod = log2(grad.x.max(grad.y).mul(256 / PERIOD).max(1)).toVar();
      const pool = texture(this.noise, below.mul(1 / PERIOD), lod).toVar();
      const basin = texture(this.noise, vec2(below.x.mul(0.23), below.y).div(PERIOD).add(0.537), lod).toVar();
      const lens = below.x.add(0.47).add(basin.g.mul(0.91)).toVar();
      const glow = lobe(lens, 0.67).mul(pool.x.mul(0.37).add(basin.x).add(0.06));
      const streaks = pool.g.mul(0.42).add(0.68);
      const under = this.main.mul(glow.mul(streaks).mul(0.38)).add(this.side.mul(basin.r.mul(0.201))).mul(this.deep);
      const scratch = smoothstep(0.13, 0.96, patches.r.mul(0.6).add(frost.g.mul(0.39)));
      const track = lobe(slope.add(0.25).add(patches.g.sub(0.5).mul(0.16)), 52).mul(scratch.mul(0.59).add(0.27));
      const reflected = this.main.mul(track.mul(lobe(fall.sub(0.037), 21)).mul(1.87));
      const scratches = smoothstep(0.43, 0.93, patches.b).mul(frost.r);
      const trace = sq(frost.a).mul(patches.g.mul(0.84).add(0.16));
      const chalk = smoothstep(0.376, 0.79, frost.x.mul(frost.g)).mul(sq(patches.b));
      const fog = this.main.mul(scratches.mul(0.118).add(0.005)).add(this.hot.mul(trace.mul(0.28).add(chalk.mul(0.109))));
      water.assign(ceiling(under.add(fog), 2).add(reflected).mul(oneMinus(fresnel)));
      If(fall.greaterThan(0.185), () => {
        // Keep the integrated sparkle energy as the pixel footprint grows.
        // Never threshold a bilinear noise peak into a hard-edged fleck.
        const crystal = flat.mul(6 * 256 / PERIOD).toVar();
        const seed = texture(this.noise, floor(crystal).add(0.5).mul(1 / 256), float(0)).toVar();
        const centre = fract(crystal).sub(seed.xy.mul(0.38).add(0.31)).toVar();
        const size = vec2(0.133, 0.183).add(footprint.mul(0.29)).toVar();
        const d = centre.div(size).toVar();
        const fleck = exp(dot(d, d).mul(-1.71)).mul(float(0.02434).div(size.x.mul(size.y)));
        const visibility = smoothstep(0.185, 0.42, fall).mul(oneMinus(smoothstep(0.29, 0.51, footprint.y)));
        const spark = smoothstep(0.917, 0.998, seed.z).mul(smoothstep(0.386, 0.889, patches.g)).mul(patches.b.add(0.51));
        water.addAssign(this.hot.mul(fleck.mul(visibility).mul(spark).mul(this.frost).mul(3.43)));
      });
    });
    return vec4(sky.mul(fresnel).add(water), this.fade);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const dt = time - this.last;
    const hit = this.reaction;
    hit.update(frame, time);
    const rate = frame.bpm > 0 ? frame.bpm / 60 : 2;
    if (dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001) {
      this.opening = this.snare = -Infinity;
      this.caught = -1;
      this.beats = this.bank = this.glints = 0;
      for (const node of this.strikes) node.beat = node.start = -Infinity;
    } else this.beats += dt * rate;
    this.last = time;
    const offset = this.travel.value = (time * SPEED) % PERIOD;
    if (hit.kickCount !== this.kicks) {
      const id = this.bank++ % BREAKS;
      this.kicks = hit.kickCount;
      const strike = this.strikes[id];
      strike.start = time - hit.kickAge;
      strike.beat = this.beats - hit.kickAge * rate;
      strike.offset = eyeX(strike.start);
    }
    if (hit.snareCount !== this.snares) {
      this.snares = hit.snareCount;
      const start = time - hit.snareAge;
      if (start - this.snare >= 1 / 3) {
        this.snare = start;
        const target = 2.47 + 0.84 * Math.sin(++this.glints * 2.27);
        this.caught = Math.round((start * SPEED + target) * FACES / PERIOD) % FACES;
      }
    }
    if (hit.dropCount !== this.drops) {
      this.drops = hit.dropCount;
      const start = time - hit.dropAge;
      if (start - this.opening >= 2) this.opening = start;
    }
    const flash = time - this.snare;
    for (let i = 0; i < FACES; i++) {
      const snare = this.caught === i ? ease(0, 0.043, flash) * Math.exp(-flash / 0.163) : 0;
      this.states[i].set(0, wrap(offset - i * PERIOD / FACES), 1, snare);
    }
    // Keep a contiguous draw range over the old planes and any active
    // strikes. The vertex guard handles holes after the ring wraps.
    let lastPlane = FACES - 1;
    for (let i = 0; i < BREAKS; i++) {
      const { start, offset: x, beat } = this.strikes[i];
      const age = time - start, life = 1 - ease(0, 4 * BARS, this.beats - beat);
      if (life > 0) {
        lastPlane = i + FACES;
        this.states[lastPlane].set(x, age * SPEED, life, age);
      } else this.states[i + FACES].set(0, 0, 0, 0);
    }
    this.splits.setDrawRange(0, this.model.faces.ends[lastPlane]);
    const age = time - this.opening;
    this.rise.value = ease(0, 0.27, age) * (1 - ease(0.65, 2, age));
    this.deep.value = 0.069 + 0.61 * frame.bass + 0.76 * this.rise.value;
    this.frost.value = (0.038 + frame.high * 2.29) * (1 - 0.92 * frame.drop);
    this.plate.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    this.fade.value = fade;
    level(this.main.value.copy(colors.main), 0.44);
    level(companion(this.side.value, colors.main), 0.36);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.93);
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.side.value : this.main.value;
      const e = (i < 2 ? 0.17 : 0.49) * (0.67 + 0.31 * frame.intensity);
      this.air.setXYZ(i, c.r * e, c.g * e, c.b * e);
    }
    this.air.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose) {
    const x = eyeX(time), h = 0.55 + 0.038 * Math.sin(time * 0.39);
    out.position.set(x, h, 0).multiplyScalar(SCALE);
    out.target.set(x + 0.67 * Math.sin(time * 0.215), h - 1.59 + 0.11 * Math.sin(time * 0.33), -8).multiplyScalar(SCALE);
    out.fov = 61;
    out.roll = 0.009 * Math.sin(time * 0.32);
  }
}
