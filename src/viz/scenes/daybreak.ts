import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, float, Fn, fract,
  dFdx, dFdy, fwidth, If, length, Loop, min, mix, normalize, oneMinus, positionGeometry, sin, smoothstep, texture,
  uniform, varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { sceneModel } from '../scene-model';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, exp3, level, screenPlate, screenRay, type Scalar, type Vector } from './screen';

// Metres. Positive depth goes into the grove, along -z. The extra scene scale
// lets the operator's shared camera movement read as a few centimetres here.
const SCALE = 2.6;
const LIGHT = new THREE.Vector3(6.6, 8.1, -45);
const WHITE = new THREE.Color(1, 1, 1);
const SUN = vec3(LIGHT.x, LIGHT.y, LIGHT.z);
const FAR = 42;
const SKY_STEPS = 19;
const WOOD_STEPS = 10;
const MOTES = 2550;
const SHADOW_W = 1536;
const SHADOW_H = 1024;
const TAU = 2 * Math.PI;
const TRAVEL = 0.92;
const DROP = 2;
const FLASH_GAP = 1 / 3;
const sq = (v: Scalar) => v.mul(v);

// The numbers for each tree are x, distance into the wood, radius and lean.
// The gaps widen at different rates with depth, leaving a lit passage to the right.
const TREES = [
  [-3.56, 4.23, 0.63, -0.036], [3.97, 4.78, 0.74, 0.063], [-2.69, 6.37, 0.25, 0.073],
  [4.21, 7.9, 0.37, -0.058], [-5.6, 8.55, 0.4, -0.073], [-1.61, 9.74, 0.47, -0.046],
  [3.8, 10.26, 0.41, -0.008], [-6.74, 11.43, 0.51, -0.047], [6.59, 11.72, 0.7, 0.039],
  [-0.92, 13.54, 0.34, 0.036], [5.51, 13.76, 0.29, -0.045], [-4.64, 14.6, 0.52, 0.022],
  [-8.74, 15.23, 0.83, 0.097], [8.95, 16.26, 0.67, 0.012], [-2.15, 16.95, 0.29, -0.048],
  [5.36, 17.26, 0.35, 0.047], [-6.03, 18.46, 0.41, -0.056], [6.24, 19.04, 0.48, 0.011],
  [0.67, 20.56, 0.48, -0.058], [-0.34, 23.1, 0.52, 0.067], [6.98, 23.43, 0.43, 0.038],
  [-4.39, 23.85, 0.47, -0.062], [8.87, 25.56, 0.58, 0.04],
] as const;

type Point = [number, number, number];

/** Rasterise the actual triangles from the sun once. The map holds depth,
 * never a colour or a picture of the view. Perspective division happens at
 * every sample in the volume, including particles behind a branch. */
function* shadowMap(points: number[], faces: number[]) {
  const w = SHADOW_W, h = SHADOW_H;
  const depth = new Uint8Array(w * h).fill(255);
  const projected = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    if (i % 24576 === 0) yield;
    const inv = 1 / Math.max(0.01, points[i + 2] - LIGHT.z);
    projected[i] = ((points[i] - LIGHT.x) * inv * 0.5 + 0.59) * w - 0.5;
    projected[i + 1] = ((points[i + 1] - LIGHT.y) * inv * 0.75 + 0.51) * h - 0.5;
    projected[i + 2] = inv;
  }
  for (let i = 0; i < faces.length; i += 3) {
    if (i % 1536 === 0) yield;
    const a = faces[i] * 3, b = faces[i + 1] * 3, c = faces[i + 2] * 3;
    const ax = projected[a], ay = projected[a + 1];
    const bx = projected[b], by = projected[b + 1], cx = projected[c], cy = projected[c + 1];
    const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
    const right = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx)));
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
    const bottom = Math.min(h - 1, Math.floor(Math.max(ay, by, cy)));
    if (right < left || bottom < top) continue;
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(det) < 1e-6) continue;
    const ux = (cy - ay) / det, uy = (ax - cx) / det;
    const vx = (ay - by) / det, vy = (bx - ax) / det;
    for (let y = top; y <= bottom; y++) {
      let u = (left - ax) * ux + (y - ay) * uy;
      let v = (left - ax) * vx + (y - ay) * vy;
      for (let x = left; x <= right; x++, u += ux, v += vx) {
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = (1 - u - v) * projected[a + 2] + u * projected[b + 2] + v * projected[c + 2];
        const k = x + w * y;
        depth[k] = Math.min(depth[k], Math.round(255 / (52 * z)));
      }
    }
  }
  const map = new THREE.DataTexture(depth, w, h, THREE.RedFormat);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// Periodic ridged noise, about a metre across and four metres up the bole.
