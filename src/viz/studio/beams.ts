import { TAU, half, sin, cos, abs, sqrt, exp, wrap, hash, bell, type Paint } from './studio';
import { sun, platform } from './scenery';

/** A stage built around a moving, stepped LED wall. Light banks tilt in alternating
 * pairs. Floor reflections use the same colour and rhythm as their parent column. */
export const mainstage: Paint = (s, f, t) => {
  s.grade(118, -58, 22, 78);
  s.view(3.46 * sin(0.64 * t), 0.72 + 1.76 * sin(0.97 * t), 17.3 - 0.61 * s.hit, 0, 0.56, 0, 64 + 5 * s.hit, 0.066 * sin(t));
  s.box(0, -3.31, 2, 52, 0.27, 41, s.dark, 0.87);
  for (let i = 0; i < 29; i++) {
    const x = (i - 14) * 1.07;
    const h = 9.61 - 2.31 * cos(x * 0.48);
    const z = -5.6 + abs(x) * 0.31;
    s.box(x, h / 2 - 3, z, 1.031, h, 0.41, s.dark, 0.61);
    const phase = 0.51 + 0.49 * sin(1.17 * abs(x) - 6.1 * t);
    const lit = 0.19 + 0.73 * f.spectrum[i * 3] + 0.36 * phase;
    const c = i % 4 ? s.side : s.main;
    for (let k = 0; k < 17; k++) {
      const v = k / 17, y = v * h - 2.8;
      s.light(x, y, z + 0.23, 0.91, h / 22, 0.02, k > 12 ? s.fill : c, v > lit ? 0.019 : 0.27 + 0.71 * phase);
    }
    s.light(x, -3.14, z + 2 + lit * 3, 0.46, 0.02, 4 + lit * 6, c, 0.16 * phase);
    if (i % 2 === 0) {
      const a = sin(3.73 * t + abs(x) * 0.24);
      const direction = i < 14 ? 1 : -1;
      const target = x + direction * (8 + 11 * a);
      const h = 4.44 + 6.19 * sin(2.7 * t + i * 0.31);
      s.part('drum', x, -2.4, z + 1, 0.81, 1.34, 0.81, s.steel, 0.76, 0.41);
      s.shaft(x, -1.81, z + 1, target, h, 12, 4.91, i % 4 ? s.main : s.fill, 0.46 + s.hit * 0.17);
      s.halo(x, -1.81, z + 1.17, 3.74, s.hot, 2.2, 3.74, true);
      s.beam(x, -1.81, z + 1, target, h, 12, 0.033, s.main, 1.78 + 0.7 * f.high);
    }
  }
  for (const d of [-1, 1]) {
    s.beam(d * 4.21, 3.74, 0, 0, -0.08, 0, 0.24, s.hot, 2.8);
    s.beam(d * 4.21, 3.74, 0, 0, 6.41, 0, 0.12, s.main, 2.32);
    s.beam(d * 3.94, 3.74, 0.21, 0, 0.03, 0.21, 0.074, s.fill, 1.41);
  }
  s.part('facet', 0, 3.34, 0, 2.91, 3.73, 2.13, s.main, 1.15, 0.31, t * 1.66);
  s.box(0, -2.21, 0, 6.56, 1.88, 2.7, s.steel, 0.38);
  s.light(0, -1.42, 1.41, 6.48, 0.21, 0.29, s.hot, 1.94);
};

