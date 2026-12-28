import { TAU, half, sin, cos, abs, sqrt, floor, pow, max, min, exp, wrap, hash, bell, ease, type Paint, type StudioScene } from './studio';
import { stars } from './scenery';

/** Rotate a tesseract in three independent planes before perspective projection.
 * Vertices differing by exactly one bit are neighbours on the 4D cube. */
const cubes = new WeakMap<StudioScene, Float32Array>();
export const hypercube: Paint = (s, f, t) => {
  s.grade(119, -67, 23, 77);
  s.view(6.26 * sin(t * 0.93), 3.53 * cos(t * 0.74), 17.2, 0, 0, 0, 52 + 5 * s.hit, 0.26 * sin(0.53 * t));
  let vertices = cubes.get(s);
  if (!vertices) cubes.set(s, vertices = new Float32Array(16 * 3));
  const p = 1.27 * t, q = t * 0.62, a = 0.31 * sin(1.18 * t) + 0.94 * t;
  for (let i = 0; i < 16; i++) {
    const u = (i & 1) ? 1 : -1, v = (i & 2) ? 1 : -1;
    const z = (i & 4) ? 1 : -1, w = (i & 8) ? 1 : -1;
    const x = u * cos(p) - w * sin(p), d = w * cos(p) + u * sin(p);
    const scale = (11.67 + 1.64 * s.hit) / (3.62 - d);
    const xx = (x * cos(a) + z * sin(a)) * scale;
    const zz = (z * cos(a) - x * sin(a)) * scale;
    vertices[3 * i] = xx;
    vertices[3 * i + 1] = scale * v * cos(q) - zz * sin(q);
    vertices[3 * i + 2] = zz * cos(q) + scale * v * sin(q);
  }
  for (let i = 0; i < 16; i++) {
    const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
    s.sphere(x, y, z, 0.31, s.white, 1.54);
    s.halo(x, y, z, 4.31, i % 2 ? s.side : s.main, 1.7, 4.31, true);
    for (let k = 0; k < 4; k++) {
      const j = i ^ (1 << k);
      if (j < i) continue;
      const dx = vertices[j * 3] - x, dy = vertices[j * 3 + 1] - y, dz = vertices[j * 3 + 2] - z;
      const c = k === 3 ? s.fill : i >= 8 ? s.side : s.main;
      const power = 0.69 + 1.26 * f.spectrum[7 * i + k];
      s.beam(x, y, z, x + dx, y + dy, z + dz, 0.073, c, power);
      for (let l = 0; l < 3; l++) {
        const u = wrap(t * 0.96 + l / 3 + k * 0.24), v = min(1, u + 0.066);
        s.beam(x + u * dx, y + u * dy, z + u * dz, x + v * dx, y + v * dy, z + v * dz, 0.14, c, power * 1.73);
        s.halo(x + v * dx, y + v * dy, z + v * dz, 1.46, c, 0.46 * power);
      }
    }
  }
  s.halo(0, 0, 0, 23.1, s.side, 0.36);
};

/** An obsidian geode breaks into individual crystals. Their outer tips continue
 * the orbit of the parent even at full extension. */
export const blackIce: Paint = (s, f, t) => {
  s.grade(94, 152, 22, 75);
  const a = t * 0.96;
  s.view(15.71 * sin(a), 4.52 * cos(t * 0.89), 15.71 * cos(a), 0, 0, 0, 58 + 5 * s.hit, 0.31 * sin(0.56 * t));
  s.sphere(0, 0, 0, 2.49, s.main, 1.06 + 0.78 * f.sub, true);
  const phase = 0.5 - 0.5 * cos(3.66 * t);
  for (let i = 0; i < 138; i++) {
    const angle = i * 2.39996 - t * 0.52;
    const latitude = Math.acos((i + 0.5) / 69 - 1);
    const dx = cos(angle) * sin(latitude), dy = cos(latitude), dz = sin(angle) * sin(latitude);
    const slide = sin(2.04 * t + latitude * 3.26);
    const escape = pow(phase, 2) * hash(i + 39) * 3.8 + 2.42 * s.hit;
    const r = 3.51 + escape + 0.45 * slide;
    const len = 2.14 + 1.83 * hash(i) + 2.47 * f.spectrum[i % 100];
    const width = 1.16 + 0.86 * hash(i + 81);
    const c = i % 3 ? s.side : s.fill;
    s.part('facet', dx * r, dy * r, dz * r, width, len, width,
      i % 5 === 0 ? c : s.steel, i % 5 ? 0.43 : 0.81, Math.asin(dz), 0, Math.atan2(-dx, dy));
    const end = r + len * 0.51;
    s.gem(dx * end, dy * end, dz * end, 0.079, c, 1.82);
    s.halo(dx * end, dy * end, dz * end, 1.73, c, 0.61);
    if (i % 3 === 1) s.beam(dx * 2.52, dy * 2.52, dz * 2.52, dx * r, dy * r, dz * r, 0.034, s.main, 0.86);
  }
  s.halo(0, 0, 0, 39.3, s.fill, 0.29 + 0.13 * f.mid);
};

