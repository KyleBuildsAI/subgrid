import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, exp, Fn, max,
  mix, oneMinus, positionGeometry, sin, smoothstep, texture, uniform, varying, varyingProperty,
  vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, exp3, level, screenPlate, screenRay, type Scalar, type Vector } from './screen';

const WHITE = new THREE.Color(1, 1, 1);
const BERTH = -28;
const LOCK = 10;
const QUAY = [-51, -5, 54] as const;
type Point = [x: number, y: number];

function bell(x: Scalar, k: number) {
  return exp(x.mul(x).mul(-k));
}

function fall(v: Vector, k: number) {
  return exp3(v.mul(v).mul(-k));
}

/** Periodic gradient field. Keep both long wind rows and the small billows in the mip chain. */
function* weather() {
  let seed = 7319;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const xGrad = new Float32Array(65536), yGrad = new Float32Array(65536);
  for (let n = 0; n < xGrad.length; n++) {
    if (!(n % 4096)) yield;
    const a = random() * Math.PI * 2;
    xGrad[n] = Math.cos(a);
    yGrad[n] = Math.sin(a);
  }
  function slope(x: number, y: number, dx: number, dy: number, mask: number) {
    const i = (x & mask) + ((y & mask) << 8);
    return xGrad[i] * dx + yGrad[i] * dy;
  }
  function noise(u: number, v: number, n: number) {
    const i = Math.floor(u * n), j = Math.floor(v * n), x = u * n - i, y = v * n - j;
    const a = ease(0, 1, x), b = ease(0, 1, y);
    const near = (1 - a) * slope(i, j, x, y, n - 1) + a * slope(i + 1, j, x - 1, y, n - 1);
    const far = (1 - a) * slope(i, j + 1, x, y - 1, n - 1) + a * slope(i + 1, j + 1, x - 1, y - 1, n - 1);
    return near + (far - near) * b;
  }
  const size = 512, data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    if (!(y % 2)) yield;
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, k = (y * size + x) * 4;
      const q = u + 0.061 * noise(v, u, 4), r = v + 0.063 * noise(u, v, 4);
      const a = noise(q, r, 8), b = noise(q, r, 16), c = noise(q, r, 32);
      const d = noise(q, r, 64), e = noise(q, r, 128), f = noise(u, v, 256);
      data[k] = 128 + 123 * a + 81 * b + 51 * c + 32 * d + 19 * e + 12 * f;
      data[k + 1] = 190 - 149 * Math.abs(a) - 89 * Math.abs(b) - 58 * Math.abs(c) - 32 * Math.abs(d) - 21 * Math.abs(e);
      data[k + 2] = 128 + 143 * noise(v, u, 8) + 72 * noise(u, v, 16) + 51 * noise(v, u, 32);
      data[k + 3] = 128 + 81 * c + 102 * d + 87 * e + 76 * f;
    }
  }
  const map = new THREE.DataTexture(new Uint8Array(data.buffer), size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.generateMipmaps = map.needsUpdate = true;
  return map;
}