/** Down through the haze into a circular arena of moving spotlights. */
export const searchlight: Paint = (s, f, t) => {
  s.grade(-41, 99, 18, 72);
  const a = t * 0.52;
  s.view(13 * sin(a), 5.61 + 5.23 * cos(t * 0.61), 13 * cos(a), 0, -1.32, 0, 78 + 4 * s.hit, 0.19 * sin(t));
  platform(s, -3.92, 9, s.fill, 0.17 * t);
  for (let j = 0; j < 3; j++) s.ring(0, 7.7 + j, 0, 8.6, s.steel, 0.72, half, 0, 0, j === 1);
  for (let i = 0; i < 18; i++) {
    const p = i * TAU / 18;
    const x = 8.6 * cos(p), z = 8.6 * sin(p);
    const r = 4.82 + 2.73 * cos(3.1 * t + 5 * p);
    const u = p + 1.81 * sin(2.16 * t + p * 3);
    const xx = r * cos(u), zz = r * sin(u);
    const c = i % 3 === 0 ? s.main : i % 3 === 1 ? s.fill : s.side;
    const gain = 0.57 + 0.25 * sin(2.4 * t + i) + 0.54 * f.spectrum[i * 5];
    s.part('drum', x, 7.16, z, 1.18, 1.38, 1.18, s.steel, 0.64);
    s.shaft(x, 6.44, z, xx, -3.91, zz, 4.42, c, 0.75 * gain);
    s.halo(x, 6.38, z, 3.82, c, gain * 1.32);
    s.halo(xx, -3.72, zz, 4.63, c, gain * 0.9, 1.29);
    s.part('coin', xx, -3.87, zz, 2.56, 0.053, 2.56, c, gain * 0.29, 0, 0, 0, 'lit');
    s.ring(xx, -3.82, zz, 1.34, c, 1.44, half);
  }
};

/** A travelling sheet of light resolves a three-dimensional point cloud in slices. */
export const volume: Paint = (s, f, t) => {
  s.grade(98, 153, 19, 57);
  const a = t * 0.41;
  s.view(15 * cos(a), 7 * sin(t * 0.52), 15 * sin(a), 0, 0, 0, 55 + 3 * s.hit, 0.29 * cos(t * 0.51));
  const scan = 3.84 * sin(2.91 * t);
  for (const d of [-1, 1]) {
    for (const e of [-1, 1]) {
      const x = d * 4.23, z = e * 4.23;
      s.light(x, 0, z, 0.046, 8.46, 0.046, s.side, 0.87);
      s.light(x, z, 0, 0.046, 0.046, 8.46, s.side, 0.87);
      s.light(0, x, z, 8.46, 0.046, 0.046, s.side, 0.87);
      s.gem(x, scan, z, 0.081, s.hot, 2.38);
    }
    s.light(d * 4.22, scan, 0, 0.062, 0.077, 8.41, s.main, 2.13);
    s.light(0, scan, d * 4.22, 8.41, 0.077, 0.062, s.main, 2.13);
  }
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) for (let k = 0; k < 12; k++) {
    const x = (i - 5.5) * 0.71, y = (j - 5.5) * 0.71, z = (k - 5.5) * 0.71;
    const distance = sqrt(x * x + y * y + z * z);
    const hit = bell((y - scan) * 1.89);
    const wave = 0.5 + 0.5 * sin(distance * 2.17 - t * 4.1 - 2.45 * f.bass);
    const dim = 0.046 + 0.19 * wave * wave + 0.175 * hit;
    s.light(x, y, z, dim, dim, dim, hit > 0.29 ? s.main : wave > 0.78 ? s.fill : s.side, 0.28 + wave * 0.81 + 1.17 * hit);
  }
  s.halo(0, scan, 0, 17, s.main, 0.27, 2.61);
};