/** A pressure wave hits a floor of independently suspended tiles. Follow the
 * physical crest with bright edges, then let the suspension ring down. */
export const shockFront: Paint = (s, f, t) => {
  s.grade(-58, 117, 24, 64);
  const a = t * 0.74;
  s.view(13.6 * sin(a), 9.14 + 4.18 * cos(t * 0.86), 13.6 * cos(a), 0, 0.21, 0, 63 + 5.83 * s.hit, 0.13 * sin(t));
  const impact = s.reaction.kickAge * 26.2;
  for (let j = -17; j <= 17; j++) {
    for (let i = -17; i <= 17; i++) {
      const x = i * 1.3, z = j * 1.3, d = sqrt(x * x + z * z);
      const p = d * 1.46 - t * 8.46;
      const crest = bell(0.72 * (d - impact)) * ease((28 - impact) / 8);
      const wave = cos(p) * exp(-d * 0.057);
      const h = -1.73 + 1.38 * wave + crest * 2.97 + 0.57 * f.spectrum[floor(d * 3.4)];
      const c = wave > 0 ? s.main : s.fill;
      const light = 0.21 + 0.54 * wave + 0.47 * crest;
      s.box(x, h - 1.34, z, 1.24, 2.63, 1.24, s.steel, 0.41);
      s.light(x, h, z, 1.24, 0.14, 1.24, crest > 0.36 ? s.side : c, max(0.08, light));
      s.box(x, h + 0.11, z, 1.071, 0.14, 1.071, s.dark, 0.61);
    }
  }
  const y = 1.86 + 1.06 * cos(3.61 * t) + 1.66 * f.kick;
  s.part('facet', 0, y, 0, 4.71, 5.27, 4.71, s.main, 1.14, 0.51, 1.74 * t);
  s.ring(0, y, 0, 2.38, s.side, 2.15, half, 0, 0.33 * cos(2.13 * t));
  s.halo(0, y, 0, 14.38, s.main, 0.78 + f.kick);
};

/** Wireframe glider over a rolling mesh. The contrails are sampled from the
 * same banked wing tips as the live craft. */