/** Port elevation in metres. Each strip has its own depth, finish and falloff in the sea mist. */
function* basin() {
  const air = yield* weather();
  let seed = 0x2e6078;
  const rand = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const points = new Float32Array(65536 * 3), surface = new Float32Array(65536 * 2);
  const index = new Uint16Array(131072);
  let count = 0, cells = 0;
  const lights: number[] = [];
  const lamp = (x: number, y: number, z: number, intensity = 1) => lights.push(x, y, z + 0.19, intensity);
  // Convex steel plates and tapered struts. Negative finish denotes lit glazing.
  function plate(z: number, finish: number, ...corners: Point[]) {
    const start = count;
    for (const [x, y] of corners) {
      if (count - start > 1) {
        index[cells++] = start;
        index[cells++] = count - 1;
        index[cells++] = count;
      }
      points[3 * count] = x;
      points[3 * count + 1] = y;
      points[3 * count + 2] = z;
      surface[2 * count] = finish;
      surface[2 * count + 1] = rand();
      count++;
    }
  }
  function line(z: number, a: Point, b: Point, size: number, finish = 0.08, taper = 1) {
    const width = size * 0.5 / Math.max(0.0001, Math.hypot(a[0] - b[0], a[1] - b[1]));
    const x = width * (b[1] - a[1]), y = width * (a[0] - b[0]);
    plate(z, finish, [a[0] - x, a[1] - y], [a[0] + x, a[1] + y],
      [b[0] + x * taper, b[1] + y * taper], [b[0] - x * taper, b[1] - y * taper]);
  }
  function rail(x: number, y: number, z: number, w: number, h: number) {
    const n = Math.ceil(Math.abs(w) / 1.3);
    for (let i = 0; i <= n; i++) {
      const p = x + i * w / n;
      line(z, [p, y], [p, y + h], 0.069, 0.22);
    }
    line(z, [x, y + h], [x + w, y + h], 0.064, 0.53);
    line(z, [x, y + h * 0.48], [x + w, y + h * 0.48], 0.042, 0.13);
  }

  function* hoist(cx: number, z: number, scale: number, dir: number, lift: number) {
    const at = (x: number, y: number): Point => [cx + x * scale * dir, y * scale];
    const bar = (x: number, y: number, u: number, v: number, w: number, f = 0.09, t = 1, dz = 0) =>
      line(z + dz * scale, at(x, y), at(u, v), scale * w, f, t);
    const glow = (x: number, y: number, value: number) => lamp(...at(x, y), z + 0.56, value * scale);
    // Twin portal trucks, splayed lower legs and slewing ring.
    for (const sign of [-1, 1]) {
      const a = sign * 4.63;
      bar(a, 1, a, 2.7, 2.13, 0.09, 0.73);
      bar(a, 2, sign * 1.65, 9.84, 1.14, 0.06, 1.51);
      bar(a - 0.49, 2, sign * 1.65 - 0.56, 9.84, 0.09, 0.54, 1, 0.17);
      bar(a * 0.76, 5.18, -a * 0.46, 9.7, 0.29);
      bar(sign * 2.94, 10.17, sign * 4.57, 12.11, 0.52);
      bar(a, 2.54, a + 0.64, 2.54, 0.12, 0.81, 1, 0.14);
    }
    bar(-3.81, 9.62, 3.72, 9.62, 0.92);
    bar(0, 9.7, 0, 12.4, 4.5, 0.11, 0.78);
    bar(-6.62, 12, 3.96, 12, 0.84);
    rail(cx - 6.46 * scale * dir, 12.4 * scale, z + 0.13, 9.91 * scale * dir, 0.82 * scale);
    plate(z, 0.05, at(-6.1, 12), at(-6.35, 15.09), at(-5.79, 15.91), at(0.75, 15.6), at(1.52, 12));
    plate(z + 0.07, 0.24, at(-6.08, 12.66), at(-6.04, 15.29), at(-4.73, 15.59), at(-4.63, 12.66));
    for (let i = 0; i < 9; i++) bar(-4.31 + i * 0.22, 13, -4.31 + i * 0.22, 14.89, 0.08, 0.19, 1, 0.11);
    plate(z + 0.13, 0.15, at(1.16, 11.68), at(1.26, 14.82), at(4.26, 14.79), at(3.89, 11.73));
    for (let i = 0; i < 3; i++) bar(1.72 + i * 0.84, 13.21, 1.75 + i * 0.9, 14.42, 0.74, -0.45 - rand() * 0.26, 1, 0.33);
    bar(0.8, 14.95, 4.63, 14.95, 0.21, 0.13, 0.71, 0.37);
    bar(-4.95, 15.2, -3.65, 24, 0.67, 0.07, 0.55);
    bar(0.69, 15.04, -3.48, 24.3, 0.79, 0.14, 0.74);
    for (let i = 0; i < 6; i++) {
      const y = 15.29 + i * 1.39;
      bar(-4.95 + 0.22 * i, y, 0.42 - i * 0.62, y, 0.19, 0.11);
      bar(-4.95 + 0.22 * i, y, -0.11 - i * 0.62, y + 1.38, 0.17, 0.17);
    }
    rail(cx - 4.64 * scale * dir, 23.7 * scale, z, 2.1 * scale * dir, 0.92 * scale);
    bar(-4.68, 23.73, -2.36, 23.73, 0.33);
    glow(-3.58, 24.73, 0.64);
    glow(3.81, 11.96, 0.81);
    yield;
    const end = 23.69, height = 14.2 + lift;
    function boom(u: number, top: boolean): Point {
      const w = 1.137 * (0.76 + 0.39 * Math.sin(Math.PI * u) - 0.41 * u);
      return at(1.42 + u * (end - 1.42), 14.2 + u * lift + w * (top ? 1 : -1));
    }
    for (let i = 0; i < 17; i++) {
      const a = i / 17, b = (i + 1) / 17;
      for (const top of [true, false]) line(z, boom(a, top), boom(b, top), 0.24 * scale, top ? 0.24 : 0.07);
      line(z, boom(a, i % 2 === 0), boom(b, i % 2 !== 0), 0.141 * scale, 0.1);
      line(z, boom(a, true), boom(a, false), scale * 0.079, 0.21);
    }
    line(z, at(-3.67, 24), boom(0.43, true), 0.111 * scale);
    bar(-3.73, 24, end, height + 0.31, 0.117);
    bar(-3.93, 24.44, end, height + 0.69, 0.061);
    bar(-3.86, 24.34, end - 5.62, height + 0.83, 0.066);
    bar(end - 5.62, height + 0.83, end - 5.62, height - lift * 0.25, 0.21);
    bar(end - 0.17, height - 0.66, end, height + 0.76, 0.86);
    glow(end, height + 0.66, 0.68);
    const low = 13.71 + rand() * 6.03;
    for (const i of [-1, 1]) bar(end + i * 0.33, height, end + i * 0.192, low, 0.072);
    bar(end, low, end, low - 0.95, 0.66, 0.19, 0.56);
    bar(end, low - 0.84, end - 0.14, low - 1.51, 0.177);
    bar(end - 0.14, low - 1.51, end + 0.29, low - 1.51, 0.134);
    bar(end + 0.29, low - 1.51, end + 0.39, low - 1.18, 0.122);
  }

  // Three shores. Leave open space behind the bows for the lamps on the far bank.
  for (let bank = 0; bank < 3; bank++) {
    const z = [-65, -39, -8][bank];
    line(z, [-126, 0.19], [126, 0.19], 1.83, 0.04);
    let x = -122;
    while (x < 118) {
      const w = 7 + 19 * rand(), roof = 0.9 + rand() * 1.83;
      const y = 2.2 + (2.93 - bank * 0.43) * rand() + (bank === 0 ? 6 * rand() : 0);
      const depth = z + rand() * 5.11;
      plate(depth, 0.093, [x, 0], [x + w, 0], [x + w, y], [x + w * 0.5, y + roof], [x, y]);
      plate(depth + 0.11, 0.26, [x + w * 0.5, y + roof], [x + w * 0.5 + 2.18, y + roof + 0.04],
        [x + w + 1.98, y], [x + w, y]);
      line(depth + 0.17, [x, y], [x + w * 0.5, y + roof], 0.17, 0.47);
      line(depth + 0.16, [x, y - 0.8], [x + w, y - 0.8], 0.09, 0.31);
      for (let j = 0.38; j < w - 0.91; j += 0.94) {
        if (rand() < 0.56) line(depth + 0.18, [x + j, y - 0.52], [x + j + 0.73, y - 0.52], 0.34, -rand() * 0.44);
        if (bank === 2) line(depth + 0.13, [x + j, 1], [x + j, y - 0.91], 0.056, 0.22);
      }
      for (let j = 0; j < 5; j++) lamp(x + w * rand(), 1.37 + rand() * 0.87, depth + 0.3, 0.1 + 0.42 * rand());
      if (rand() < 0.37) {
        const h = y + 5 + 10 * rand(), u = x + w * rand();
        line(depth - 1, [u, y - 0.1], [u, h], 0.91, 0.08, 0.62);
        line(depth - 1, [u - 0.71, h - 1.2], [u + 0.71, h - 1.2], 0.14);
        line(depth - 1, [u - 0.39, h], [u + 0.39, h], 0.17);
        lamp(u, h, depth - 1, 0.54);
      }
      x += w + 0.34 + 3 * rand();
    }
    yield;
  }
  yield* hoist(-28, -33, 0.67, -1, 8.4);
  yield* hoist(19.84, -11, 0.69, -1, 17.54);
  yield* hoist(-37, 35, 1.04, 1, 19.53);
  line(36, [-69, 0.38], [-27, 0.38], 2.25);
  rail(-51, 1.49, 36.09, 23.95, 0.84);
  for (let i = -50; i <= -27; i += 3.23) line(36.21, [i, -1], [i, 1.82], 0.35, 0.14);

  // Return faces and the inner lattice of the nearest crane. A diagonal brace
  // steps between the two planes at every station along the boom.
  function join(a: Point, b: Point, z1: number, z2: number, width: number, finish: number) {
    const i = count;
    line(z1, a, b, width, finish);
    points[3 * (i + 2) + 2] = z2;
    points[3 * (i + 3) + 2] = z2;
  }
  function side(a: Point, b: Point, za: number, zb: number, finish: number) {
    const i = count;
    plate(za, finish, a, b, b, a);
    points[3 * (i + 2) + 2] = zb;
    points[3 * (i + 3) + 2] = zb;
  }
  function wheel(x: number, y: number, z: number, radius: number) {
    for (let j = 0; j < 12; j++) {
      const pt = (q: number): Point => [x + radius * Math.cos(q * Math.PI / 6), y + radius * Math.sin(q * Math.PI / 6)];
      line(z, pt(j), pt(j + 1), radius * 0.29, 0.37);
      if (j % 2 === 0) line(z, [x, y], pt(j), radius * 0.21, 0.26);
    }
  }
  const near = (x: number, y: number): Point => [-37 + x * 1.04, y * 1.04];
  for (const sign of [-1, 1]) {
    const a = near(sign * 4.63, 1.34), b = near(sign * 1.61, 9.7);
    line(30.12, a, b, 1.27, 0.13, 1.21);
    line(30.17, a, near(-sign * 1.6, 9.41), 0.23, 0.19);
    side([a[0] + 0.53, a[1]], [b[0] + 0.62, b[1]], 35, 30.12, 0.31);
    side(near(sign * 4.51, 2.23), near(sign * 3.86, 2.26), 35, 30.15, 0.37);
    join(near(sign * 3.16, 5.41), near(sign * 1.61, 9.4), 30, 35, 0.36, 0.23);
  }
  side(near(-6.62, 11.62), near(3.68, 11.62), 35, 30.1, 0.145);
  line(30.1, near(-6.62, 12), near(3.72, 12), 0.86, 0.17);
  side(near(3.7, 11.62), near(3.7, 12.44), 35, 30.1, 0.38);
  line(30.12, near(-3.83, 9.67), near(3.9, 9.67), 0.87, 0.29);
  line(30.11, near(3.36, 9.71), near(3.61, 12.34), 0.81, 0.16);
  line(35.67, near(-6.48, 13.16), near(3.86, 13.16), 0.077, 0.64);
  line(35.65, near(-6.43, 12.43), near(3.86, 12.43), 0.119, 0.49);
  side(near(3.86, 11.72), near(4.26, 14.8), 35.16, 32.55, 0.74);
  side(near(4.01, 13.62), near(4.18, 14.49), 34.92, 32.98, -0.371);
  line(35.18, near(-4.82, 15.41), near(-3.52, 24), 0.127, 0.59);
  line(35.18, near(-3.97, 23.98), near(-3.81, 24.45), 0.29, 0.53);
  line(35.21, near(-5.89, 15.33), near(0.37, 15.32), 0.091, 0.6);
  side(near(1.56, 15.02), near(4.64, 15.03), 35.21, 32.31, 0.44);
  side(near(-6.41, 12.4), near(-6.28, 15.24), 35.08, 30.12, 0.28);
  for (let i = 0; i < 5; i++) {
    const h = 10.02 + 0.33 * i;
    line(35.21, near(-2.19 + 0.064 * i, h), near(2.22 - 0.063 * i, h), 0.114, 0.24 + 0.04 * i);
  }
  const strut = (u: number, s: number): Point => near(1.42 + u * 22.27, 14.2 + 19.53 * u +
    s * 1.137 * (0.76 + 0.39 * Math.sin(Math.PI * u) - 0.41 * u));
  for (let i = 0; i < 17; i++) {
    const a = i / 17, b = (i + 1) / 17;
    const za = 32.7 + a * 1.21, zb = 32.7 + b * 1.21;
    const sign = i % 2 ? 1 : -1;
    join(strut(a, -1), strut(b, -1), za, zb, 0.163, 0.071);
    join(strut(a, 1), strut(b, 1), za, zb, 0.149, 0.21);
    join(strut(a, sign), strut(b, -sign), za, zb, 0.134, 0.196);
    join(strut(a, -1), strut(b, -1), za, 35, 0.119, 0.36);
    side(strut(a, 1), strut(b, 1), za, 35, 0.11);
  }
  wheel(...near(23.61, 33.82), 35.52, 0.73);
  wheel(...near(-3.69, 24), 35.19, 0.44);
  wheel(...near(1.39, 14.53), 35.31, 0.93);
  yield;

  // Crane access stair and railings. Keep posts thicker than their handrails.
  for (let i = 0; i < 21; i++) {
    const x = -4.19 + i * 0.307, y = 2.63 + i * 0.334;
    line(35.62, near(x - 0.096, y), near(x + 0.32, y), 0.096, 0.42);
    if (i % 3 === 0) line(35.61, near(x, y), near(x, y + 0.86), 0.078, 0.39);
  }
  line(35.63, near(-4.22, 2.62), near(2.28, 9.69), 0.18, 0.17);
  line(35.65, near(-4.22, 3.49), near(2.19, 10.46), 0.093, 0.48);
  line(35.21, near(-4.11, 15.32), near(-2.61, 24.13), 0.072, 0.57);
  lamp(...near(-2.66, 9.52), 35.6, 0.42);
  lamp(...near(-5.72, 15.37), 35.67, 0.52);
  lamp(-28.63, 2.36, 36.51, 0.42);

  // A moored coaster. Flared bow, forecastle break, hawse pipe and stepped wheelhouse.
  const ship = 17;
  plate(ship, 0.06, [20, 5.63], [37, 5.29], [35, -0.79], [25.66, -0.47], [22.84, 1.35]);
  plate(ship, 0.091, [28, 4.18], [86, 4.99], [81, -1], [28, -1]);
  line(ship + 0.08, [19.86, 5.62], [37.07, 5.36], 0.13, 0.64);
  line(ship + 0.12, [27.14, 0.57], [79, 0.37], 0.081, 0.19);
  line(ship + 0.12, [23.8, 4.58], [24.75, 4.55], 0.57, 0.02);
  line(ship + 0.12, [24.3, 4.44], [26.39, 0], 0.074, 0.43);
  rail(20.6, 5.59, ship, 14.9, 0.78);
  rail(36.7, 4.41, ship, 18.44, 0.72);
  for (let n = 0; n < 3; n++) {
    const x = 43.1 + n * 0.59, y = 4.05 + n * 2.02;
    plate(ship, 0.23, [x, y], [x + 12, y], [x + 11.4, y + 2.19], [x + 0.08, y + 2.19]);
    line(ship + 0.16, [x - 0.6, y + 2.1], [x + 11.5, y + 2.1], 0.21, 0.42);
    rail(x - 0.46, y + 2.19, ship + 0.31, 11.84, 0.64);
    for (let j = 0; j < 8; j++) {
      const u = x + 0.32 + j * 1.4;
      line(ship + 0.09, [u, y + 1.39], [u + 0.56, y + 1.39], 0.51, rand() > 0.61 ? -0.7 : 0.02);
    }
  }
  plate(ship + 0.01, 0.14, [43.42, 10.1], [52.57, 10.1], [52.83, 12.37], [42.84, 12.5]);
  line(ship + 0.26, [42.63, 12.52], [53.49, 12.48], 0.26, 0.52);
  for (let i = 0; i < 9; i++) {
    const x = 43.33 + i;
    line(ship + 0.19, [x, 11.75], [x + 0.85, 11.75], 0.93, -0.43 - rand() * 0.79);
  }
  for (const [x, y, h] of [[27, 5.47, 7.17], [48.78, 12.54, 6.83], [55.74, 7.5, 8.87]]) {
    line(ship, [x, y], [x, y + h], 0.31, 0.16, 0.43);
    line(ship, [x - 1.74, y + h * 0.59], [x + 1.44, y + h * 0.59], 0.22);
    line(ship, [x - 0.98, y + h * 0.81], [x + 1.22, y + h * 0.81], 0.13, 0.42);
    line(ship, [x - 3.6, y], [x, y + h - 0.4], 0.047, 0.39);
    lamp(x, y + h, ship, 0.76);
    lamp(x - 1.47, y + h * 0.6, ship, 0.58);
  }
  line(ship + 0.31, [55.74, 4.36], [55.74, 7.73], 0.47, 0.203, 0.72);
  line(ship + 0.32, [57.29, 4.41], [55.74, 8.19], 0.17, 0.19);
  line(ship + 0.27, [54.48, 6.19], [55.84, 6.2], 0.22, 0.37);
  lamp(22.19, 6.41, ship, 1.17);
  lamp(43.1, 10.11, ship + 0.72, 1.49);
  // Hatch covers, wash strakes, a pair of mooring bitts and a radar platform.
  side([20, 5.63], [24.95, 0.03], ship, ship - 3.2, 0.057);
  side([20, 5.63], [35.91, 5.29], ship, ship - 3.12, 0.46);
  side([42.96, 12.49], [43.47, 10.01], ship, ship - 3.78, 0.32);
  for (let i = 0; i < 3; i++) {
    const y = 4.13 + 2.02 * i, x = 43.15 + i * 0.61;
    side([x - 0.21, y], [x - 0.08, y + 2.04], ship, ship - 3.67, 0.12);
    side([x - 0.61, y + 1.96], [x + 11.57, y + 1.96], ship + 0.27, ship - 3.91, 0.092);
    for (let j = 0; j < 8; j++) {
      const u = x + 0.72 + j * 1.4;
      line(ship + 0.49, [u, y + 0.12], [u, y + 1.95], 0.082, 0.12);
    }
  }
  for (let i = 0; i < 6; i++) {
    const x = 29.7 + 2.07 * i;
    line(ship + 0.2, [x, 4.53], [x + 1.95, 4.53], 0.37, 0.12);
    line(ship - 0.42, [x, 5.74], [x + 0.19, 6.16], 0.165, 0.24);
  }
  line(ship + 0.18, [20.22, 5.61], [23.23, 1.57], 0.125, 0.63);
  line(ship + 0.19, [28.87, 2.47], [56, 2.42], 0.22, 0.128);
  for (const x of [25.5, 26.09, 33.17, 33.8]) {
    line(ship + 0.19, [x, 5.32], [x, 5.92], 0.34, 0.27);
    line(ship + 0.22, [x - 0.22, 5.96], [x + 0.22, 5.96], 0.09, 0.58);
  }
  line(ship, [46.01, 12.4], [46.82, 15.26], 0.32, 0.14);
  line(ship, [47.57, 12.4], [46.82, 15.26], 0.31, 0.14);
  line(ship, [45.71, 15.29], [47.79, 15.29], 0.18, 0.22);
  line(ship, [45.26, 15.77], [48.12, 15.92], 0.37, 0.29);
  line(ship, [46.85, 15.21], [46.84, 16.03], 0.38, 0.16);
  for (const x of [43.49, 51.8, 52.24]) line(ship, [x, 12.53], [x - 0.05, 14 + rand() * 1.27], 0.083, 0.36);
  lamp(37.94, 5.19, ship + 0.51, 0.56);
  lamp(28.47, 6.29, ship + 0.19, 0.46);
  lamp(52.85, 8.41, ship + 0.53, 0.54);
  yield;
  // Keep the aft rail posts and gooseneck vents connected to the lower hatch.
  for (let j = 0; j < 6; j++) {
    const x = 29.7 + 2.07 * j;
    line(ship - 0.42, [x, 4.21], [x, 5.83], 0.17, 0.21);
  }
  for (const [x, y] of [[24.18, 4.61], [30.93, 4.46], [39.13, 3.29]]) {
    wheel(x, y, ship + 0.31, 0.28);
    line(ship + 0.33, [x - 0.22, y + 0.17], [x + 0.24, y + 0.17], 0.094, 0.61);
  }
  for (let j = 0; j < 18; j++) {
    const x = 30.21 + j * 1.57;
    line(ship + 0.023, [x, 0.62], [x - 0.096, 2.32], 0.077, 0.19);
    if (j % 5 === 2) line(ship + 0.027, [x, 0.62], [x - 0.22, 3.91], 0.127, 0.29);
  }
  line(ship + 0.59, [22.1, 5.59], [22.1, 6.48], 0.13, 0.21);
  line(ship + 0.58, [28.47, 5.46], [28.47, 6.29], 0.12, 0.15);
  line(ship + 0.58, [37.94, 4.22], [37.94, 5.19], 0.136, 0.13);
  for (let i = 0; i < 7; i++) {
    const x = 43.71 + 1.46 * i;
    line(ship + 0.43, [x, 11.19], [x + 0.31, 11.9], 0.074, 0.062);
  }
  line(ship + 0.67, [42.87, 11.03], [52.66, 10.97], 0.136, 0.28);
  for (let j = 0; j < 54; j++) {
    const x = rand() * 121 - 62, y = 2.87 + 1.96 * rand();
    const z = -2.73 + 2.1 * rand();
    line(z, [x, 0.77], [x + 0.12, y], 0.16, 0.127);
    line(z, [x - 0.27, y], [x + 0.35, y], 0.19, 0.17);
    if (rand() > 0.38) lamp(x + 0.16, y, z, 0.22 + 0.48 * rand());
    if (rand() > 0.776) {
      line(z, [x, y * 0.49], [x, y * 1.9], 0.68, 0.14, 0.59);
      const width = 1.61 + 1.03 * Math.abs(Math.sin(x));
      line(z + 0.02, [x, 1.16], [x, y * 1.38], width, 0.108, 0.91);
      line(z + 0.07, [x - 0.51 * width, y * 1.38], [x + 0.51 * width, y * 1.38], 0.19, 0.32);
      line(z, [x + 0.62, 1.19], [x + 0.64, y * 1.68], 0.32, 0.183);
      line(z, [x - 0.27, y * 1.87], [x + 0.29, y * 1.87], 0.14, 0.48);
      line(z, [x - 0.24, y * 1.83], [x - 0.46, y * 2.12], 0.092, 0.29);
    }
  }
  for (const x of QUAY) {
    const z = -3.2;
    line(z, [x, 1.11], [x, 5.87], 0.176, 0.11);
    line(z, [x - 0.7, 5.87], [x + 0.71, 5.87], 0.14, 0.36);
    lamp(x - 0.53, 5.86, z, 1.09);
    lamp(x + 0.53, 5.86, z, 1.04);
  }
  for (const [x, y] of [[-12.8, 4.03], [-9.34, 3.29], [3.41, 3.86]]) {
    line(0.14, [x, 1.14], [x - 0.23, y], 0.66, 0.17);
    line(0.15, [x - 0.24, y - 0.1], [x - 0.87, y + 0.6], 0.61, 0.23);
    line(0.14, [x - 0.79, y + 0.58], [x - 1.84, y + 0.58], 0.56, 0.14);
    lamp(x - 0.41, y, 0.57, 0.39);
  }
  if (count > 65535 || cells > index.length) throw Error('Harbour exceeds its index capacity');
  const dock = new THREE.BufferGeometry();
  dock.setIndex(new THREE.BufferAttribute(index.slice(0, cells), 1));
  dock.setAttribute('position', new THREE.BufferAttribute(points.slice(0, 3 * count), 3));
  dock.setAttribute('finish', new THREE.BufferAttribute(surface.slice(0, 2 * count), 2));
  dock.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 14, -15), 180);
  const lamps = new THREE.InstancedBufferGeometry(), frame = new THREE.PlaneGeometry(1, 1);
  lamps.setIndex(frame.index);
  lamps.setAttribute('position', frame.getAttribute('position'));
  lamps.setAttribute('bulb', new THREE.InstancedBufferAttribute(new Float32Array(lights), 4));
  lamps.instanceCount = lights.length / 4;
  const water = new THREE.PlaneGeometry(2, 108, 132, 124).rotateX(-Math.PI / 2).translate(0, 0, 49);
  return { air, dock, lamps, water };
}