/** A triangular prism splits a scanning fan into spatially separated rays. */
export const prism: Paint = (s, f, t) => {
  s.grade(87, 156, 16, 64);
  s.view(1.48 * cos(0.58 * t), 3.36 * sin(0.43 * t), 13.3, 0, 0, 0, 54 + 2.47 * s.hit, 0.14 * sin(t * 0.43));
  const twist = 0.23 * sin(t * 1.24);
  for (let j = 0; j < 3; j++) {
    const a = j * TAU / 3 + half + twist, b = a + TAU / 3;
    const x = 4.41 * cos(a), y = 4.41 * sin(a);
    const xx = 4.41 * cos(b), yy = 4.41 * sin(b);
    for (const d of [-1, 1]) {
      s.beam(x, y, 2.31 * d, xx, yy, 2.31 * d, 0.093, d === 1 ? s.hot : s.side, 1.54);
      s.halo(x, y, 2.31 * d, 3.87, s.steel, 1.53, 3.93, true);
    }
    s.beam(x, y, -2.31, x, y, 2.31, 0.09, s.steel, 1.72);
    const face = s.surface(j, 6, 12, true);
    for (let i = 0; i < 6; i++) for (let k = 0; k < 12; k++) {
      const p = k / 11;
      face.point(i, k, x * (1 - p) + xx * p, y * (1 - p) + yy * p, 4.62 * i / 5 - 2.31, s.side, 0.093 + 0.21 * bell((p - 0.48 - 0.36 * sin(t + j)) * 9));
    }
  }
  const h = 0.81 * sin(2.46 * t);
  s.beam(-21, -1.74, 0, -1.72, h, 0, 0.137 + 0.081 * s.hit, s.white, 2.66);
  s.beam(-1.72, h, 0, 1.92, h * 0.46, 0, 0.084, s.hot, 1.31);
  s.halo(-1.72, h, 0, 3.78, s.white, 1.61, 2.61, true);
  for (let i = 0; i < 19; i++) {
    const p = i / 18;
    const y = (p - 0.5) * (19 + 5.37 * f.bass) + h;
    const color = p <= 0.5 ? s.mix(s.main, s.side, 2 * p) : s.mix(s.side, s.fill, 2 * p - 1);
    s.beam(1.92, h * 0.46, 0, 20, y, 1.41 * cos(t + 4 * p), 0.074, color, 1.43 + f.spectrum[i]);
  }
  s.halo(0, 0, -3.17, 19, s.fill, 0.26);
};

/** Alternating cross-hatches from fast moving head fixtures on a rotating square truss. */
export const crossbeam: Paint = (s, f, t) => {
  s.grade(126, -65, 24, 59);
  s.view(2.66 * cos(0.83 * t), 1.42 * sin(1.36 * t), 12.51, 0, 0, -1.31, 75 + 9 * s.hit, -0.31 * t);
  for (let j = 0; j < 4; j++) {
    const a = j * half;
    const dx = cos(a), dy = sin(a);
    const c = j % 2 ? s.main : s.side;
    for (let k = -1; k <= 1; k++) {
      const d = 6.73 + k * 0.39;
      s.box(d * dx, d * dy, -1.87, 0.14, 14.5, 0.42, s.steel, 0.83, 0, 0, a);
    }
    for (let i = 0; i < 12; i++) {
      const p = i - 5.5;
      const x = 6.38 * dx - p * dy, y = 6.38 * dy + p * dx;
      const slide = 6.1 * sin(3.4 * t + p * 0.39 + j * half) + 2.3 * s.hit;
      const xx = -8.31 * dx + slide * dy, yy = -8.31 * dy - slide * dx;
      const z = 2.38 + 3.18 * cos(2 * t + i * 0.23 + j);
      s.part('panel', x, y, -1.26, 0.83, 0.78, 1.12, s.steel, 0.91, 0.24, 0, a);
      s.halo(x, y, -0.61, 1.88, c, 1.73, 1.86, true);
      s.beam(x, y, -0.63, xx, yy, z, 0.031 + 0.025 * f.snare, c, 1.44 + f.high);
      s.shaft(x, y, -0.63, xx, yy, z, 1.22 + f.spectrum[i * 4], c, 0.31 + f.bass * 0.21);
    }
  }
  s.halo(0, 0, -8.6, 37, s.fill, 0.33 + f.mid * 0.21);
};