export const vector: Paint = (s, f, t) => {
  s.grade(154, -71, 32, 124);
  s.view(2.71 * sin(t * 1.11), 1.82 + 1.19 * sin(t), 8, 0, 0.24, -9, 71 + s.hit * 5, 0.22 * cos(1.62 * t));
  stars(s, 613, t, 1.61, 62);
  s.halo(0, 7, -74, 71, s.side, 0.79);
  for (let j = 0; j < 32; j++) {
    const v = 2 * (j + 0.5) / 32 - 1;
    s.light(0, 7.41 + 14.56 * v, -74, 29.12 * sqrt(1 - v * v), 0.33 + 0.28 * (v + 1), 0.21,
      s.mix(s.side, s.fill, (1 - v) / 2), 0.98);
  }
  const ground = s.surface(0, 35, 37);
  for (let j = 0; j < 37; j++) {
    const z = 12 - 2.63 * j + wrap(t * 39.6, 2.63);
    const travel = z - 39.6 * t;
    let h = 0;
    for (let i = 0; i < 35; i++) {
      const x = (i - 17) * 2.51;
      const envelope = ease((abs(x) - 5.21) / 21);
      const y = -4.31 + 0.51 * sin(0.23 * travel) + envelope * (5.7 + 4.81 * cos(x * 0.23 + travel * 0.19) + 2.94 * sin(x * 0.84 + travel * 0.082));
      ground.point(i, j, x, y, z, s.fill, 0.17);
      if (i > 0) s.beam(x - 2.51, h + 0.061, z, x, y + 0.061, z, 0.052, s.side, 0.96 + f.high);
      h = y;
    }
  }
  const x = 4.3 * sin(t * 1.57), y = 1.34 * cos(t * 1.97);
  for (const wing of [-1, 1]) {
    let xx = 0, yy = 0;
    for (let i = 0; i <= 26; i++) {
      const at = t - 0.023 * i;
      const bank = 0.91 * cos(at * 1.57), z = i * 0.49 - 1.6;
      const u = 4.3 * sin(at * 1.57) + wing * 3.76 * cos(bank), v = 1.34 * cos(at * 1.97) + wing * 3.76 * sin(bank);
      if (i === 0) {
        s.beam(x, y, -9, u, v, z, 0.112, s.white, 1.84);
        s.beam(x, y - 0.21, -3.21, u, v, z, 0.124, s.main, 1.36);
        s.beam(x, y + 1.08, -3.21, u, v, z, 0.052, s.main, 1.39);
        s.halo(u, v, z, 3.76, s.main, 1.41);
      } else {
        s.beam(xx, yy, z - 0.49, u, v, z, 0.051, s.main, (1 - i / 26) * 1.08);
      }
      xx = u; yy = v;
    }
  }
  s.beam(x, y, -9, x, y + 1.08, -3.21, 0.11, s.white, 1.44);
  s.halo(x, y, -3.21, 4.81, s.fill, 1.36 + f.bass);
};

/** Totality in slow motion. A raised disc masks the sun; the individual
 * prominences, beads and coronal streamers are all behind the limb. */
export const eclipse: Paint = (s, f, t) => {
  s.grade(-59, 104, 28, 110);
  s.view(1.12 * sin(t * 0.41), 1.64 * cos(t * 0.34), 16.11, 0, 0, 0, 53 + 1.14 * f.bass, 0.13 * sin(t * 0.29));
  stars(s, 1187, t * 0.41, 1.34, 42);
  const x = 0.85 * sin(t * 0.33), y = 0.18 * cos(t * 0.23);
  s.halo(0, 0, 0, 36.42, s.side, 0.69 + 0.17 * f.mid);
  s.sphere(0, 0, -1.41, 4.98, s.hot, 1.49, true);
  s.sphere(x, y, 0.39, 4.63, s.dark, 0.011, true);
  for (let i = 0; i < 576; i++) {
    const a = i * TAU / 576 + t * 0.046;
    const plume = 1.67 + 0.51 * cos(5 * a - 0.33 * t) + 0.27 * cos(13 * a + 0.44 * t);
    const r = 5.31 + pow(hash(i), 3) * plume * 2.81 + f.spectrum[i % 112];
    const c = i % 7 ? s.side : s.main;
    const u = cos(a) * 4.89, v = sin(a) * 4.89;
    s.shaft(u, v, -1.34, r * cos(a + 0.17), r * sin(a + 0.17), -1.48, 0.69, c, 0.36);
    s.halo(u, v, -1.32, 0.44 + hash(i + 5), c, 0.19 + 0.16 * sin(1.68 * t + i));
  }
  const p = 0.37 * t;
  s.halo(4.81 * cos(p), 4.81 * sin(p), -1.16, 8.21, s.hot, 2.41, 8.21, true);
  s.halo(4.81 * cos(p), 4.81 * sin(p), -1.16, 5.21, s.hot, 0.79);
};

/** Two accelerated bunches race through a magnetic figure eight. At each
 * crossing the detector lights and a spray of tracks leaves the collision. */