// A horizontal derivative is stored alongside height, so the finest fissures
// average into roughness in mip levels without a second displaced read.
function* barkMap(random: () => number) {
  const size = 256, wrap = size - 1;
  const seeds = new Float32Array(size * size);
  for (let i = 0; i < seeds.length; i++) seeds[i] = random();
  function value(x: number, y: number, w: number, h: number) {
    const fx = x * w, fy = y * h;
    const a = Math.floor(fx), b = Math.floor(fy);
    const l = a & (w - 1), r = (a + 1) & (w - 1);
    const j = (b & (h - 1)) * size, k = ((b + 1) & (h - 1)) * size;
    const u = fx - a, v = fy - b;
    const s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v);
    const top = seeds[j + l] * (1 - s) + s * seeds[j + r];
    const bottom = seeds[k + l] * (1 - s) + s * seeds[k + r];
    return top + t * (bottom - top);
  }
  const height = new Float32Array(seeds.length);
  for (let i = 0; i < height.length; i++) {
    if (i % 4096 === 0) yield;
    const x = (i & wrap) / size, y = Math.floor(i / size) / size;
    const bend = value(x, y, 8, 8) * 0.043 + value(x, y, 32, 32) * 0.008;
    const grain = value(x + bend, y, 32, 16);
    const ridge = Math.abs(grain + value(x + bend, y, 128, 128) * 0.23 - 0.61);
    const chip = value(x + bend, y, 128, 64) * 0.46 + value(x, y, 256, 128) * 0.24;
    height[i] = ease(0.014, 0.22, ridge) * 0.47 + 0.58 * chip + 0.12 * seeds[i];
  }
  const texels = new Uint8Array(size * size * 4);
  for (let i = 0; i < height.length; i++) {
    if (i % 8192 === 0) yield;
    const diff = height[(i & ~wrap) | ((i + 1) & wrap)] - height[(i & ~wrap) | ((i - 1) & wrap)];
    texels[4 * i] = 255 * height[i];
    texels[4 * i + 1] = 128 + 121 * Math.tanh(diff * 3);
    texels[4 * i + 2] = 255 * seeds[i];
    texels[4 * i + 3] = 255;
  }
  const map = new THREE.DataTexture(texels, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

/** Each stem is a string of cross sections with a local grain direction.
 * Tapered spurs grow from the same centre line as the fluted buttresses. */
function* grove() {
  let state = 80217;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const points: number[] = [], faces: number[] = [], bark: number[] = [];
  const stitch = (i: number, stride: number) => {
    faces.push(i - stride - 1, i - stride, i, i - stride - 1, i, i - 1);
  };
  const limb = (from: Point, to: Point, r0: number, r1: number, n: number) => {
    // Thin twigs have less than a pixel of radius. Form the silhouette
    // directly on a tapered strip in their own plane.
    if (r0 < -0.0022 * from[2]) {
      const dx = to[0] - from[0], dy = to[1] - from[1];
      const s = 1 / Math.max(1e-5, Math.hypot(dx, dy));
      for (const [i, p] of [from, to].entries()) {
        const r = (i ? r1 : r0) * s;
        if (i) stitch(points.length / 3 + 1, 2);
        points.push(p[0] - dy * r, p[1] + dx * r, p[2], p[0] + dy * r, p[1] - dx * r, p[2]);
        bark.push(0, 0.18, 1, 1, 0.24, 1);
      }
      return;
    }
    const direction = new THREE.Vector3().fromArray(to).sub(new THREE.Vector3().fromArray(from)).normalize();
    const tangent = new THREE.Vector3(0, Math.abs(direction.y) < 0.98 ? 1 : 0, 1).cross(direction).normalize();
    const perp = direction.clone().cross(tangent);
    for (const [k, end] of [from, to].entries()) {
      for (let j = 0; j <= n; j++) {
        const a = TAU * j / n;
        const r = k ? r1 : r0, u = Math.cos(a) * r, v = Math.sin(a) * r;
        if (k && j) stitch(points.length / 3, n + 1);
        points.push(end[0] + u * tangent.x + v * perp.x, end[1] + u * tangent.y + v * perp.y, end[2] + u * tangent.z + v * perp.z);
        bark.push(a * r0, end[1], 0);
      }
    }
  };
  // Separate seeds keep the primary branching silhouette independent of leaf count.
  let buds = 403;
  const leaf = () => ((buds = (Math.imul(22695477, buds) + 1) >>> 0) / 4294967296);
  function spray(end: Point, angle: number) {
    if (end[1] > 0.69 * -end[2] + 1.8 || end[2] < -29 || leaf() > 0.47) return;
    const l = 0.25 + leaf() * 0.62;
    const dx = l * Math.cos(angle), dz = l * Math.sin(angle);
    const lift = (leaf() - 0.6) * l;
    for (let i = 0; i < 11; i++) {
      const u = i / 11;
      const s = (leaf() * 0.6 + 0.19) * (1 - u * 0.56) * (i % 2 ? -1 : 1);
      const x = end[0] + dx * u, y = end[1] + lift * u, z = end[2] + dz * u;
      const ax = dz * s + dx * 0.35, az = -dx * s + dz * 0.35, ay = l * (leaf() - 0.6) * 0.67;
      const v = points.length / 3;
      const w = 0.017 + 0.034 * leaf();
      if (i % 3 === 1 || end[2] < -17 && (i % 2 || end[2] < -23)) continue;
      points.push(x, y, z, x + ax * 0.43 + w, y + ay * 0.45, z + az * 0.43,
        x + ax, y + ay, z + az, x + ax * 0.34 - w * 0.42, y + ay * 0.32 + w, z + az * 0.34);
      bark.push(0, 0.06, 1, 0, 0.31, 1, 0, 0.83, 1, 0, 0.41, 1);
      faces.push(v, v + 1, v + 2, v, v + 2, v + 3);
    }
  }
  function fork(start: Point, angle: number, l: number, r: number, rise: number, count: number) {
    const end: Point = [start[0] + Math.cos(angle) * l, start[1] + rise * l, start[2] + Math.sin(angle) * l];
    if (count || start[2] > -23 || r > 0.022) limb(start, end, r, r * 0.56, count >= 2 ? 5 : 3);
    if (!count) spray(end, angle);
    if (count) {
      fork(end, angle + 0.55 * random() - 0.32, l * (0.48 + 0.44 * random()), r * 0.62, rise * 0.56 + random() * 0.72 - 0.16, count - 1);
      fork(end, angle + (random() < 0.5 ? -1 : 1) * (0.51 + random()), l * (0.39 + random() * 0.41), r * 0.46, random() * 1.17 - 0.48, count - 1);
    }
  }
  const trees: number[][] = TREES.map(row => [...row]);
  for (let i = 0; i < 124; i++) {
    const d = 13 + 27.2 * random(), x = (random() - 0.5) * d * 2.06;
    if (d < 24 && Math.abs(x) < d * 0.51 || Math.abs(x / d - 0.147) < 0.084) continue;
    trees.push([x, d, 0.15 + 0.47 * random(), 0.13 * (random() - 0.5)]);
  }
  for (const [x, d, r, lean] of trees) {
    yield;
    const seed = random() * 16;
    const stem = (y: number): Point => [x + lean * y + 0.14 * Math.sin(0.63 * y + seed), y, -d + 0.19 * Math.cos(0.73 * y - seed)];
    const n = d < 8 ? 39 : d < 20 ? 18 : 8;
    // The low bands carry fine shadows across the bole. Keep the distant
    // silhouette much coarser above the highest shaft.
    const low = d < 13 ? 39 : d < 25 ? 23 : 7;
    const rows = low + (d < 25 ? 11 : 7);
    for (let j = 0; j <= rows; j++) {
      const h = j <= low ? -0.18 + (j / low) * 3.68
        : 3.5 + (j - low) / (rows - low) * Math.max(9.32, d * 0.89 - 3.68);
      const [cx, , cz] = stem(h);
      const heel = Math.exp(-Math.max(0, h) * 1.72);
      for (let k = 0; k <= n; k++) {
        const a = k / n * TAU;
        const flute = Math.cos(a * 7 + h * 0.38 + seed) * 0.074 + Math.sin(a * 11 - h * 0.51) * 0.031;
        const radius = r * (1 + flute + heel * (0.41 + Math.sin(5 * a + seed) * 0.28)
          + 0.046 * Math.sin(a * 3 - h * 1.02) - Math.min(0.54, h * 0.023));
        if (j && k) stitch(points.length / 3, n + 1);
        points.push(cx + radius * Math.cos(a), h, cz - radius * Math.sin(a));
        bark.push(a * r, h + seed, 0);
      }
    }
    if (d < 19) for (let i = 0; i < 10; i++) {
      // One continuous, ridged root. Lay the rings across a curving spine.
      const a = seed + 2.4 * i;
      const shoulder = 0.31 + 0.35 * random();
      const turn = (random() - 0.5) * 0.9;
      const rake = random() * 0.62;
      const [cx, , cz] = stem(shoulder);
      const n = d < 8 ? 11 : 6;
      const bands = d < 8 ? 10 : 5;
      for (let j = 0; j <= bands; j++) {
        const u = j / bands;
        const angle = a + turn * u + 0.1 * Math.sin(a + u * 5);
        const dist = r * (0.61 + (2.16 + rake) * u);
        const thick = r * (0.43 - 0.39 * u) * (1 + 0.14 * Math.sin(a + u * 8));
        const y = shoulder * (1 - u) ** 3 - 0.23 * u;
        for (let k = 0; k <= n; k++) {
          const t = TAU * k / n;
          const across = thick * Math.sin(t) * (1 + Math.cos(t * 5 + u * 3) * 0.13);
          if (j && k) stitch(points.length / 3, n + 1);
          points.push(cx + dist * Math.cos(angle) - across * Math.sin(angle), y + thick * Math.cos(t),
            cz + dist * Math.sin(angle) + across * Math.cos(angle));
          bark.push(t * thick, dist + a, 0);
        }
      }
    }
    for (let i = 0; i < 7; i++) {
      const h = 2.71 + i * 1.42 + 2.32 * random();
      const size = (i ? 0.57 + random() * 1.49 : 0.27 + 0.58 * random()) * (r + 0.53);
      fork(stem(h), seed + i * 2.4, size, r * (0.11 + 0.22 * random()), 0.9 * random() + 0.065, i && d < 28 ? 3 : 1);
    }
  }
  // Ragged clumps along the water's edge. Each blade bends with height.
  for (let j = 0; j < 560; j++) {
    if (j % 48 === 0) yield;
    const depth = 2.3 + 20 * random() ** 1.8;
    const x = (random() - 0.5) * depth * 2.2;
    if (Math.abs(x / depth - 0.16) < 0.24 + 0.085 * Math.sin(depth * 1.38)) continue;
    const height = 0.13 + random() ** 2 * 0.84;
    for (let k = 0; k < 11; k++) {
      const tilt = random() * TAU, size = height * (0.54 + random() * 0.64);
      const start = x + 0.47 * (random() - 0.5);
      if (k % 3 === 1 || depth > 8 && k % 2) continue;
      const bands = size < 0.3 || depth > 6.5 ? 2 : 3;
      for (let i = 0; i <= bands; i++) {
        const t = i / bands, w = 0.002 + size * 0.052 * (1 - t);
        const xx = start + Math.cos(tilt) * t * size * 0.95;
        const y = -0.022 + size * t * (1 - 0.53 * t);
        const z = -depth + Math.sin(tilt) * t * size;
        if (i) stitch(points.length / 3 + 1, 2);
        points.push(xx - w, y, z, xx + w, y, z + w);
        bark.push(0, t, 1, 1, t, 1);
      }
    }
  }
  // A low tangled edge, seen through the illuminated mist at the end of
  // the path. Let some spurs come right down to the surface of the water.
  for (let i = 0; i < 55; i++) {
    const x = 0.4 + random() * 11;
    const z = -31 - 9.4 * random();
    const h = 0.22 + random() ** 2 * (0.45 + Math.abs(x + z * 0.147) * 0.32);
    const base: Point = [x, -0.12, z];
    const tip: Point = [x + random() - 0.5, h, z + random()];
    limb(base, tip, h * 0.092, 0.031, 4);
    fork(tip, i * 2.4, 0.31 + 0.27 * random(), 0.032, 0.42, 2);
  }
  const normals = new Float32Array(points.length);
  const visible: number[] = [];
  const outside = (i: number) => {
    const x = points[3 * i], y = points[3 * i + 1], depth = -points[3 * i + 2];
    const edge = 0.93 + depth * 0.98;
    if (y > depth * 0.602 + 1.91) return 1;
    return x > edge ? 2 : x < -edge ? 4 : 0;
  };
  // Accumulate area-weighted normals while culling the high crowns.
  // Keep every face in the light map, including the off-camera ones.
  for (let i = 0; i < faces.length; i += 3) {
    if (i % 12288 === 0) yield;
    const a = faces[i], b = faces[i + 1], c = faces[i + 2];
    if (outside(a) & outside(b) & outside(c)) continue;
    const i0 = a * 3, i1 = b * 3, i2 = c * 3;
    const ux = points[i1] - points[i0], uy = points[i1 + 1] - points[i0 + 1], uz = points[i1 + 2] - points[i0 + 2];
    const vx = points[i2] - points[i0], vy = points[i2 + 1] - points[i0 + 1], vz = points[i2 + 2] - points[i0 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    // For a triangle this facing test is affine in the camera position.
    // Bound it over the full travel of the eye, including stage shake.
    // Keep both windings for leaves that can turn edge-on within the shot.
    const view = ny * (1.32 - points[i0 + 1]) - nx * points[i0] - nz * points[i0 + 2];
    const reach = 0.48 * Math.abs(nx) + 0.16 * Math.abs(ny) + 0.25 * Math.abs(nz);
    if (view >= -reach) visible.push(a, b, c);
    if (bark[i0 + 2]) {
      if (view <= reach) visible.push(a, c, b);
      continue;
    }
    for (let j = i; j <= i + 2; j++) {
      const k = faces[j] * 3;
      normals[k] += nx;
      normals[k + 1] += ny;
      normals[k + 2] += nz;
    }
  }
  for (let k = 0; k < normals.length; k += 3) {
    if (k % 24576 === 0) yield;
    const scale = 1 / (Math.sqrt(normals[k] ** 2 + normals[k + 1] ** 2 + normals[k + 2] ** 2) || 1);
    normals[k] *= scale;
    normals[k + 1] *= scale;
    normals[k + 2] *= scale;
  }
  const forest = new THREE.BufferGeometry();
  forest.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  forest.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  yield;
  forest.setAttribute('bark', new THREE.Float32BufferAttribute(bark, 3));
  forest.setIndex(new THREE.BufferAttribute(new Uint32Array(visible), 1));
  yield;
  const cells = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < cells.length; i++) cells[i] = random() * 256;
  const noise = new THREE.DataTexture(cells, 256, 256);
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.generateMipmaps = true;
  noise.minFilter = THREE.LinearMipMapLinearFilter;
  noise.magFilter = THREE.LinearFilter;
  noise.needsUpdate = true;
  return { forest, shadow: yield* shadowMap(points, faces), noise, bark: yield* barkMap(random) };
}

const forestModel = sceneModel(grove);

/** A low clearing just before sunrise. The same light-space depth test shades
 * the trees, the wet clearing, the volume and individual airborne motes. */
export class DaybreakScene implements VizScene {
  static readonly prepare = forestModel.prepare;
  readonly name = 'DAYBREAK';
  readonly group = new THREE.Group();
  readonly fogNear = 23;
  readonly fogFar = 180;
  private readonly landscape = forestModel.get();
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly clock = uniform(0);
  private readonly haze = uniform(1);
  private readonly rays = uniform(new THREE.Vector3());
  private readonly flare = uniform(new THREE.Vector2());
  private readonly glint = uniform(0);
  private readonly prism = uniform(0);
  private readonly soft = uniform(0);
  private readonly distance = uniform(new THREE.Vector3());
  private readonly power = uniform(new THREE.Vector3());
  private readonly ages = [99, 99, 99];
  private readonly cover = varyingProperty('float', 'sunOnBark');
  private readonly skyField = varyingProperty('vec4', 'daybreakAir');
  private readonly trunkField = varyingProperty('vec4', 'daybreakWood');
  private readonly horizon = varyingProperty('vec3', 'daybreakHorizon');
  private readonly solid: THREE.Material[];
  private readonly ambient = new THREE.BufferAttribute(new Float32Array(12), 3);
  private last = -Infinity;
  private kicks = 0;
  private snares = 0;
  private lastFlare = -Infinity;
  private lastBreak = -Infinity;
  private drops = 0;
  private opening = 0;

  constructor() {
    // A depth test keeps the water shader off hidden fragments.
    const plate = screenPlate('DAYBREAK clearing', () => this.clearing(), 11);
    const material = plate.material as THREE.MeshBasicNodeMaterial;
    material.depthTest = true;
    plate.geometry = new THREE.PlaneGeometry(2, 2, 224, 126);
    material.vertexNode = Fn(() => {
      const eye = cameraPosition.div(SCALE).toVar();
      const ray = normalize(screenRay()).toVar();
      this.skyField.assign(this.march(eye, ray, this.reach(eye, ray), SKY_STEPS));
      this.horizon.assign(this.sunrise(eye, ray));
      return vec4(positionGeometry.xy, 1, 1);
    })();
    // Compile the clearing in parallel. The wood follows the cheaper dust shader.
    const grove = new THREE.Group();
    const wood = this.timber();
    // Both surfaces fully replace the shared backdrop. Keep transparent
    // draw ordering and skip reading four destination samples at full gain.
    this.solid = [material, wood.material];
    for (const surface of this.solid) surface.blending = THREE.NoBlending;
    grove.add(this.dust(), wood);
    this.group.add(grove, plate);
  }

  /** Sample the cone from the sun. Tree depths cut every shaft, reflection
   * and spore. The nonuniform angular openings belong to the light source. */
  private passage(p: Vector) {
    const along = p.z.sub(LIGHT.z).max(0.02).toVar();
    const slope = p.xy.sub(SUN.xy).div(along).toVar();
    const q = slope.mul(vec2(0.5, 0.75)).add(vec2(0.59, 0.51)).toVar();
    const intercept = texture(this.landscape.shadow, q, float(0)).r.mul(52).toVar();
    return smoothstep(-0.59, 0.61, intercept.sub(along));
  }

  // Planes through the eye and light are invariant along a sample ray. Hoist
  // the canopy aperture and phase function out of the density integral.
  private aperture(ray: Vector, sun: Vector) {
    const offset = ray.xy.mul(sun.z).sub(sun.xy.mul(ray.z)).toVar();
    const aim = offset.div(length(vec3(offset, 0.023))).toVar();
    const slit = (slope: number | Scalar, width: number) =>
      exp(sq(aim.y.sub(aim.x.mul(slope))).mul(-width));
    const west = smoothstep(-0.03, 0.28, aim.x);
    const fall = slit(0.47, 162).mul(3.51).add(slit(0.32, 1020).mul(2.56))
      .add(slit(0.63, 930).mul(1.77)).add(slit(0.16, 459).mul(2.28));
    const east = slit(-1.31, 36).mul(0.49).add(slit(-0.79, 54).mul(0.21));
    const shaft = mix(east, fall.mul(0.76), west);
    const sweep = slit(this.rays.x, 75).mul(west).mul(this.rays.y);
    const flash = slit(this.flare.x, 314).mul(this.flare.y).mul(smoothstep(0.04, 0.41, aim.y));
    const scatter = shaft.add(sweep).add(flash).mul(smoothstep(-0.32, 0.11, aim.y));
    return scatter.add(sq(aim.y.max(0)).mul(0.22)).add(0.106).toVar();
  }

  /** Integrate per vertex to the *actual* depth of each surface. The
   * clearing has its own regularly subdivided grid. Preserve discontinuities
   * between silhouette, ground and sky without a full-size blur. */
  private march(eye: Vector, ray: Vector, reach: Scalar, steps: number) {
    const stride = reach.div(steps).toVar();
    const point = eye.add(ray.mul(stride.mul(0.5))).toVar();
    const delta = ray.mul(stride).toVar();
    const clear = float(1).toVar();
    const light = vec2(0).toVar();
    const flow = vec2(this.clock.mul(0.68), this.clock.mul(-0.31)).toVar();
    Loop(steps, () => {
      const head = point.y.max(0);
      const low = exp(head.mul(-0.49).div(this.haze)).toVar();
      const drift = point.xy.mul(vec2(0.51, 1.17)).add(point.z.mul(vec2(0.23, 0.19))).add(flow);
      const air = texture(this.landscape.noise, drift.div(256), float(0)).r;
      const fog = low.mul(0.93).add(0.34).mul(this.haze).mul(air.add(0.58)).mul(stride).mul(0.04).min(0.41).toVar();
      const damp = smoothstep(5.1, 12.9, point.z.negate());
      const lit = this.passage(point).mul(damp).toVar();
      const offset = this.distance.add(point.z).toVar();
      const pulse = dot(exp3(offset.mul(offset).mul(-0.329)), this.power);
      const scatter = lit.mul(air.mul(1.29).add(0.145).add(pulse.mul(3.51)));
      light.addAssign(vec2(scatter, pulse).mul(clear.mul(fog)));
      clear.mulAssign(oneMinus(fog));
      point.addAssign(delta);
    });
    // Interpolate transmittance and in-scattered radiance separately.
    // Preserve the full resolution of both the bark and the wet ground.
    const field = vec3(clear, light).toVar();
    const sun = normalize(SUN.sub(eye)).toVar();
    const facing = sun.sub(ray).toVar();
    const ratio = float(1).div(dot(facing, facing).mul(7.9).add(1)).toVar();
    const beam = this.aperture(ray, sun);
    const scatter = field.y.mul(beam).mul(ratio.mul(1.96).add(0.59)).mul(this.rays.z).toVar();
    const veiled = sq(oneMinus(field.x)).mul(ratio.mul(0.72).add(0.67)).mul(this.rays.z);
    const fog = ceiling(this.main.mul(veiled).add(this.hot.mul(field.z.mul(0.61))), 5.08);
    const sunlight = mix(mix(this.main, this.side, 0.47), this.hot, 0.33);
    const direct = ceiling(sunlight.mul(scatter).mul(1.73), 5.7);
    return vec4(fog.add(direct), field.x);
  }

  private reach(eye: Vector, ray: Vector) {
    const edge = float(-FAR).sub(eye.z).div(ray.z.min(-0.1));
    return min(eye.y.div(ray.y.negate().max(0.002)), edge);
  }

  private timber() {
    const geo = this.landscape.forest;
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: true, depthTest: true, side: THREE.FrontSide, fog: false,
    });
    material.name = 'DAYBREAK cambium';
    const place = varying(positionGeometry);
    const barkLight = varyingProperty('vec3', 'daybreakBarkLight');
    const grain = varying(attribute<'vec3'>('bark', 'vec3'));
    material.vertexNode = Fn(() => {
      const eye = cameraPosition.div(SCALE).toVar();
      const relative = positionGeometry.sub(eye).toVar();
      const d = length(relative).max(0.001).toVar();
      const back = normalize(SUN.sub(positionGeometry)).toVar();
      const normal = attribute<'vec3'>('normal', 'vec3');
      const drag = vec3(normal.z, 0.12, normal.x.negate());
      // Evaluate the first two components of the perturbed diffuse term
      // before interpolating. Only bark height and slope need a texel.
      const rim = oneMinus(abs(dot(relative.div(d), normal)).clamp(0, 1));
      barkLight.assign(vec3(dot(normal, back), dot(drag, back), rim.mul(rim).mul(rim)));
      this.cover.assign(this.passage(positionGeometry.add(back.mul(0.73))));
      this.trunkField.assign(this.march(eye, relative.div(d), d, WOOD_STEPS));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(positionGeometry.mul(SCALE), 1)));
    })();
    material.fragmentNode = Fn(() => {
      const pixel = length(fwidth(grain.xy)).toVar();
      const calm = oneMinus(smoothstep(0.012, 0.081, pixel)).mul(oneMinus(this.soft.mul(0.62)));
      const bark = texture(this.landscape.bark, grain.xy.mul(vec2(0.87, 0.25))).rgb.toVar();
      const relief = mix(0.22, sq(bark.x).mul(1.28), calm).toVar();
      const rim = barkLight.z;
      const diffuse = barkLight.x.add(barkLight.y.mul(bark.y.sub(0.5)).mul(calm));
      const shine = diffuse.max(0).mul(0.79).add(rim.mul(0.37));
      const cover = this.cover;
      const stain = mix(this.side, this.main, smoothstep(0.16, 1.32, place.y));
      const gleam = relief.mul(shine).mul(cover.mul(0.79).add(0.26)).mul(this.rays.z);
      const wet = gleam.add(rim.mul(relief).mul(bark.z.add(0.52)).mul(3.19)).add(relief.mul(0.034));
      const occlusion = smoothstep(-0.03, 0.48, place.y).mul(0.9).add(0.1);
      const blade = sq(grain.y.clamp(0, 1)).mul(cover.mul(0.22).add(0.051));
      const value = mix(ceiling(stain.mul(wet.add(0.0035)), 1.8), this.main.mul(blade), grain.z);
      return vec4(value.mul(occlusion).mul(this.trunkField.w).add(this.trunkField.xyz), this.fade);
    })();
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    return mesh;
  }

  private sunrise(eye: Vector, ray: Vector) {
    const sky = normalize(SUN.sub(eye)).toVar();
    const gap = length(ray.sub(sky)).toVar();
    const corona = exp(sq(gap).mul(-36)).mul(0.66).add(exp(gap.mul(-3.2)).mul(0.31));
    // Register the three lobes of the solar core through the common stage
    // lens. The rest of the image keeps the normal performance optics.
    const offset = ray.sub(sky).toVar();
    const span = this.prism.mul(ray.z.negate());
    const bands = vec3(offset.x).add(vec3(span.negate(), 0, span)).toVar();
    const disc = exp3(bands.mul(bands).add(dot(offset.yz, offset.yz)).mul(-1940));
    const canopy = texture(this.landscape.noise, ray.xy.mul(vec2(0.083, 0.124)), float(0)).g;
    const ambient = mix(this.main, this.side, ray.y.add(0.34).clamp(0, 1)).mul(this.rays.z).mul(0.18);
    const height = smoothstep(0.042, 0.53, ray.y);
    const glow = mix(this.main, this.side, 0.64).mul(corona).mul(this.rays.z).mul(1.18);
    const cloud = ambient.mul(canopy.mul(0.77).add(0.36)).mul(oneMinus(height.mul(0.88)));
    const source = disc.mul(this.hot.rgb).mul(this.rays.z.sub(0.76)).mul(13.7).mul(canopy.mul(0.32).add(0.84));
    return ceiling(cloud.add(glow), 4.18).add(source);
  }

  private clearing() {
    const eye = cameraPosition.div(SCALE).toVar();
    const ray = normalize(screenRay()).toVar();
    const sky = normalize(SUN.sub(eye)).toVar();
    const t = this.reach(eye, ray).toVar();
    const world = eye.add(ray.mul(t)).toVar();

    // Fragments of a broken reflection. Wet hollows reach the horizon.
    const p = world.xz;
    const dx = dFdx(p).toVar(), dy = dFdy(p).toVar();
    const floor = oneMinus(smoothstep(-0.61, 0.43, world.y.sub(0.72))).mul(smoothstep(-FAR, -29, world.z));
    const surface = vec3(this.horizon).toVar();
    // Take derivatives unconditionally, so the sky can skip all pool reads.
    If(floor.greaterThan(0), () => {
      const cell = length(abs(dx).add(abs(dy))).toVar();
      const detail = (x: number, y: number) => {
        const scale = vec2(x, y);
        return texture(this.landscape.noise, p.mul(scale)).grad(dx.mul(scale), dy.mul(scale));
      };
      const grit = detail(0.32, 0.32).toVar();
      const wet = detail(0.006, 0.0034).r.toVar();
      const patch = detail(0.031, 0.076).gb.toVar();
      const water = smoothstep(0.32, 0.67, wet.mul(0.73).add(patch.x.mul(0.28)).add(grit.b.mul(0.14))).toVar();
      const path = p.x.add(p.y.mul(0.147));
      const near = oneMinus(smoothstep(0.027, 0.26, cell));
      const chips = grit.rg.sub(0.5).mul(near);
      const ripple = patch.sub(0.5).mul(vec2(0.069, 0.23)).add(chips.mul(0.105)).toVar();
      const bounce = vec2(ray.x, ray.y.negate()).add(ripple).sub(sky.xy).toVar();
      const glimmer = exp(sq(bounce.x).mul(-128).sub(sq(bounce.y).mul(29))).toVar();
      const sharp = exp(sq(bounce.x).mul(-425).sub(sq(bounce.y).mul(292)));
      const opening = exp(sq(path).mul(-0.15));
      const silver = this.passage(world).mul(water.mul(0.76).add(0.23)).mul(opening.mul(0.81).add(0.18));
      const bank = this.main.mul(grit.g.mul(0.017).add(silver.mul(0.067)));
      const streak = this.side.mul(glimmer.mul(0.41)).add(this.hot.mul(sharp.mul(0.76))).mul(this.rays.z);
      const corrugation = detail(0.029, 0.127).r;
      const mirror = smoothstep(0.33, 0.79, corrugation.add(patch.y.mul(0.21))).mul(near);
      const streaks = mirror.mul(3.6).add(0.51).mul(water.mul(water).add(silver));
      const pool = ceiling(streak.mul(streaks), 2.97);
      const fire = this.hot.mul(sq(sharp)).mul(sq(mirror)).mul(water).mul(0.81);
      const soil = bank.add(pool).add(fire);
      surface.assign(mix(this.horizon, soil, floor));
    });
    return vec4(surface.mul(this.skyField.w).add(this.skyField.xyz), this.fade);
  }

  private dust() {
    const geometry = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geometry.index = quad.index;
    geometry.setAttribute('color', this.ambient.setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.instanceCount = MOTES;
    const values = new Float32Array(MOTES * 4);
    for (let i = 0; i < MOTES; i++) {
      values.set([i * 0.754877666 % 1, i * 0.569840291 % 1, i * 0.414213562 % 1, i * 0.342691 % 1], i * 4);
    }
    geometry.setAttribute('mote', new THREE.InstancedBufferAttribute(values, 4));
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    material.name = 'DAYBREAK spores';
    const flux = varyingProperty('float', 'daybreakFlux');
    const corner = varyingProperty('vec2', 'daybreakCorner');
    material.vertexNode = Fn(() => {
      const seed = attribute<'vec4'>('mote', 'vec4');
      const depth = seed.x.mul(18).add(1.6).toVar();
      const age = fract(this.clock.mul(0.093).add(seed.w)).toVar();
      const drift = seed.z.mul(81).add(this.clock.mul(0.94));
      const point = vec3(seed.y.sub(0.49).mul(depth).mul(1.38).add(sin(drift).mul(0.29)).add(age.mul(1.64)),
        seed.z.mul(4.58).add(cos(drift.mul(0.73)).mul(0.31)).add(age.mul(0.58)), depth.negate()).toVar();
      const view = cameraViewMatrix.mul(vec4(point.mul(SCALE), 1)).toVar();
      const size = depth.mul(0.00182).add(0.004).mul(SCALE).mul(this.soft.mul(1.92).add(1));
      const eye = cameraPosition.div(SCALE);
      const beam = this.aperture(normalize(point.sub(eye)), normalize(SUN.sub(eye)));
      const lit = this.passage(point).mul(smoothstep(3.8, 9.4, depth)).mul(smoothstep(0.67, 1.25, beam)).toVar();
      const life = sin(age.mul(Math.PI));
      flux.assign(sq(life).mul(lit).mul(smoothstep(0.47, 0.99, sin(drift.mul(2.3)))).mul(this.glint));
      corner.assign(positionGeometry.xy);
      return cameraProjectionMatrix.mul(vec4(view.xy.add(corner.mul(size)), view.z, 1));
    })();
    const spot = oneMinus(dot(corner, corner)).max(0);
    material.fragmentNode = vec4(varying(attribute<'vec3'>('color', 'vec3')).mul(flux).mul(sq(spot)), this.fade);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = 12;
    mesh.frustumCulled = false;
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const hit = this.reaction;
    hit.update(frame, time);
    const dt = time - this.last;
    const reset = dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001;
    this.last = time;
    if (reset) {
      this.ages.fill(99);
      this.lastFlare = this.lastBreak = -Infinity;
    } else {
      for (let i = 0; i < this.ages.length; i++) this.ages[i] = Math.min(this.ages[i] + dt, 99);
    }
    if (hit.kickCount !== this.kicks) {
      this.kicks = hit.kickCount;
      this.ages[this.kicks % 3] = hit.kickAge;
    }
    for (let i = 0; i < 3; i++) {
      const p = Math.min(1, this.ages[i] / TRAVEL);
      this.distance.value.setComponent(i, 1.8 + 22.2 * (1 - p) ** 1.34);
      this.power.value.setComponent(i, ease(0, 0.079, p) * (1 - ease(0.72, 1, p)) * (0.41 + 0.79 * frame.intensity));
    }
    if (hit.snareCount !== this.snares) {
      this.snares = hit.snareCount;
      if (time - hit.snareAge - this.lastFlare >= FLASH_GAP) {
        this.lastFlare = time - hit.snareAge;
        this.flare.value.x = [0.47, -1.31, 0.32, 0.63, -0.79][this.snares % 5];
      }
    }
    const strike = time - this.lastFlare;
    this.flare.value.y = ease(0, 0.046, strike) * Math.exp(-strike / 0.163) * 8.2;
    if (hit.dropCount !== this.drops) {
      this.drops = hit.dropCount;
      if (time - hit.dropAge - this.lastBreak >= DROP) this.lastBreak = time - hit.dropAge;
    }
    const age = time - this.lastBreak;
    this.opening = ease(0, 0.14, age) * (1 - ease(1.1, DROP, age));
    const drift = 0.06 * Math.sin(0.32 * time);
    const sweep = 0.052 + 1.24 * ease(0, 1.68, age);
    this.rays.value.set(0.45 + drift + (sweep - 0.45) * this.opening, 0.14 + 4.46 * this.opening,
      1.07 + 0.16 * frame.intensity + 0.26 * this.opening);
    this.prism.value = 0.46 * (0.0005 + 0.0035 * frame.kick * frame.intensity + 0.008 * frame.drop);
    this.soft.value = Math.max(1 - ease(0.73, 1.78, age), frame.kick * frame.intensity * 0.65);
    this.glint.value = (0.044 + 5.2 * frame.high) * (1 - this.soft.value * 0.976) ** 2;
    this.haze.value = 0.88 + 0.52 * frame.bass;
    if ((fade < 1) !== (this.fade.value < 1)) {
      for (const surface of this.solid) {
        surface.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
        surface.needsUpdate = true;
      }
    }
    this.fade.value = fade;
    this.clock.value = time;
    level(this.main.value.copy(colors.main), 0.34);
    level(companion(this.side.value, colors.main), 0.37);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.73);
    // Cooler lower rims give the illuminated motes a soft, hot leading edge.
    for (let i = 0; i < 4; i++) {
      const col = i < 2 ? this.hot.value : this.main.value;
      const power = (i % 2 ? 1.22 : 0.89) * this.rays.value.z;
      this.ambient.setXYZ(i, col.r * power, col.g * power, col.b * power);
    }
    this.ambient.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose) {
    const x = 0.39 * Math.sin(0.31 * time);
    const z = 0.23 * Math.cos(0.23 * time);
    out.position.set(x, 1.32 + 0.073 * Math.cos(time * 0.56), z).multiplyScalar(SCALE);
    out.target.set(0.45 + x * 0.25, 2.81 + 0.29 * this.opening, -21).multiplyScalar(SCALE);
    out.fov = 52;
    out.roll = 0.008 * Math.sin(0.41 * time);
  }
}