const port = sceneModel(basin);

/** Three shafts seen from a boat in the outer basin. */
export class SearchlightScene implements VizScene {
  static readonly prepare = port.prepare;
  readonly name = 'SEARCHLIGHT';
  readonly fogNear = 26;
  readonly fogFar = 185;
  readonly rgbShiftFactor = 0.048;
  readonly group = new THREE.Group();
  private readonly model = port.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly time = uniform(new THREE.Vector4());
  private readonly aim = uniform(new THREE.Vector4());
  private readonly front = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly paint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly solids: THREE.Material[];
  private last = -Infinity;
  private bearing = 0;
  private previous = 0;
  private changed = -Infinity;
  private released = -Infinity;
  private triggered = -Infinity;

  constructor() {
    const ceiling = screenPlate('SEARCHLIGHT wind over the basin', () => this.storm(), 10);
    ceiling.geometry.setAttribute('color', this.paint.setUsage(THREE.DynamicDrawUsage));
    const pier = this.structure(), water = this.surface();
    this.solids = [ceiling.material as THREE.Material, pier.material, water.material];
    for (const material of this.solids) material.blending = THREE.NoBlending;
    this.group.add(ceiling, pier, water, this.beacons());
  }

  private layer(name: string, geometry: THREE.BufferGeometry, order: number, opaque = true) {
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, side: THREE.DoubleSide, forceSinglePass: true, fog: false, depthWrite: opaque,
    });
    material.name = 'SEARCHLIGHT ' + name;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private storm() {
    const ray = screenRay();
    const q = cameraPosition.xy.sub(ray.xy.mul(cameraPosition.z.sub(BERTH).div(ray.z))).toVar();
    const t = this.time.x;
    const rise = q.y.sub(4.7).max(0).toVar();
    const curl = this.front.z;
    // The bottom layer shears in opposite directions while the higher cloud continues to travel.
    const drift = vec2(q.x.sub(t.mul(1.61)), q.y.add(t.mul(0.45))).mul(vec2(0.0083, 0.0134));
    const high = texture(this.model.air, drift.mul(0.64)).toVar();
    const h = q.y.sub(59.5).toVar();
    const rift = q.x.sub(LOCK).sub(h.mul(1.07)).add(high.r.sub(0.49).mul(23)).toVar();
    const split = rift.div(abs(rift).add(3.1)).mul(curl);
    const uv = drift.sub(vec2(split.mul(0.113), split.mul(0.068)))
      .add(high.rb.sub(0.5).mul(0.125)).toVar();
    const a = texture(this.model.air, uv).toVar();
    const uv2 = uv.mul(2.72).add(a.rb.sub(0.5).mul(0.115)).sub(vec2(t.mul(0.01), 0));
    const b = texture(this.model.air, uv2).toVar();
    const c = texture(this.model.air, uv2.mul(3.13).add(b.rg.mul(0.108))).toVar();
    const depth = a.g.mul(0.99).add(a.r.mul(1.12)).add(b.r.mul(0.82)).add(b.g.mul(0.6))
      .add(c.r.mul(0.47)).add(high.r.mul(1.03)).sub(2.46).toVar();
    const ripple = depth.mul(9.3).add(high.b.sub(0.5).mul(13.5)).toVar();
    const edge = h.add(ripple).toVar();
    const irregular = abs(rift).add(abs(h.add(1.53)).mul(0.84)).add(depth.mul(7.1))
      .add(c.g.sub(0.5).mul(9)).sub(curl.mul(1.47));
    const opening = smoothstep(0, 0.18, curl).mul(oneMinus(smoothstep(
      curl.mul(15.2).sub(3.2), curl.mul(15.2).add(3.4), irregular))).toVar();
    const mass = smoothstep(-27, 9, edge).mul(oneMinus(opening)).toVar();
    const source = vec3(...QUAY);
    const slope = this.aim.xyz.sub(source).div(54.8);
    const dx = vec3(q.x).sub(source).sub(slope.mul(rise)).toVar();
    const width = rise.mul(this.time.y.mul(0.035).add(0.106)).add(0.75);
    const stripe = dx.div(width).toVar();
    // Penumbra, wind-blown haze and a pulse travelling upwards from the lamps.
    const shaft = fall(stripe, 1.216).add(fall(stripe, 0.164).mul(0.203)).add(fall(stripe, 8.46).mul(0.29));
    const path = rise.div(54.8).toVar();
    const surge = bell(path.sub(this.front.x), 20).mul(this.front.y).toVar();
    const airborne = b.b.mul(0.88).add(a.r.mul(0.71)).add(c.a.mul(0.31)).sub(0.388).max(0.12);
    const scatter = a.b.mul(0.49).add(b.g.mul(0.38)).add(airborne.mul(0.83)).add(0.074);
    const stop = oneMinus(smoothstep(-8, 7.1, edge)).mul(oneMinus(opening.mul(0.82)));
    const glow = stop.mul(scatter).mul(path.mul(-0.234).add(1.152)).mul(smoothstep(2.5, 7.7, q.y));
    const rays = shaft.mul(glow).mul(surge.mul(0.692).add(0.524).add(this.time.w.mul(0.114))).toVar();
    const spotX = vec3(q.x).sub(this.aim.xyz).sub(slope.mul(h.add(ripple.mul(0.52))));
    const splash = fall(spotX, 0.0071).mul(bell(edge, 0.0167))
      .add(fall(spotX, 0.00241).mul(bell(h, 0.0048)).mul(0.305)).toVar();
    const slopeLight = texture(this.model.air, uv.sub(vec2(0.0071, 0.027))).toVar();
    const shade = a.r.sub(slopeLight.r).add(a.g.sub(slopeLight.g).mul(0.58))
      .add(b.g.mul(0.68)).add(depth.mul(0.37)).add(c.r.mul(0.51)).toVar();
    const silver = smoothstep(0.07, 1.17, shade).mul(0.86).add(0.146).mul(mass);
    const ceilingLight = splash.mul(silver).mul(this.aim.w.mul(0.74).add(1.06)).toVar();
    const halo = fall(vec3(q.x).sub(source), 0.0016).mul(bell(rise, 0.004)).mul(0.487);
    const light = rays.add(ceilingLight).add(halo).toVar();
    const main = light.x.add(light.z).add(light.y.mul(0.117));
    const color = this.main.mul(main).add(this.side.mul(light.y));
    const cloud = mass.mul(shade.max(0.18)).mul(high.g.mul(0.311).add(0.133));
    const air = bell(rise.sub(13), 0.00063).mul(high.r.mul(0.127).add(0.136)).mul(b.r.mul(0.53).add(0.741));
    const fill = varying(attribute<'vec3'>('color', 'vec3'));
    const body = color.add(fill.mul(cloud.add(air))).add(this.main.mul(air.mul(0.326)));
    const energy = dot(body, vec3(0.2126, 0.7152, 0.0722)).toVar();
    const excess = energy.sub(0.138).max(0);
    const scatterLight = body.mul(excess.mul(0.124).div(excess.add(0.124)).add(0.138).div(energy.max(0.138)));
    const scratch = dot(ceilingLight, vec3(1)).mul(0.102).add(dot(rays, vec3(1)).mul(0.091));
    // Forward scatter is brightest toward the axis. It stays continuous between
    // passing dense wisps. Extinction in the higher deck cuts it off at the split.
    const veil = texture(this.model.air, q.mul(vec2(0.0061, 0.0247))
      .sub(vec2(t.mul(0.025), t.mul(0.004)))).toVar();
    const streak = veil.r.mul(0.85).add(veil.g.mul(0.59)).add(veil.b.mul(0.67)).sub(0.62);
    const medium = scatter.mul(0.162).add(streak.mul(0.314)).add(0.639).max(0.756)
      .mul(stop).mul(smoothstep(3.1, 7.1, q.y));
    const core = fall(stripe, 5.81).mul(medium).mul(path.mul(-0.23).add(1.04));
    const head = dot(core, vec3(1)).mul(surge.mul(surge).mul(0.129).add(0.068));
    const heart = core.mul(surge.mul(0.075).add(0.196));
    const patch = fall(spotX, 0.0117).mul(bell(edge.sub(curl.mul(1.81)).add(0.84), 0.023))
      .mul(silver).mul(this.aim.w.mul(0.106).add(0.39))
      .mul(smoothstep(0.159, 0.689, veil.b.add(depth.mul(0.454))).mul(0.926).add(0.126));
    const bright = heart.add(patch);
    const direct = this.main.mul(bright.x.add(bright.z)).add(this.side.mul(bright.y));
    const peak = dot(patch, vec3(1)).mul(b.g.mul(0.27).add(0.06));
    const white = head.add(peak).mul(oneMinus(opening.mul(0.82)));
    const sourceLight = dot(fall(vec3(q.x).sub(source), 0.082), vec3(1)).mul(bell(rise, 0.095));
    const upper = texture(this.model.air, drift.mul(1.43).add(vec2(t.mul(0.032), -0.28))).toVar();
    const back = upper.r.mul(0.86).add(high.r.mul(0.62)).add(upper.g.mul(0.51)).sub(0.63).max(0.053);
    const fissure = bell(irregular.sub(curl.mul(15.8)), 0.04).mul(curl).mul(silver);
    const edgeLight = fissure.mul(upper.r.mul(0.78).add(c.g.mul(0.59))).mul(smoothstep(-19, 9, h.add(ripple)));
    const backlight = this.side.mul(back.mul(back).mul(0.66)).add(this.main.mul(back.mul(0.308))).mul(opening);
    const lightThrough = edgeLight.mul(0.72).add(back.mul(back).mul(opening).mul(0.22));
    return vec4(ceiling(scatterLight, 0.543).add(backlight).add(direct).add(this.hot.mul(scratch.mul(scratch).add(white)
      .add(sourceLight.mul(1.41)).add(lightThrough))), this.fade);
  }

  private structure() {
    const mesh = this.layer('breakwater, cranes and ship', this.model.dock, 11);
    mesh.material.fragmentNode = Fn(() => {
      const p = varying(positionGeometry);
      const surface = varying(attribute<'vec2'>('finish', 'vec2'));
      const metal = max(surface.x, 0).mul(surface.y.mul(1.13).add(0.29));
      const glass = max(surface.x.negate(), 0);
      const mist = oneMinus(smoothstep(-68, 26, p.z)).toVar();
      const foot = fall(vec3(p.x).sub(vec3(...QUAY)), 0.018);
      const sheen = dot(foot, vec3(1)).mul(bell(p.y.sub(5.8), 0.013)).add(0.34);
      const weathering = texture(this.model.air, p.xy.mul(vec2(0.271, 0.054)).add(p.z.mul(0.089))).toVar();
      const steel = weathering.b.mul(0.69).add(weathering.a.mul(0.78)).add(0.224);
      const shine = metal.mul(metal).mul(steel).mul(0.726);
      const blisters = smoothstep(0.36, 0.67, weathering.a).mul(weathering.g);
      const coat = this.main.mul(metal.mul(sheen).mul(steel).mul(0.753)).add(this.hot.mul(shine.mul(blisters)));
      const haze = this.side.mul(mist.mul(mist).mul(0.271).add(mist.mul(sheen).mul(0.081)));
      const light = this.side.mul(glass.mul(0.84).mul(weathering.b.mul(0.93).add(0.51))).add(this.hot.mul(glass.mul(glass).mul(0.28)));
      return vec4(coat.add(haze).add(light), this.fade);
    })();
    return mesh;
  }

  private surface() {
    const mesh = this.layer('chop in the basin', this.model.water, 12);
    const water = varyingProperty('vec3', 'portWave');
    mesh.material.vertexNode = Fn(() => {
      const t = this.time.x, v = positionGeometry;
      const x = v.x.mul(v.z.negate().add(116).mul(0.91));
      const wind = sin(x.mul(0.781).add(v.z.mul(1.49)).sub(t.mul(2.13)));
      const swell = sin(x.mul(-0.491).add(v.z.mul(0.84)).sub(t.mul(1.18)).add(wind.mul(0.42)));
      const height = swell.mul(0.047).add(wind.mul(0.027)).mul(this.time.y.mul(0.47).add(0.91));
      water.assign(vec3(x, height, v.z));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(water, 1)));
    })();
    mesh.material.fragmentNode = Fn(() => {
      const p = water;
      const t = this.time.x;
      const z = cameraPosition.z.sub(p.z).max(1);
      const u = p.x.sub(t.mul(0.17)).mul(0.069), v = p.z.sub(t.mul(0.54)).mul(0.081);
      const swell = texture(this.model.air, vec2(u.mul(0.49), v.mul(0.32))).toVar();
      const chop = texture(this.model.air, vec2(u.add(t.mul(0.022)), v.mul(1.04))
        .add(swell.rb.mul(0.053))).toVar();
      const wind = texture(this.model.air, vec2(u.mul(2.32), v.mul(1.79)).add(chop.bg.mul(0.048))).toVar();
      const normal = swell.r.mul(0.79).add(chop.b).add(wind.r.mul(0.59)).sub(1.19).toVar();
      const x = p.x.sub(cameraPosition.x).mul(115).div(z).add(cameraPosition.x)
        .add(chop.r.sub(0.5).mul(this.time.y.mul(14).add(16))).toVar();
      const line = vec3(x).sub(vec3(-49.37, -5, 52.1));
      const y = cameraPosition.y.div(z).mul(91).sub(3.1).max(0);
      const reflected = fall(line, 0.036).add(fall(line, 0.0039).mul(0.19));
      const band = reflected.x.add(reflected.y).add(reflected.z).add(bell(x.sub(27), 0.071));
      const faceted = bell(normal.sub(y.sub(7.1).mul(0.019)).add(p.y.mul(0.49)), 146);
      const shore = fall(vec3(x).sub(vec3(-36.1, -21.4, 16.74)), 0.074);
      const distant = dot(shore, vec3(0.29, 0.21, 0.49)).mul(bell(y, 0.017))
        .mul(smoothstep(0.378, 0.877, chop.g)).mul(faceted);
      const spark = smoothstep(0.51, 0.83, wind.r).mul(this.time.z.mul(1.47).add(0.26));
      const ray = band.mul(faceted).mul(spark.add(0.42)).mul(bell(y.sub(7), 0.0041));
      const low = smoothstep(-0.23, 0.34, normal).mul(chop.r.mul(0.49).add(0.24));
      const sheen = mix(this.side, this.main, smoothstep(8, 38, abs(x)));
      const ripples = low.mul(low).mul(0.426).mul(swell.g.mul(0.81).add(0.49));
      const tint = this.main.mul(ripples.add(low.mul(0.061))).add(sheen.mul(band.mul(faceted).mul(0.29).add(ray.mul(0.719))));
      return vec4(tint.add(this.hot.mul(ray.mul(ray).mul(0.736).add(distant))), this.fade);
    })();
    return mesh;
  }

  private beacons() {
    const mesh = this.layer('port lights', this.model.lamps, 13, false);
    const mat = mesh.material;
    mat.blending = THREE.AdditiveBlending;
    const lamp = varyingProperty('vec3', 'portLight');
    mat.vertexNode = Fn(() => {
      const source = attribute<'vec4'>('bulb', 'vec4');
      const xy = positionGeometry.xy.mul(9);
      lamp.assign(vec3(xy, source.w));
      const p = source.xyz.add(vec3(xy.mul(source.w), 0));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p, 1)));
    })();
    mat.fragmentNode = Fn(() => {
      const d = dot(lamp.xy, lamp.xy);
      const glare = exp(d.mul(-0.42)).mul(0.124).add(exp(d.mul(-3.8)).mul(0.427));
      const star = bell(lamp.y, 66).mul(bell(lamp.x, 0.33)).mul(0.216);
      const lit = this.side.mul(glare.add(star)).add(this.hot.mul(exp(d.mul(-21)).mul(4.3)));
      return vec4(lit.mul(lamp.z), this.fade);
    })();
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const gap = time - this.last;
    this.last = time;
    if (gap < 0 || gap > 0.105 || gap > frame.dt * 2 + 0.001) {
      this.released = this.triggered = this.changed = -Infinity;
      this.bearing = this.previous = 0;
    }
    const { kickCount, snareCount, dropCount } = this.hit;
    this.hit.update(frame, time);
    const at = time - this.hit.snareAge;
    if (snareCount !== this.hit.snareCount && at - this.changed >= 0.14) {
      this.previous = this.bearing;
      this.bearing = this.bearing > 0 ? -1 : 1;
      this.changed = at;
    }
    const drop = time - this.hit.dropAge, strike = time - this.hit.kickAge;
    if (dropCount !== this.hit.dropCount && drop - this.released >= 2) this.released = drop;
    if (kickCount !== this.hit.kickCount && strike - this.triggered >= 0.35) this.triggered = strike;
    const age = time - this.released, k = time - this.triggered;
    const lock = ease(0, 0.164, age) * (1 - ease(1.08, 2, age));
    const open = ease(0.147, 0.766, age) * (1 - ease(0.98, 1.82, age));
    const sweep = this.previous + (this.bearing - this.previous) * ease(0, 0.107, time - this.changed);
    const aim = (target: number) => target + (LOCK - target) * lock;
    this.aim.value.set(aim(-38 + 15.9 * Math.sin(time * 0.403)), aim(4.2 + sweep * 13.7 + 6 * Math.sin(time * 0.283)),
      aim(51.3 + 13.1 * Math.cos(time * 0.342)), Math.exp(-Math.pow((k - 0.203) / 0.087, 2)));
    this.time.value.set(time, frame.bass, frame.high, frame.level);
    this.front.value.set(Math.min(2, k * 4.97), 1 - ease(0.208, 0.303, k), open, lock);
    this.fade.value = fade;
    level(this.main.value.copy(colors.main), 0.48);
    level(companion(this.side.value, colors.main), 0.42);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.935);
    const bounce = 0.76 + frame.level * 0.39;
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      this.paint.setXYZ(i, c.r * bounce, c.g * bounce, c.b * bounce);
    }
    this.paint.needsUpdate = true;
    for (const m of this.solids) m.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(0.83 * Math.cos(time * 0.19), 2.23 + Math.sin(time * 0.875) * 0.135, 112 + 0.57 * Math.sin(time * 0.23));
    pose.target.set(1.42 * Math.sin(time * 0.214), 23.36 + Math.sin(time * 0.381) * 0.46 + 0.96 * this.front.value.w, 0);
    pose.roll = -0.012 + 0.011 * Math.cos(time * 0.79);
    pose.fov = 40;
  }
}