export const supercollider: Paint = (s, f, t) => {
  s.grade(137, -72, 22, 79);
  s.view(8.46 * sin(t * 1.34), 10.91 + 5.91 * sin(t * 1.07), 14.87, 0, 0, 0, 61 + s.hit * 5, 0.23 * cos(t * 0.96));
  for (const sign of [-1, 1]) {
    const c = sign === -1 ? s.main : s.side;
    const phase = t * 4.87;
    for (let i = 0; i < 76; i++) {
      const a = i * TAU / 76;
      const x = sign * 7.46 * (1 - cos(a)), z = sign * 7.46 * sin(a);
      const y = 1.64 * sin(2 * a);
      const power = 0.59 + 0.83 * f.spectrum[i];
      const delta = wrap(phase - a, TAU);
      if (i > 3 && i < 73) {
        s.ring(x, y, z, 1.91, s.steel, 0.47, 0, a, 0, true);
        s.ring(x, y, z, 1.69, c, power + 1.87 * exp(-2.47 * delta), 0, a);
      }
      s.halo(x, y, z, 3.61, c, 0.27 * exp(-delta));
    }
    for (let i = 0; i < 98; i++) {
      const a = phase - i * 0.026;
      const x = sign * 7.46 * (1 - cos(a)), z = sign * 7.46 * sin(a), y = 1.64 * sin(2 * a);
      const strength = 1 - i / 98;
      s.gem(x, y, z, 0.08 + 0.33 * strength, c, 2.19 * strength);
      s.halo(x, y, z, 4.42, c, 0.52 * strength);
    }
  }
  const age = wrap(4.87 * t / TAU);
  const force = 0.69 + 0.24 * f.kick + 0.29 * f.snare;
  for (let i = 0; i < 268; i++) {
    const a = TAU * hash(i);
    const r = (8.44 + hash(i + 77) * 14.31) * (1 - exp(-age * 4.61));
    const x = r * cos(a), y = r * sin(a), z = r * (hash(i + 17) - 0.5);
    s.beam(x, y, z, 0.74 * x, 0.74 * y, 0.74 * z, 0.039, i % 3 ? s.fill : s.hot, (1 - age) * force);
  }
  s.halo(0, 0, 0, 16.31, s.fill, 1.58 * exp(-age * 5) + 0.27);
};

/** A slingshot through a star field. Trails use world-space velocity and
 * perspective, so the colour lanes converge even through a banked turn. */
export const lightspeed: Paint = (s, f, t) => {
  s.grade(118, -53, 46, 128);
  const x = 6.81 * sin(t * 0.94), y = 3.19 * cos(t * 1.87);
  const bend = 9.91 * sin(t * 1.16), lift = 5.19 * cos(t * 0.87);
  s.view(x, y, 6.31, x + bend, y + lift, -34, 88 + 9.39 * s.hit, 0.39 * sin(t * 1.29));
  stars(s, 513, t, 1.26, 71);
  const sx = x + bend * 2.41, sy = y + lift * 2.41;
  s.halo(sx, sy, -91, 118, s.side, 1.43, 89);
  s.halo(sx, sy, -91, 43, s.hot, 1.56);
  s.halo(sx, sy, -91, 154, s.white, 1.88, 6.31);
  for (let i = 0; i < 1351; i++) {
    const a = TAU * hash(i + 56);
    const r = 3.84 + 41.31 * pow(hash(i + 15), 1.24);
    const speed = 30.21 + 91 * hash(i + 91);
    const z = 16 - wrap(131 * hash(i) - speed * t, 131);
    const length = (0.051 + 0.18 * hash(i + 37) + 0.071 * s.hit) * speed;
    const xx = x + r * cos(a), yy = y + r * sin(a);
    const ux = (6.31 - z) / 40.31, vx = ux + length / 40.31;
    const k = i % 13;
    const c = k <= 2 ? s.fill : k < 7 ? s.main : k < 11 ? s.side : s.white;
    const width = 0.031 + 0.126 * pow(hash(i + 17), 2.38);
    const gain = 0.64 + 1.21 * f.spectrum[i % 126] + 0.38 * sin(a * 6 - 5.51 * t);
    s.beam(xx + ux * bend, yy + ux * lift, z, xx + vx * bend, yy + vx * lift, z - length, width, c, gain);
    if (i % 6 === 0) s.shaft(xx + ux * bend, yy + ux * lift, z, xx + vx * bend, yy + vx * lift, z - length, width * 17, c, gain * 0.61);
  }
  for (let j = 0; j < 14; j++) {
    const z = 9 - wrap(j * 7.42 - 57.31 * t, 103.88);
    const d = (6.31 - z) / 40.31;
    const radius = 17.2 + 3.14 * cos(j * 1.31 + 2.71 * t);
    s.ring(x + bend * d, y + lift * d, z, radius, j % 2 ? s.main : s.side, 0.48 + f.high * 0.81, 0.12 * sin(2 * t), 0.16 * cos(t));
  }
};
