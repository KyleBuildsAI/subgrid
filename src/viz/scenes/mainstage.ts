import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, Fn,
  fract, max, mix, normalize, oneMinus, positionGeometry, sin, smoothstep, texture,
  uniform, varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar } from './screen';

const TAU = Math.PI * 2;
const WHITE = new THREE.Color(1, 1, 1);
const YAW = 0.178;
const SCALE = 6; // Scene units per metre. Keeps the shared camera kick small at the nearest wrist.
type Station = [x: number, y: number, z: number, width: number, depth?: number];

function bell(x: Scalar, k: number) {
  return exp(x.mul(x).mul(-k));
}

function* venue() {
  let seed = 0xe93bc9;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const size = 512;
  const pixels = new Uint8Array(size * size * 4);
  const air = new Float32Array(256 * 256);
  for (let i = 0; i < air.length; i++) {
    if (i && !(i % 8192)) yield;
    air[i] = rand();
  }
  const at = (x: number, y: number, n: number) => air[(x & (n - 1)) + 256 * (y & (n - 1))];
  function noise(u: number, v: number, n: number) {
    const a = Math.floor(u * n), b = Math.floor(v * n);
    const x = ease(0, 1, u * n - a), y = ease(0, 1, v * n - b);
    return (1 - y) * ((1 - x) * at(a, b, n) + x * at(a + 1, b, n))
      + y * ((1 - x) * at(a, b + 1, n) + x * at(a + 1, b + 1, n));
  }
  for (let y = 0; y < size; y++) {
    if (!(y % 4)) yield;
    for (let x = 0; x < size; x++) {
      const k = (y * size + x) * 4, u = x / size, v = y / size;
      pixels[k] = 255 * (0.43 * noise(u, v, 8) + 0.27 * noise(u, v, 16)
        + 0.15 * noise(u, v, 32) + 0.09 * noise(u, v, 64) + 0.045 * noise(u, v, 128) + 0.015 * noise(u, v, 256));
      pixels[k + 1] = 255 * noise(v, u, 8);
      pixels[k + 2] = 255 * noise(u, v, 32);
      pixels[k + 3] = 255 * rand();
    }
  }
  const smoke = new THREE.DataTexture(pixels, size, size);
  smoke.wrapS = smoke.wrapT = THREE.RepeatWrapping;
  smoke.generateMipmaps = true;
  smoke.minFilter = THREE.LinearMipMapLinearFilter;
  smoke.magFilter = THREE.LinearFilter;
  smoke.needsUpdate = true;
  yield;

  // Sweep cross sections normal to the path in elevation. Widen along
  // the camera axis separately for foreshortened fingers, cloth and ears.
  let phase = 0, moving = 0, wrist = 0;
  // Leave room for the fine near silhouettes. Direct writes avoid copying
  // large JS arrays into render buffers while the outgoing scene is live.
  const capacity = 192512;
  const xyz = new Float32Array(capacity * 3), normal = new Float32Array(capacity * 3);
  const gait = new Float32Array(capacity * 4), faces = new Uint32Array(capacity * 6);
  let vertices = 0, indices = 0;
  function triangle(a: number, b: number, c: number) {
    faces[indices++] = a;
    faces[indices++] = b;
    faces[indices++] = c;
  }
  function sweep(path: Station[], finish: number, n = 7, rough = 0) {
    const base = vertices;
    if (base + path.length * n > capacity) throw new Error('MAINSTAGE crowd capacity');
    for (let i = 0; i < path.length; i++) {
      const [x, y, z, rx, rz = rx] = path[i];
      const a = path[Math.max(0, i - 1)], b = path[Math.min(i + 1, path.length - 1)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const u = (b[0] - a[0]) / len, v = (b[1] - a[1]) / len, dr = (b[3] - a[3]) / len;
      for (let j = 0; j < n; j++) {
        const t = (j + 0.5) * TAU / n;
        const tilt = wrist && moving === 1 ? Math.sin(phase * 4.55) : 0;
        const c = Math.cos(t), s = Math.sin(t), w = rough ? 1 + rough * (rand() - 0.5) : 1;
        const lateral = tilt * 0.043 * (y - 1.36) * wrist;
        const pos = vertices * 3, attr = vertices * 4;
        xyz[pos] = x + v * c * rx * w + lateral;
        xyz[pos + 1] = y - u * c * rx * w;
        xyz[pos + 2] = z + s * rz * w;
        normal[pos] = v * c - u * dr;
        normal[pos + 1] = -u * c - v * dr;
        normal[pos + 2] = s * rx / Math.max(rz, 0.0001);
        gait[attr] = phase;
        gait[attr + 1] = moving;
        gait[attr + 2] = wrist;
        gait[attr + 3] = finish;
        vertices++;
        if (i) {
          const p = base + i * n + j, q = base + i * n + (j + 1) % n;
          triangle(p - n, p, q);
          triangle(p - n, q, q - n);
        }
      }
    }
    for (let i = 2; i < n; i++) {
      const k = base + (path.length - 1) * n;
      triangle(base, base + i - 1, base + i);
      triangle(k, k + i, k + i - 1);
    }
  }
  const bar = (x: number, y: number, X: number, Y: number, z: number, r: number, finish = 0.68) =>
    sweep([[x, y, z, r], [X, Y, z, r]], finish, 5);
  const lamps: number[] = [];
  const roof = (x: number) => 11.07 - 0.022 * x * x;
  for (let i = -28; i < 28; i++) {
    if (!(i % 5)) yield;
    const x = 0.54 * i, b = x + 0.54;
    const y = roof(x), v = roof(b);
    for (const h of [0, 0.39, 0.51]) bar(x, y + h, b, v + h, 1.18, 0.038);
    bar(x, y, b, v + 0.39, 1.17, 0.018);
    bar(x, y + 0.39, b, v, 0.9, 0.02, 0.27);
    if (i % 2 === 0) {
      bar(x, y + 0.39, x, y - 0.32, 1.15, 0.019);
      sweep([[x, y, 1.16, 0.128], [x, y - 0.105, 1.16, 0.236], [x, y - 0.188, 1.16, 0.213],
        [x, y - 0.3, 1.16, 0.174], [x, y - 0.42, 1.22, 0.138]], 0.42);
      lamps.push(x, y - 0.31, 1.417, 1);
    }
    if (i % 4 === 0) {
      const v0 = roof(x + 2.16);
      for (let j = 0; j < 12; j++) {
        const wire = (f: number) => y + (v0 - y) * f - (1.1 + 0.37 * Math.sin(i)) * f * (1 - f);
        bar(x + j * 0.18, wire(j / 12), x + (j + 1) * 0.18, wire((j + 1) / 12), 0.78, 0.013, 0.3);
      }
    }
  }
  for (const side of [-1, 1]) {
    const x = side * 9.55;
    for (let j = 0; j < 16; j++) {
      const y = j * 0.59 + 2.42;
      bar(x - 0.25, y, x + 0.25, y + 0.59, 1, 0.029);
      bar(x + 0.25, y, x - 0.25, y + 0.59, 1.12, 0.028);
      if (j % 2 === 0) lamps.push(x, y, 1.32, 2);
    }
    for (const d of [-0.25, 0.25]) bar(x + d, 2.3, x + d, 11.84, 1.04, 0.072);
    for (const d of [0, 0.65]) bar(x, 10 + d, side * 0.46, 14.27, 1, 0.045);
    for (const y of [11.18, 11.79, 11.865]) bar(x - 0.31, y, x + 0.31, y, 1.09, 0.046, 0.93);
    bar(x, 11.84, x + side * 4.62, 3, 0.4, 0.017);
    bar(x, 11.84, x, 12.42, 1.06, 0.035);
    bar(x, 11.83, side * 1.1, 15.1, 0.89, 0.012);
    for (let j = 0; j < 16; j++) {
      const k = side * (1.64 + j * 0.451), v = k + side * 0.451;
      const y = 11.24 - k * k * 0.0246, f = 11.24 - v * v * 0.0246;
      bar(k, y + 0.26, v, f + 0.26, -1.84, 0.022);
      bar(k, y, v, f, -1.84, 0.027);
      bar(k, y, v, f + 0.26, -1.84, 0.014);
      bar(k, y, k, y + 0.26, -1.84, 0.018);
      if (!(j % 4)) bar(k, y, k, y + 4.83, -1.84, 0.013);
      if (j === 15) bar(v, f, v, f + 0.26, -1.84, 0.027);
      if (j % 4 === 2) continue;
      sweep([[k, y, -1.84, 0.094], [k, y - 0.082, -1.84, 0.162],
        [k, y - 0.197, -1.8, 0.124]], 0.72);
      lamps.push(k, y - 0.143, -1.58, 4);
    }
    for (const d of [-0.37, 0.37, 0.43]) bar(x * 0.829 + d, 9.91, x * 0.829 + d, 8.92, 1.47, 0.016);
    // A line array curls toward the front rows at the bottom. Separate
    // folded baffles, side plates, shackle bars and a hanging power loop.
    let z = 1.54;
    for (let j = 0; j < 12; j++) {
      const y = 9.04 - 0.283 * j, c = x * 0.829 + side * j * 0.009;
      const dz = 0.006 + 0.16 * (j / 12) ** 3;
      sweep([[c, y, z, 0.701, 0.37], [c, y - 0.025, z, 0.73, 0.42],
        [c, y - 0.242, z + dz, 0.73, 0.43], [c, y - 0.276, z + dz, 0.682, 0.37]], 0.23, 4);
      for (const d of [-0.51, 0.51]) bar(c + d, y, c + d, y - 0.266, z + 0.285, 0.029, 0.95);
      bar(c - 0.48, y - 0.025, c + 0.48, y - 0.025, z + 0.298, 0.018, 0.69);
      if (j % 3 === 0) {
        const edge = c + side * 0.487;
        sweep([[edge, y, z, 0.014], [edge + side * 0.118, y - 0.12, z, 0.015],
          [edge + side * 0.122, y - 0.43, z, 0.015], [edge, y - 0.61, z, 0.014]], 0.17, 5);
      }
      z += dz;
    }
    yield;
  }
  // Deck, flight case seams, control bank and louvers beneath the riser.
  sweep([[-15, 1.78, 0.6, 1.02, 2], [15, 1.78, 0.6, 1.02, 2]], 0.17, 4);
  bar(-13, 2.5, 13, 2.5, 2.02, 0.04);
  for (let i = -11; i <= 11; i++) {
    const x = i * 0.868;
    sweep([[x, 2.48, 1.59, 0.147], [x, 2.56, 1.62, 0.218], [x, 2.73, 1.64, 0.176],
      [x, 2.84, 1.67, 0.128], [x, 2.877, 1.67, 0.079]], 0.62, 8);
    lamps.push(x, 2.746, 1.851, 0);
  }
  sweep([[-2.86, 3.28, 0.39, 1.25, 1], [-2.48, 3.39, 0.39, 1.44, 1],
    [2.48, 3.39, 0.39, 1.44, 1], [2.86, 3.28, 0.39, 1.25, 1]], 0.18, 4);
  for (const y of [2.73, 3.4, 4.16, 4.386]) bar(-2.54, y, 2.54, y, 1.137, 0.019, 0.97);
  for (const x of [-2.4, -1.2, 0, 1.2, 2.4]) {
    bar(x, 2.66, x, 4.386, 1.14, 0.013);
    for (const y of [3.26, 3.53]) bar(x - 0.043, y, x + 0.043, y, 1.16, 0.022);
  }
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = s * (2.99 + i * 0.82), y = 3.85 - i * 0.444;
      sweep([[x, 2.47, 0.338, 0.57, 0.48], [x, y, 0.332, 0.57, 0.54]], 0.235, 4);
      bar(x - 0.43, y, x + 0.43, y, 0.737, 0.025, 1);
      bar(x, y - 0.32, x, y, 0.737, 0.014, 0.86);
    }
    sweep([[1.82 * s, 4.316, 0.53, 0.295], [1.76 * s, 4.51, 0.53, 0.258],
      [1.79 * s, 4.63, 0.53, 0.24]], 0.44, 4);
    bar(0.7 * s, 4.42, 1.61 * s, 4.42, 0.62, 0.061);
  }
  // Recessed grips, catches and the patch rail under the decks.
  for (const s of [-1, 1]) {
    for (const i of [0, 1]) {
      const x = s * (0.547 + i * 1.291);
      for (const y of [3.62, 3.827]) bar(x - 0.142, y, x + 0.142, y, 1.128, 0.012, 0.61);
      bar(x - 0.095, 3.751, x + 0.095, 3.751, 1.146, 0.024, 0.832);
      for (const a of [-1, 1]) {
        const u = x + a * 0.142;
        bar(u, 3.62, u, 3.827, 1.128, 0.01, 0.674);
        const b = x + a * 0.344;
        bar(b, 3.31, b, 3.46, 1.148, 0.041);
        bar(b - 0.039, 3.437, b + 0.039, 3.437, 1.194, 0.018, 1.01);
      }
    }
    for (const j of [0, 1]) bar(s * 0.03, 4.288 + 0.062 * j, s * 2.325, 4.288 + 0.062 * j, 1.168, 0.013);
  }
  for (let i = 0; i < 9; i++) {
    const x = [-1.862, -1.646, -1.626, -1.412, -1.119, 0.338, 0.714, 1.226, 1.755][i];
    const bend = Math.cos(i * 6.635 - 1.2);
    const line: Station[] = [];
    for (let j = 0; j <= 18; j++) {
      const t = j / 18, f = t * (1 - t);
      line.push([x + t * (i % 4 ? 0.51 + 0.39 * bend : -0.203) - f * 0.224,
        4.445 - (0.814 + 1.48 * Math.abs(bend)) * f - t * (i % 4 ? 0.08 : 0.991),
        1.193 + 0.124 * f, 0.011]);
    }
    sweep(line, 0.707, 5);
    const [px, py, pz] = line[line.length - 1];
    sweep([[px, py - 0.046, pz, 0.036], [px, py + 0.023, pz, 0.035],
      [px, py + 0.072, pz, 0.018]], 0.852, 6);
    bar(x - 0.013, 4.38, x, 4.485, 1.19, 0.026, 0.861);
    lamps.push(x + 0.06, 4.316, 1.21, 3);
  }
  for (const x of [-2.464, -2.376, 2.376, 2.464]) {
    bar(x, 2.61, x, 4.382, 1.15, 0.027, 0.936);
    for (const y of [2.867, 3.21, 3.8, 4.046]) bar(x, y - 0.06, x, y, 1.154, 0.033, 0.524);
  }
  for (let j = -12; j <= 12; j++) {
    const x = j * 0.103;
    bar(x, 4.35, x, 4.44 + 0.07 * rand(), 0.5, 0.045);
    if (j % 4 === 0) lamps.push(x, 4.43, 0.56, 3);
  }
  yield;

  // Fingers are bent independently in depth. A relaxed open hand, a
  // first finger, a fist and a pair of parted fingers have different arcs.
  function hand(x: number, y: number, z: number, dir: number, style: number) {
    const s = dir * (0.84 + rand() * 0.2);
    const lean = 0.482 * (rand() - 0.5) - 0.133 * dir;
    const point = (u: number, v: number, w: number, r: number, dz?: number): Station =>
      [x + s * u + lean * v, y + v - lean * u * s, z + w, r, dz];
    sweep([point(0, -0.005, 0, 0.026, 0.022), point(0, 0.012, 0, 0.034, 0.025),
      point(0.001, 0.027, 0, 0.038, 0.024),
      point(0.004, 0.046, 0, 0.046, 0.021), point(0.006, 0.083, 0, 0.044, 0.016),
      point(0.006, 0.104, -0.002, 0.036, 0.013)], 0.77, 10);
    const thumb = style === 0 ? -0.084 : -0.03;
    // Rounded pads on the near silhouette. Separate sections across the
    // bend keep the projected knuckle round when a finger turns away.
    const pad = (p: Station, w: number, h: number, d: number) => {
      const ring: Station[] = [];
      for (let i = 0; i <= 8; i++) {
        const arc = (i - 4) * 0.385, r = Math.cos(arc);
        ring.push([p[0], p[1] + h * Math.sin(arc), p[2], w * r, d * r]);
      }
      sweep(ring, 0.73, 10);
    };
    const near = z > 16.96;
    if (near) {
      pad(point(-0.018, 0.044, 0, 0), 0.029, 0.041, 0.024);
      pad(point(0.016, 0.062, 0, 0), 0.035, 0.049, 0.021);
      if (style === 0) {
        pad(point(-0.044, 0.055, 0, 0), 0.016, 0.02, 0.017);
        pad(point(-0.082, 0.089, -0.025, 0), 0.011, 0.012, 0.01);
      } else {
        pad(point(-0.041, 0.065, -0.009, 0), 0.016, 0.025, 0.012);
      }
    }
    sweep([point(-0.016, 0.014, 0, 0.018), point(-0.035, 0.039, -0.006, 0.017),
      point(style === 0 ? -0.061 : -0.042, 0.061, -0.015, 0.013), point(thumb, 0.089, -0.026, 0.009),
      point(thumb - 0.002, 0.095, -0.029, 0.003)], 0.75);
    for (let k = 0; k < 4; k++) {
      const u = -0.027 + k * 0.022;
      const rise = [0.069, 0.086, 0.077, 0.054][k];
      const base = [0.098, 0.101, 0.096, 0.086][k];
      const open = style === 0 || (style === 1 && k === 0) || (style === 3 && k < 2);
      const tilt = (open ? [-(style === 3 ? 0.031 : 0.018), 0.002, 0.018, 0.029][k] : 0) + rand() * 0.007;
      const size = (k === 3 ? 0.009 : 0.0103) * (open ? 1 : 1.106);
      const finger = (v: number, lift: number, depth: number, r: number) =>
        point(u + tilt * v - (open ? 0 : 0.011 * k * v * v), base + lift * rise, -depth * rise, r * size);
      if (near) {
        const joint = finger(0.17, open ? 0.003 : 0.152, 0.036, 1);
        pad(joint, size * 1.131, size * 1.405, size * 1.21);
        if (!open) {
          // The folded tips sit on the far side of the palm.
          const end = finger(0.83, -0.116, 0.49, 1);
          pad(finger(0.42, 0.145, 0.265, 1), size * 1.12, size * 1.24, size * 1.58);
          sweep([end, finger(0.6, 0.008, 0.456, 1.043), finger(0.4, 0.108, 0.254, 1.06),
            joint], 0.742, 9);
          continue;
        }
        pad(finger(0.946, 0.934, 0.325, 0.75), size * 0.82, size * 0.984, size * 0.794);
      }
      sweep([finger(0, -0.18, 0, 1.14), finger(0.22, 0.153, 0.027, 1),
        finger(0.38, open ? 0.386 : 0.189, open ? 0.073 : 0.162, open ? 1 : 1.08),
        finger(0.5, open ? 0.52 : 0.211, open ? 0.082 : 0.277, open ? 0.98 : 1.045),
        finger(0.76, open ? 0.81 : 0.14, open ? 0.153 : 0.57, 0.825),
        finger(0.965, open ? 0.976 : -0.13, open ? 0.32 : 0.64, 0.75),
        finger(1, open ? 1.01 : -0.178, open ? 0.35 : 0.62, 0.54),
        finger(1, open ? 1.039 : -0.228, open ? 0.39 : 0.58, 0.18)], 0.79, 7);
    }
  }

  function person(x: number, h: number, z: number, arm: number, style: number, close: boolean) {
    const dj = z < 1, side = Math.sign(arm), n = close ? 17 : 8;
    phase = rand() * TAU;
    moving = dj ? 2 : 1;
    const r = (0.086 + 0.02 * rand()) * (dj ? 1.18 : 1), tilt = (rand() - 0.5) * 0.066;
    const a = x + tilt, cut = rand(), puff = close && cut < 0.38 ? 1.154 : 1.022;
    const rag = close ? 0.071 : 0.066;
    sweep([[x, h - 1, z, 0.186, 0.144], [x, h - 0.478, z, 0.244, 0.136],
      [x, h - 0.38, z, 0.237, 0.11], [x, h - 0.342, z, 0.203, 0.116],
      [x, h - 0.307, z, 0.101, 0.1], [x, h - 0.279, z - 0.012, 0.083, 0.081],
      [a, h - 0.168, z, 0.061]], 0.25, n, 0.08);
    sweep([[a, h - 0.249, z - 0.034, 0.056, 0.078], [a, h - 0.205, z, 0.819 * r, 0.089],
      [a, h - 0.126, z, r, 0.107], [a, h - 0.082, z, r * puff, 0.118],
      [a + tilt * 0.168, h - 0.051, z, r * 0.884 * puff, 0.1],
      [a + tilt * 0.256, h - 0.027, z, r * 0.677 * puff, 0.079],
      [a + tilt * 0.29, h - 0.006, z, r * 0.291, 0.052]], 0.58, n, rag);
    if (close) {
      // A continuous crown, then individual locks in the near rows.
      const crown: Station[] = [];
      for (let i = 0; i <= 9; i++) {
        const angle = i * Math.PI / 18.3, v = Math.sin(angle);
        crown.push([a + tilt * v * 0.27, h - 0.102 + 0.104 * v,
          z, r * puff * Math.cos(angle), 0.118 * Math.cos(angle)]);
      }
      sweep(crown, 0.48, n);
      if (z > 16 && (cut < 0.28 || (x > 0 && z > 18.9))) {
        const pull = Math.sin(phase) * 0.069;
        for (let k = -8; k <= 8; k++) {
          const u = k / 8;
          const lock: Station[] = [];
          for (let i = 0; i <= 9; i++) {
            const v = i / 9, wave = Math.sin(phase + u * 1.86 + 7.9 * v);
            lock.push([a + r * u * (0.743 + 0.62 * v) + v * pull + 0.013 * wave,
              h - 0.041 - v * (0.504 + 0.063 * wave), z + 0.136 * v + 0.05 * (1 - u * u),
              0.026 * (1.02 - v ** 3)]);
          }
          sweep(lock, 0.523, 6);
        }
      }
      if (z > 15 && cut > 0.507 && cut < 0.73) {
        const u = a + 0.041 * Math.cos(phase);
        sweep([[u, h - 0.092, z + 0.084, 0.046], [u, h - 0.032, z + 0.115, 0.065],
          [u + 0.005, h, z + 0.117, 0.061], [u + 0.012, h + 0.021, z + 0.11, 0.046],
          [u + 0.013, h + 0.04, z + 0.103, 0.012]], 0.61, 13);
      }
      for (const s of [-1, 1]) {
        const e = a + s * r;
        sweep([[e * 0.999, h - 0.183, z - 0.009, 0.009], [e, h - 0.159, z, 0.015, 0.021],
          [e, h - 0.126, z, 0.016, 0.024], [e, h - 0.112, z, 0.008, 0.014]], 0.77);
        if (dj) sweep([[e, h - 0.187, z, 0.02], [e, h - 0.14, z, 0.033, 0.059],
          [e, h - 0.111, z, 0.031, 0.049], [e - 0.023 * s, h - 0.016, z, 0.012],
          [a, h + 0.009, z, 0.011]], 1);
      }
      if (cut > 0.78 && !dj) {
        sweep([[a + tilt * 4, h - 0.53, z + 0.178, 0.043], [a, h - 0.28, z + 0.1, 0.111],
          [a, h - 0.11, z + 0.048, 0.121], [a, h - 0.063, z, 0.097]], 0.46, n, 0.21);
      }
      if (z > 15 || dj) {
        const bend = Math.sin(phase * 6.35) * 0.019;
        const style = dj ? 0.44 : 0.32 + 0.68 * Math.abs(Math.cos(phase * 1.73));
        for (let j = 0; j < 73; j++) {
          const t = rand() * Math.PI, v = Math.sin(t), u = Math.cos(t);
          const wisps = style * (rand() * 0.014 + 0.004);
          const tufts = (Math.sin(19 * t + phase) + Math.cos(9 * t) + 2.6) * 0.0023;
          const hair = (d: number, f: number, rad: number): Station => [
            a + u * r * (1 + (puff - 1) * 0.66) * d + tilt * v * 0.37 + f * bend,
            h - 0.099 + v * 0.103 * d + f * (tufts + wisps), z + 0.017 * f, rad];
          sweep([hair(0.59, -0.2, 0.007), hair(0.86, 0.4, 0.008), hair(0.97, 0.78, 0.003),
            hair(0.984, 1, 0.00035)], 0.51, 4);
        }
      }
    }
    if (dj) {
      sweep([[x - 0.171, h - 0.36, z, 0.078], [x - 0.326, h - 0.539, z + 0.123, 0.054],
        [x - 0.243, 4.39, 0.43, 0.041]], 0.55, n);
    }
    if (!side) return;
    const elbow = x + side * (0.259 + rand() * 0.085);
    const ex = x + arm, ey = h + 0.229 + rand() * 0.078, ez = z - 0.125;
    const ex0 = elbow * 0.9 + ex * 0.1;
    wrist = 0.24;
    sweep([[x + side * 0.155, h - 0.42, z, 0.082], [x + side * 0.2, h - 0.319, z, 0.091],
      [elbow * 0.84 + x * 0.16, h - 0.175, z, 0.062], [elbow, h - 0.121, z - 0.032, 0.059],
      [elbow, h - 0.094, z - 0.049, 0.056], [elbow, h - 0.077, z - 0.053, 0.051],
      [ex0, h - 0.054, z - 0.06, 0.033]], 0.43, 10);
    if (close && !dj) {
      const bend: Station[] = [];
      for (let i = -5; i <= 5; i++) {
        const a = i * 0.3;
        bend.push([elbow, h - 0.102 + 0.082 * Math.sin(a), z - 0.038, 0.06 * Math.cos(a)]);
      }
      sweep(bend, 0.482, 12);
    }
    wrist = 1;
    sweep([[elbow, h - 0.137, z - 0.042, 0.032], [elbow, h - 0.114, z - 0.047, 0.053],
      [elbow, h - 0.073, z - 0.056, 0.056], [ex0, h - 0.043, z - 0.062, 0.054],
      [elbow * 0.75 + ex * 0.25, h + 0.037, z - 0.073, 0.052],
      [elbow * 0.49 + ex * 0.51, h + 0.115, z - 0.091, 0.044],
      [elbow * 0.17 + ex * 0.83, ey - 0.048, ez + 0.009, 0.036],
      [ex, ey - 0.006, ez, 0.032, 0.024], [ex, ey + 0.016, ez, 0.029, 0.022]], 0.63, 12);
    if (rand() > 0.46 && z !== 17.97 && z !== 18.6) {
      const band = (u: number, r: number): Station =>
        [ex + (elbow - ex) * u, ey + (h - ey - 0.054) * u, ez + 0.062 * u, r];
      sweep([band(0.206, 0.043), band(0.199, 0.044), band(0.165, 0.044),
        band(0.156, 0.041), band(0.142, 0.043), band(0.124, 0.039)], 1.28, 12);
    }
    hand(ex, ey, ez, side, style);
    wrist = 0;
  }
  person(0, 5.211, 0, 0.443, 0, true);
  yield;
  // Leave staggered sight lines. Author the front ranks at shoulder
  // distance, then let the scale of the people fall away to the barricade.
  for (const [x, height, z, arm, style] of [
    [-0.65, 1.695, 18.82, 0.325, 0], [0.29, 1.671, 18.96, 0, 0], [0.773, 1.703, 18.6, -0.224, 2],
    [-0.177, 1.739, 18.12, 0, 0], [1.45, 1.695, 17.97, -0.288, 1], [-1.155, 1.91, 18.14, 0, 0],
    [-1.29, 1.768, 17.41, 0.127, 3], [-0.681, 1.74, 17.36, 0, 0], [0.654, 1.741, 17.47, 0, 0],
    [0.045, 1.828, 17.33, 0, 2], [-1.64, 1.768, 17.02, 0, 0], [1.67, 1.81, 17.03, 0, 0],
  ]) {
    person(x, height, z, arm, style, true);
    yield;
  }
  for (let row = 0; row < 11; row++) {
    const z = 16.63 - row * 1.08;
    let next = vertices + 3072;
    for (let x = -0.74 * (20.8 - z); x < 0.74 * (20.8 - z); x += 0.39 + 0.17 * rand()) {
      const arm = rand() > 0.69 ? (rand() < 0.5 ? 1 : -1) * (0.15 + 0.38 * rand()) : 0;
      person(x, 1.58 + rand() * 0.333, z + rand() * 0.31, Math.abs(x + arm) < 0.34 ? 0 : arm,
        Math.floor(rand() * 4), row < 3);
      if (vertices >= next) {
        yield;
        next = vertices + 3072;
      }
    }
    yield;
  }
  const structure = new THREE.BufferGeometry();
  structure.setAttribute('position', new THREE.BufferAttribute(xyz.subarray(0, vertices * 3), 3));
  yield;
  structure.setAttribute('normal', new THREE.BufferAttribute(normal.subarray(0, vertices * 3), 3));
  structure.setAttribute('gait', new THREE.BufferAttribute(gait.subarray(0, vertices * 4), 4));
  yield;
  structure.setIndex(new THREE.BufferAttribute(faces.subarray(0, indices), 1));
  // Fixed bounds in model space, before the vertex shader scales to world units.
  // Avoid scanning the entire crowd synchronously on the first depth sort.
  structure.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 6, 10), 26);
  yield;

  function quads(name: string, data: number[]) {
    const g = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1);
    g.setIndex(plane.index);
    g.setAttribute('position', plane.getAttribute('position'));
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(data), 4));
    g.instanceCount = data.length / 4;
    return g;
  }
  const bits = Array.from({ length: 338 * 4 }, rand);
  return { structure, smoke, lamps: quads('lamp', lamps), foil: quads('scrap', bits),
    jets: quads('valve', [-6.89, 2.73, 2.74, -0.371, -2.485, 2.69, 2.6, -0.036,
      3.654, 2.69, 2.6, 0.074, 6.93, 2.73, 2.74, 0.375]) };
}