/** Parallax through a stand of pines lit by dawn. The shafts move with the gaps. */
export const daybreak: Paint = (s, f, t) => {
  s.grade(-48, 102, 19, 88);
  s.view(0, 3.24, 8.1, 0, 5.96, -13, 61 + s.hit * 2.14, 0.027 * sin(t * 0.39));
  const center = 5.42 * sin(t * 0.21);
  sun(s, center, 9.64, -47, 5.63, s.side, 1.14);
  for (let i = 0; i < 6; i++) {
    const z = -40 + 7.54 * i;
    s.halo(center * (1 - i / 6), 2.8, z, 106 - i * 16, s.side, 0.51 - i * 0.071, 41 - i * 6.14);
  }
  s.halo(center, 5.81, -42, 86, s.side, 0.57, 51);
  s.box(0, -0.76, -19, 100, 0.88, 81, s.dark, 0.81);
  for (let i = 0; i < 88; i++) {
    const z = -1 - 43.41 * hash(i + 141);
    const x = wrap(i * 17.26 - t * 3.36, 98) - 49;
    const h = 9.16 + 18.21 * hash(i + 57);
    const d = 0.23 + hash(i * 13) * 0.57;
    s.box(x, h * 0.46, z, d, h, d, s.dark, 0.34);
    // Shadows stretch toward the lens, away from the sun behind the canopy.
    s.beam(x, -0.33, z, x * 1.86 - 0.41 * center, -0.33, z + 21, d, s.dark, 0.032, true);
    for (let k = 0; k < 3; k++) {
      const r = 2.04 + k * 1.16;
      s.part('pike', x, h * (0.96 - 0.14 * k), z, r, h * 0.45, r, s.main, 0.24, 0, k + i);
    }
    if (i % 3 === 0) {
      const xx = 1.54 * x - 0.37 * center;
      s.shaft(x, 13, z, xx, -0.36, z + 14, 5.82, s.side, 0.41 + f.mid * 0.19);
      s.halo(xx, 0, z + 14, 6.5, s.side, 0.25, 1.47);
    }
  }
  for (let i = 0; i < 432; i++) {
    const x = wrap(i * 17.85 - t * 3.36, 52) - 26;
    const y = 10 * hash(i) + 0.66 * sin(t * 1.74 + i), z = 7 - 35 * hash(i + 7);
    s.gem(x, y, z, 0.027 + 0.044 * hash(i + 71), i % 4 ? s.main : s.hot, 0.84 + 0.61 * sin(t * 1.35 + i));
  }
};

/** Fast scanning mirrors trace three tilted Lissajous curves. The last few
 * milliseconds are bright and the phosphor trail decays continuously. */
export const galvo: Paint = (s, f, t) => {
  s.grade(94, 171, 17, 61);
  s.view(3.11 * sin(t * 0.76), 0.51 + 1.26 * cos(t * 1.11), 14.2, 0, 0, 0, 59 + f.bass * 6, 0.17 * sin(t * 0.81));
  for (let j = 0; j < 3; j++) {
    const c = j === 0 ? s.main : j === 1 ? s.side : s.fill;
    const x0 = (j - 1) * 7.23;
    s.part('panel', x0, -5.85, 0, 1.88, 1.23, 1.84, s.steel, 0.81);
    s.halo(x0, -5.12, 0.22, 3.21, c, 1.35);
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= 380; i++) {
      const u = i / 380;
      const a = 12.7 * t - TAU * u + j * TAU / 3;
      const x = 6.31 * sin(3 * a + t * 1.12 + 0.69 * j);
      const y = 4.23 * sin(4 * a + j * 0.46);
      const z = (2.31 + f.kick) * cos(2 * a + t * 1.5 + j);
      if (i === 0) {
        s.beam(x0, -5.29, 0.21, x, y, z, 0.019, c, 1.51);
        s.shaft(x, y, z, x0, -5.29, 0.21, 0.99, c, 0.57);
        s.halo(x, y, z, 4.27, c, 2.13, 2.65, true);
      } else s.beam(px, py, pz, x, y, z, 0.079 - u * 0.046, c, (2.81 + 1.15 * f.high) * exp(-2.34 * u));
      px = x; py = y; pz = z;
    }
  }
  s.halo(0, 0, -6, 24, s.side, 0.14);
};