const hall = sceneModel(venue);

/** A sight line through the front rows into a bank of broad stage lights. */
export class MainstageScene implements VizScene {
  static readonly prepare = hall.prepare;
  readonly name = 'MAINSTAGE';
  readonly fogNear = 11;
  readonly fogFar = 155;
  readonly rgbShiftFactor = 0.054;
  readonly group = new THREE.Group();
  private readonly model = hall.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly time = uniform(new THREE.Vector4());
  private readonly light = uniform(new THREE.Vector4());
  private readonly vapour = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly paint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly solids: THREE.Material[];
  private triggers = 0;
  private kicks = 0;
  private last = -Infinity;
  private kicked = -Infinity;
  private released = -Infinity;

  constructor() {
    const haze = screenPlate('MAINSTAGE open shutters behind the booth', () => this.air(), 10);
    haze.geometry.setAttribute('color', this.paint.setUsage(THREE.DynamicDrawUsage));
    const bodies = this.people();
    this.solids = [haze.material as THREE.Material, bodies.material];
    for (const material of this.solids) material.blending = THREE.NoBlending;
    this.group.add(haze, bodies, this.lenses(), this.plumes(), this.confetti());
  }

  private piece(name: string, shape: THREE.BufferGeometry, order: number, solid = false) {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true, side: THREE.DoubleSide, forceSinglePass: true, fog: false, depthWrite: solid,
    });
    mat.name = 'MAINSTAGE ' + name;
    const mesh = new THREE.Mesh(shape, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private air() {
    const ray = screenRay(), eye = cameraPosition.div(SCALE);
    const q = eye.xy.sub(ray.xy.mul(eye.z.add(3.6).div(ray.z))).toVar();
    const off = q.mul(vec2(0.053, 0.079)).add(vec2(this.time.x.mul(-0.013), this.time.x.mul(-0.018)));
    const a = texture(this.model.smoke, off).toVar();
    const b = texture(this.model.smoke, q.mul(0.163).add(a.gb.mul(0.077))
      .sub(vec2(this.time.x.mul(0.028), this.time.x.mul(0.042)))).toVar();
    const f = texture(this.model.smoke, off.mul(6.57).add(b.rg.mul(0.163))).r;
    const fog = a.r.mul(0.87).add(b.r.mul(0.63)).add(f.mul(0.27)).sub(0.47).max(0.09).toVar();
    const v = q.y.sub(5.165).toVar();
    const h = q.x.sub(v.mul(0.233)).add(0.174).toVar();
    // Shadows widen with distance from the orifices. The outer bays
    // have a soft response to light bouncing off the wings.
    const wing = abs(q.x).sub(v.mul(0.62)).toVar();
    const arch = q.y.add(q.x.mul(q.x).mul(0.0185));
    const top = oneMinus(smoothstep(11.75, 13.95, arch)).toVar();
    const wash = bell(v.sub(0.46), 0.016).mul(fog.add(0.62)).mul(this.light.x).toVar();
    const rise = v.add(1.19).max(0).toVar();
    const tilt = sin(this.time.x.mul(0.322)).mul(0.159).add(0.67);
    const beam = abs(q.x.sub(0.21).sub(rise.mul(0.182))).sub(rise.mul(tilt)).sub(1.237);
    const envelope = rise.mul(0.178).add(0.442);
    const shaft = bell(beam.div(envelope), 1.58);
    const split = abs(q.x).sub(rise.mul(1.327)).sub(2.97).div(envelope);
    const flanks = bell(split, 0.852);
    const occlude = bell(beam.sub(0.826).div(envelope), 11.31).mul(0.4);
    const lightwell = shaft.mul(0.61).add(flanks.mul(0.45)).mul(oneMinus(occlude));
    const stripe = abs(h.add(v.mul(0.754)).sub(1.25));
    const fabric = bell(stripe, 0.86).add(bell(stripe.sub(1.219), 11).mul(0.51));
    const curtain = fabric.mul(bell(q.x, 0.023)).mul(smoothstep(-1.69, 2.85, v)).mul(0.37);
    const honey = bell(wing.sub(8.13), 0.19).mul(0.339).add(bell(wing.sub(2.93), 0.531).mul(0.112))
      .add(bell(abs(q.x).sub(13), 0.112).mul(0.23));
    const empty = bell(q.x, 0.0134);
    const surface = bell(h, 0.155).mul(bell(v.sub(0.784), 0.295));
    const aperture = bell(beam, 19.69).mul(bell(v.add(0.86), 5.16));
    const power = lightwell.add(curtain).mul(fog.add(0.5)).mul(smoothstep(-2.2, -0.52, v));
    const up = this.main.mul(power.add(empty.mul(0.167)).add(bell(wing.sub(6.4), 0.35).mul(0.146)));
    const mid = this.side.mul(honey.mul(1.17)).add(this.hot.mul(power.mul(0.108)));
    const middle = this.main.mul(surface.mul(0.432)).add(this.hot.mul(surface.mul(0.168)));
    const broad = ceiling(up.add(mid).add(middle).mul(wash), 1.143).toVar();
    const luma = dot(broad, vec3(0.2126, 0.7152, 0.0722)).toVar();
    const excess = max(luma.sub(0.158), 0);
    const body = broad.mul(excess.mul(0.129).div(excess.add(0.129)).add(0.158).div(max(luma, 0.158)));
    // Only the floor openings and dense billows crossing a shaft pass bloom.
    const core = this.hot.mul(bell(h.add(0.787), 7.43).mul(bell(v.sub(0.518), 4.82)).mul(0.427)
      .add(aperture.mul(1.9)).add(bell(beam, 6.1).mul(bell(v, 0.626)).mul(0.168))).mul(this.light.x);
    const archLight = bell(beam.div(envelope), 5.72).mul(0.073)
      .add(bell(split, 2.44).mul(0.074)).add(curtain.mul(0.091));
    const broken = fog.mul(fog).add(b.r.mul(0.31)).mul(archLight).mul(wash)
      .mul(smoothstep(-2.14, 0.433, v)).mul(oneMinus(smoothstep(2.0, 6.51, v)));
    const low = bell(q.y.sub(3.32), 1.05).mul(bell(abs(q.x).sub(5.78), 0.195));
    const fill = varying(attribute<'vec3'>('color', 'vec3'));
    const shell = body.add(core).add(this.main.mul(broken)).mul(top).add(this.main.mul(low.mul(wash).mul(0.082)));
    return vec4(shell.add(fill.mul(fog).mul(0.012)), this.fade);
  }

  private people() {
    const mesh = this.piece('performer, rig and audience', this.model.structure, 11, true);
    const world = varyingProperty('vec3', 'festivalWorld');
    const params = attribute<'vec4'>('gait', 'vec4');
    mesh.material.vertexNode = Fn(() => {
      const a = params.x, u = smoothstep(0, 1, params.y), dj = smoothstep(1, 2, params.y);
      const time = this.time.x;
      const swing = sin(time.mul(a.mul(0.093).add(1.02)).add(a));
      const jump = sin(time.mul(4.28).add(a)).mul(0.38).add(0.69);
      const step = this.time.z.mul(0.057).add(this.vapour.w.mul(0.074));
      const dx = swing.mul(0.036).add(params.z.mul(sin(time.mul(2.13).add(a)).mul(0.023)))
        .add(dj.mul(this.vapour.w).mul(0.041));
      const dy = jump.mul(step).add(sin(time.mul(1.23).add(a)).mul(0.012));
      const pose = positionGeometry;
      const pivot = pose.xy.sub(vec2(0.163, 4.856));
      const lift = this.vapour.w.mul(0.67).add(this.time.z.mul(0.193)).add(swing.mul(0.16)).sub(0.79);
      const angle = lift.mul(dj).mul(smoothstep(0, 0.21, params.z));
      const c = cos(angle), s = sin(angle);
      const turn = vec2(pivot.x.mul(c).sub(pivot.y.mul(s)), pivot.y.mul(c).add(pivot.x.mul(s))).sub(pivot);
      const point = pose.add(vec3(turn, 0)).add(vec3(dx, dy, swing.mul(0.023)).mul(u));
      const yaw = oneMinus(u.sub(dj)).mul(YAW);
      const p = vec3(point.x.mul(cos(yaw)).sub(point.z.mul(sin(yaw))), point.y,
        point.z.mul(cos(yaw)).add(point.x.mul(sin(yaw))));
      world.assign(p);
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    mesh.material.fragmentNode = Fn(() => {
      const p = world;
      const n = normalize(varying(attribute<'vec3'>('normal', 'vec3')));
      const finish = varying(params).w;
      const view = normalize(cameraPosition.div(SCALE).sub(p));
      const rim = oneMinus(abs(dot(view, n)).min(1)).toVar();
      const dist = p.z.div(20).clamp(0, 1);
      const key = normalize(vec3(p.x.negate(), p.y.negate().add(5.6), p.z.negate().sub(2.4)));
      const incidence = max(dot(n, key).add(0.29), 0);
      const cloth = texture(this.model.smoke, p.xy.add(p.z.mul(0.4)).mul(0.74)).a;
      const glint = incidence.add(0.16).mul(rim).mul(finish).mul(cloth.mul(0.96).add(0.73));
      const silver = smoothstep(0.573, 0.952, finish);
      const band = smoothstep(1.1, 1.22, finish);
      const hardware = oneMinus(smoothstep(2.35, 2.41, p.z)).mul(oneMinus(smoothstep(1, 2, varying(params).y)));
      const haze = oneMinus(smoothstep(1, 19.1, p.z));
      const east = smoothstep(-0.38, 0.38, n.x);
      const metal = finish.mul(finish).mul(smoothstep(0, 0.28, n.y.add(0.09)));
      const bounce = silver.mul(metal.mul(0.23).add(n.x.mul(0.036)).add(0.091))
        .add(metal.mul(0.125)).mul(hardware);
      const reflection = mix(this.side, this.main, east).mul(glint.mul(0.318).add(bounce.mul(cloth.add(0.46))).add(band.mul(east.mul(0.093).add(0.025))))
        .add(this.hot.mul(glint.mul(glint).mul(0.061))).mul(this.light.x);
      const light = bell(p.x, 0.073).mul(0.146).add(0.041).mul(this.light.x);
      const front = smoothstep(2.2, 5, p.z).add(0.097);
      const cloud = this.main.mul(haze.mul(light)).mul(bell(p.y.sub(2.5), 0.55)).mul(front);
      const coat = this.side.mul(0.017).mul(oneMinus(dist)).add(this.main.mul(hardware).mul(0.022));
      return vec4(reflection.add(cloud).add(coat), this.fade);
    })();
    return mesh;
  }

  private lenses() {
    const mesh = this.piece('lamp banks', this.model.lamps, 12);
    const mat = mesh.material;
    mat.blending = THREE.AdditiveBlending;
    const bulb = varyingProperty('vec4', 'lensAxis');
    mat.vertexNode = Fn(() => {
      const lamp = attribute<'vec4'>('lamp', 'vec4');
      const led = bell(lamp.w.sub(3), 28);
      const v = positionGeometry.xy.mul(mix(2.9, 0.23, led));
      const base = vec3(lamp.x.mul(Math.cos(YAW)).sub(lamp.z.mul(Math.sin(YAW))), lamp.y,
        lamp.z.mul(Math.cos(YAW)).add(lamp.x.mul(Math.sin(YAW))));
      const p = vec3(base.xy.add(v), base.z);
      const hits = bell(lamp.w.sub(1), 26);
      const chase = cos(lamp.x.mul(1.478).sub(this.time.x.mul(1.9))).mul(0.31).add(0.67);
      const gain = mix(chase.mul(this.light.x).mul(0.93), this.light.y.mul(3.7).add(0.046), hits)
        .mul(mix(1, 0.218, smoothstep(3, 4, lamp.w)));
      bulb.assign(vec4(v.mul(led.mul(11).add(1)), gain, lamp.w));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    mat.fragmentNode = Fn(() => {
      const r = dot(bulb.xy, bulb.xy);
      const wash = exp(r.mul(-4.49)).mul(0.105).add(exp(r.mul(-34.7)).mul(0.39));
      const lens = oneMinus(smoothstep(0.005, 0.014, r));
      const spill = bell(bulb.y, 1145).mul(bell(bulb.x, 2.96)).mul(0.067);
      const l = mix(this.main, this.side, smoothstep(0, 1.95, bulb.w));
      const color = l.mul(wash.add(spill)).add(this.hot.mul(lens.mul(1.45)));
      return vec4(color.mul(bulb.z), this.fade);
    })();
    return mesh;
  }

  private plumes() {
    const mesh = this.piece('four cold smoke jets', this.model.jets, 13);
    const mat = mesh.material;
    const loc = varyingProperty('vec3', 'festivalJets');
    mat.vertexNode = Fn(() => {
      const valve = attribute<'vec4'>('valve', 'vec4');
      const v = positionGeometry;
      const y = v.y.add(0.5).mul(9.3).mul(smoothstep(0, 0.001, this.vapour.w));
      const x = v.x.mul(4.54);
      loc.assign(vec3(x, y, valve.x));
      const base = vec3(valve.x.mul(Math.cos(YAW)).sub(valve.z.mul(Math.sin(YAW))), valve.y,
        valve.z.mul(Math.cos(YAW)).add(valve.x.mul(Math.sin(YAW))));
      const p = base.add(vec3(x.add(y.mul(valve.w)), y, 0));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    mat.fragmentNode = Fn(() => {
      const y = loc.y, x = loc.x, id = loc.z;
      const t = this.time.y, progress = this.vapour.x;
      const uv = vec2(x.add(id.mul(0.385)), y.sub(progress.mul(0.73)).sub(t.mul(2.07))).mul(vec2(0.278, 0.169));
      const eddy = texture(this.model.smoke, uv.mul(0.492)).toVar();
      const scroll = uv.add(eddy.rg.sub(0.5).mul(0.28));
      const a = texture(this.model.smoke, scroll).toVar();
      const b = texture(this.model.smoke, scroll.mul(2.49).add(a.gb.mul(0.121))).r;
      const f = a.r.mul(0.89).add(b.mul(0.67)).add(eddy.r.mul(0.53)).sub(1.02).toVar();
      const curl = a.g.sub(0.5).mul(1.641).add(b.sub(0.5).mul(0.71));
      const height = progress.mul(id.mul(0.018).add(0.94)).add(f.mul(1.42)).add(curl)
        .sub(x.mul(x).mul(0.313));
      const w = y.mul(0.088).add(this.vapour.z.mul(0.55)).add(0.092);
      const r = x.add(eddy.g.sub(0.5).mul(w).mul(1.11)).add(f.mul(0.51)).div(w);
      const profile = bell(r, 1.54).mul(f.mul(1.37).add(0.82));
      const head = bell(y.sub(height).add(0.62), 1.064).mul(bell(r, 0.45)).mul(0.68);
      const fog = oneMinus(smoothstep(height.sub(0.33), height.add(0.4), y)).mul(smoothstep(this.vapour.y.sub(0.56), this.vapour.y.add(0.47), y));
      const opacity = fog.mul(this.vapour.w).mul(smoothstep(0.036, 0.88, profile.add(head)))
        .mul(oneMinus(smoothstep(1.74, 2.27, abs(x))));
      const detail = f.add(0.31).max(0).mul(0.736).add(bell(y, 0.234).mul(0.53));
      const fill = mix(this.side, this.main, smoothstep(-1.6, 1.6, id)).mul(detail.add(0.23));
      const mist = this.hot.mul(detail.mul(detail).mul(0.4).add(0.06).add(head.mul(0.148)));
      const lit = fill.mul(0.42).add(mist).mul(bell(y, 0.096).mul(0.59).add(0.998));
      return vec4(lit, opacity.mul(this.fade));
    })();
    return mesh;
  }

  private confetti() {
    const mesh = this.piece('tumbling foil', this.model.foil, 14);
    const shine = varyingProperty('float', 'festivalGlint');
    mesh.material.vertexNode = Fn(() => {
      const seed = attribute<'vec4'>('scrap', 'vec4');
      const h = fract(seed.y.sub(this.time.x.mul(seed.z.mul(0.037).add(0.033))));
      const t = this.time.x.mul(seed.w.mul(4).add(2)).add(seed.y.mul(127)).add(this.time.w.mul(1.21));
      const a = cos(t), b = sin(t);
      const size = positionGeometry.xy.mul(vec2(0.013, a.mul(0.029)));
      const wave = sin(this.time.x.mul(1.07).add(seed.y.mul(31)));
      const p = vec3(seed.x.sub(0.5).mul(25).add(wave.mul(0.43)), h.mul(9.1).add(1.2), seed.z.mul(12).add(1));
      const v = p.add(vec3(size.x.mul(a).sub(size.y.mul(b)), size.x.mul(b).add(size.y.mul(a)), 0));
      shine.assign(a.mul(a).mul(smoothstep(0, 0.22, h)).mul(oneMinus(smoothstep(0.79, 1, h)))
        .mul(this.time.w.add(0.11)).mul(this.light.x));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(v.mul(SCALE), 1)));
    })();
    mesh.material.fragmentNode = vec4(this.hot.mul(shine).add(this.side.mul(0.043)), this.fade);
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.hit.update(frame, time);
    const gap = time - this.last;
    if (gap < 0 || gap > 0.105 || gap > frame.dt * 2 + 0.001) this.kicked = this.released = -Infinity;
    this.last = time;
    if (this.kicks !== this.hit.kickCount) {
      this.kicks = this.hit.kickCount;
      if (time - this.hit.kickAge >= this.kicked + 0.35) this.kicked = time - this.hit.kickAge;
    }
    if (this.triggers !== this.hit.dropCount) {
      this.triggers = this.hit.dropCount;
      if (time - this.hit.dropAge >= this.released + 2) this.released = time - this.hit.dropAge;
    }
    const k = time - this.kicked;
    const age = Math.min(2, time - this.released);
    const kick = (1 - ease(0.023, 0.36, k)) * Math.exp(-3.43 * k);
    const snare = (1 - ease(0.047, 0.224, this.hit.snareAge)) * Math.exp(-4.3 * this.hit.snareAge);
    const plume = ease(0, 0.067, age) * (1 - ease(0.71, 2, age));
    const head = 7.25 * (1 - Math.exp(-3.77 * age));
    const tail = 6.08 * ease(0.61, 2.16, age);
    this.time.value.set(time, age, frame.bass, frame.high);
    this.light.value.set(0.985 + 0.326 * frame.level + 0.694 * kick + 0.114 * plume, snare, kick, frame.level);
    this.vapour.value.set(head, tail, ease(0.26, 1.63, age), plume);
    this.fade.value = fade;
    level(this.main.value.copy(colors.main), 0.5);
    level(companion(this.side.value, colors.main), 0.43);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.925);
    // Tint the haze between the sources with their current backlight level.
    const bounce = this.light.value.x;
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      this.paint.setXYZ(i, c.r * bounce, c.g * bounce, c.b * bounce);
    }
    this.paint.needsUpdate = true;
    for (const m of this.solids) m.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    const lift = this.vapour.value.w;
    pose.position.set(0.046 + 0.034 * Math.sin(time * 0.709), 1.739 + 0.024 * Math.sin(time * 0.91) + lift * 0.044,
      20.2 + 0.06 * Math.cos(time * 0.53)).multiplyScalar(SCALE);
    pose.target.set(0.344 + 0.166 * Math.sin(time * 0.42), 4.61 + 0.073 * Math.sin(time * 0.69)
      + 0.39 * lift, 0).multiplyScalar(SCALE);
    pose.roll = 0.03 + 0.022 * Math.cos(time * 0.49);
    pose.fov = 39;
  }
}
