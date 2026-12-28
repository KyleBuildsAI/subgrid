import { TAU, half, pow, sin, cos, abs, wrap, hash, bell, type Paint } from './studio';
import { sun, tower } from './scenery';

/** Weave low over the skyline. A rotating pair of beacons sweeps the rooftops. */
export const rooftops: Paint = (s, f, t) => {
  s.grade(102, -48, 25, 130);
  const fly = t * 24;
  s.view(4 * sin(t * 0.9), 8.2 + 1.3 * cos(t * 1.6), 4, 3.1 * sin(t * 0.83 + 1), -1, -19, 78 + 6 * f.kick, 0.3 * sin(t * 0.9));
  sun(s, 17, 9.3, -88, 10, s.fill);
  for (let i = 0; i < 15; i++) {
    const z = 14 - wrap(9 * i - fly, 135);
    for (let k = -4; k <= 4; k++) {
      const id = 9 * i + k + 4;
      const x = k * 8.3 + 1.3 * sin(i);
      const h = 7.6 + 11.5 * hash(id) + abs(k) * 2.9 + (abs(k) > 1 ? 12.5 * hash(id * 99) : 0);
      const c = id % 4 === 1 ? s.main : id % 5 ? s.side : s.fill;
      tower(s, id, x, -19, z, 5.81 + 1.1 * hash(id + 34), h, c, t, 6);
      if (id % 11 === 0) {
        s.ring(x, h - 17.6, z, 2.21, s.main, 1.96, half);
        const a = id + t * 1.4;
        s.shaft(x, h - 17.3, z, x + 19 * cos(a), h - 6, z + 19 * sin(a), 9, s.main, 0.61 + f.mid * 0.57);
        s.halo(x, h - 17.3, z, 6, s.hot, 2.16, 4, true);
      }
    }
  }
};

/** A vertical garden of stacked discs, with counter-rotating sky restaurants. */
export const spindle: Paint = (s, f, t) => {
  s.grade(-45, 125, 24, 96);
  const a = 0.27 * t;
  s.view(sin(a) * 19, 2.2 + 7.7 * cos(t * 0.34), cos(a) * 19, 0, 3.2, 0, 59 + 4 * s.hit, 0.063 * sin(t * 0.57));
  for (let i = 0; i < 39; i++) {
    const phi = i * TAU / 39;
    const r = 27 + 14 * hash(i);
    const y = -12 + 15 * hash(i + 123);
    tower(s, i, r * cos(phi), -30, r * sin(phi), 3.8, 30 + y, i % 3 ? s.fill : s.side, t, 12);
  }
  s.part('drum', 0, -1.8, 0, 2.58, 30, 2.58, s.steel, 0.8);
  for (let i = 0; i < 32; i++) {
    const y = -10.4 + i * 0.74;
    const r = 1.52 + (1.64 + 2.05 * bell((i - 19) / 5)) * (0.5 + 0.48 * sin(i * 0.46 + sin(t * 0.5))) + f.spectrum[i] * 0.47;
    const c = i % 3 ? s.side : s.main;
    s.part('drum', 0, y, 0, r * 2, 0.36, r * 2, s.steel, 0.49);
    s.ring(0, y + 0.19, 0, r, c, 1.47, half);
    for (let j = 0; j < 16; j++) {
      const p = TAU * j / 16 + i * 0.088 + t * (i < 15 ? 0.26 : -0.35);
      const w = r * 0.89;
      s.light(w * cos(p), y + 0.35, w * sin(p), 0.091, 0.32, w * 0.25, j % 3 ? c : s.fill, 0.41 + 0.9 * hash(j + 17 * i), 0, -p);
    }
  }
  s.part('pike', 0, 15.5, 0, 1.36, 5.6, 1.36, s.steel, 1.37);
  s.halo(0, 18.08, 0, 9.3, s.hot, 2.1, 8, true);
  s.halo(0, 0, 0, 39, s.fill, 0.21);
  for (let i = 0; i < 34; i++) {
    const p = i * 1.34 + t * (i % 2 ? 1.53 : -0.92);
    const x = 8.6 * cos(p), z = 8.6 * sin(p), y = i * 0.51 - 6.7;
    s.light(x, y, z, 0.078, 0.091, 1.33, s.hot, 1.56, 0, -p);
    s.halo(x, y, z, 1.19, s.main, 0.84);
  }
};

/** Run along the underside of a multi-level freeway, looking upward between traffic. */
export const flyover: Paint = (s, f, t) => {
  s.grade(84, -73, 19, 97);
  s.view(2.22 * sin(t * 0.84), -3, 7, 0, 5, -11, 88 + 6 * s.hit, -0.37 + sin(t * 0.63) * 0.43);
  const run = t * 30;
  for (let k = 0; k < 3; k++) {
    const x = (k - 1) * 10.45;
    const y = k === 1 ? 8 : 1.8;
    const c = k === 1 ? s.side : s.main;
    s.box(x, y, -39, 5.25, 1.68, 112, s.steel, 0.61);
    for (const d of [-1, 1]) {
      s.box(x + 2.15 * d, y - 1.05, -39, 0.48, 0.61, 112, s.dark);
      s.light(x + 2.56 * d, y - 0.97, -39, 0.086, 0.13, 112, c, 1.94);
      for (let i = 0; i < 12; i++) {
        const z = 11 - wrap(i * 8.82 - t * (d < 0 ? 50 : 14), 105.84);
        s.light(x + 2.99 * d, y + 1.47, z, 0.24, 0.21, 3.9, d < 0 ? s.fill : s.hot, 2.5);
      }
    }
    for (let i = 0; i < 21; i++) {
      const z = 14 - wrap(5.2 * i - run, 109.2);
      s.box(x, y - 1.16, z, 5, 0.25, 0.52, s.steel);
      s.light(x, y - 1.31, z, 3.48, 0.051, 0.35, c, 1.61 + f.bass);
      if (i % 3 === 0) {
        const dx = k === 1 ? (i % 2 ? -5 : 5) : x;
        s.box(dx, -8, z, 1.64, 15.88, 1.93, s.steel, 0.53);
        for (const d of [-1, 1]) s.beam(dx, -0.62, z, x + 1.34 * d, y - 1.19, z, 0.63, s.steel, 0.64, true);
      }
    }
  }
  for (let k = 0; k < 8; k++) {
    const z = 15 - wrap(14.5 * k - run, 116);
    for (const d of [-1, 1]) tower(s, k, d * 18, -14, z, 8.15, 24 + hash(k + d) * 42, s.fill, t, 15);
  }
  s.halo(0, 13, -39, 63, s.side, 0.63);
};

/** An isometric ride over a printed circuit. Individual signal pulses travel from via to via. */
export const circuitCity: Paint = (s, f, t) => {
  s.grade(125, 56, 15, 54);
  s.view(7.3, 10.4 + 2.6 * sin(0.63 * t), 8.7, 0, 0, -1, 52 + 3 * s.hit, 0.098 * sin(t * 0.82));
  s.box(0, -0.45, -8, 80, 0.83, 67, s.dark, 1.46);
  for (let i = 0; i < 8; i++) {
    const z = 18 - wrap(7.1 * i - t * 13.5, 56.8);
    for (let j = -3; j <= 3; j++) {
      const x = j * 7.65;
      const id = i * 7 + j;
      const h = 0.68 + hash(id + 9) * 2.15 + f.spectrum[abs(id)] * 0.94;
      const c = j % 2 ? s.main : s.side;
      s.part('panel', x, h * 0.5, z, 3.34, h, 3.27, s.steel, 0.27);
      s.box(x, h + 0.066, z, 2.56, 0.14, 2.56, s.dark, 0.89);
      s.light(x, h + 0.14, z, 1.72, 0.03, 1.72, c, 0.18 + f.mid * 0.63);
      for (let k = -2; k <= 2; k++) {
        const v = k * 0.49;
        s.box(x, 0.14, z + v, 4.23, 0.21, 0.22, s.steel, 1.3);
        s.light(x + 3.83, 0.017, z + v, 3.6, 0.038, 0.052, c, 0.76);
        s.light(x + v, 0.017, z - 3.56, 0.046, 0.04, 3.82, s.fill, 0.74);
        const p = wrap(hash(id + k * 9) + t * 1.83);
        s.light(x + 2.25 + p * 3.14, 0.09, z + v, 0.57, 0.065, 0.093, s.hot, 2.81);
      }
      s.part('drum', x + 2.81, 0.67, z + 2.5, 1.1, 1.47, 1.1, s.steel, 0.81);
      s.ring(x + 2.81, 1.47, z + 2.5, 0.49, c, 1.86, half);
    }
  }
};

/** Street signs lean out of a narrow alley. The foreground is in motion, with the
 * reflected strips following the same travelling coordinate as their signs. */
export const streetLevel: Paint = (s, f, t) => {
  s.grade(143, -80, 12, 79);
  s.view(sin(t * 1.21), 1.61 + 0.25 * cos(t * 1.77), 4, 1.09 * cos(1.7 * t), 4.91, -9, 81 + s.hit * 7, 0.21 * sin(0.83 * t));
  s.box(0, -0.23, -36, 16, 0.42, 102, s.steel, 0.19);
  for (let i = 0; i < 16; i++) {
    const z = 12 - wrap(i * 5.7 - 20 * t, 91.2);
    for (const d of [-1, 1]) {
      const h = 19 + 33 * hash(i + 51 * d);
      const c = (i + d) % 3 ? i % 2 ? s.fill : s.side : s.main;
      s.box(8.1 * d, h * 0.5, z, 6.45, h, 5.61, s.dark, 0.86);
      s.box(4.81 * d, 4.47, z, 2.26, 0.41, 5.6, s.steel, 0.68);
      s.light(3.66 * d, 4.49, z, 0.13, 0.18, 5.51, c, 1.27 + 1.06 * f.mid);
      for (let j = 0; j < 11; j++) {
        const y = 7.75 + j * 1.75;
        if (y + 0.35 < h) s.light(4.79 * d, y, z, 0.12, 0.41, 4.47, c, 0.48 + hash(i * 13 + j));
      }
      for (let j = 0; j < 4; j++) {
        const x = (4.63 - j * 0.62) * d;
        s.light(4.8 * d, 2.16, z + (j - 1.5) * 1.27, 0.12, 3.47, 1.19, c, 0.11 + 0.4 * hash(i + j * 81));
        for (const h of [1.13, 2.93]) s.box(4.68 * d, h, z + (j - 1.5) * 1.27, 0.13, 0.102, 1.25, s.dark);
        s.light(x, 0.01, z + 1.63 * hash(j + i), 0.21, 0.013, 1.91 + 3.55 * hash(i * 27 + j), c, 0.33);
      }
      const y = 8 + hash(i + d * 0.5) * 4;
      s.box(3.7 * d, y, z, 2.14, 4.44, 0.34, s.dark, 0.58);
      s.light(3.7 * d, y, z + 0.18, 1.94, 4.19, 0.049, c, 0.35 + 0.51 * f.high);
      for (let k = -1; k < 2; k++) {
        s.ring(3.7 * d, y + k * 1.19, z + 0.26, 0.43, s.hot, 1.58);
        s.beam(3.35 * d, y + k * 1.19, z + 0.29, 4.05 * d, y + k * 1.19 + 0.36, z + 0.29, 0.071, s.hot, 2.35);
      }
    }
    if (i % 3 === 0) for (let j = -4; j <= 4; j++) {
      const h = 5.7 + 0.11 * j * j;
      s.gem(j, h, z, 0.21, s.hot, 1.81);
      s.halo(j, h, z + 0.18, 2.46, s.fill, 0.67);
    }
  }
  s.halo(0, 7, -36, 43, s.side, 0.79);
};

/** The luminous pour, sparks and a receding row of suspended smelting crucibles. */
export const foundry: Paint = (s, f, t) => {
  s.grade(-70, -44, 17, 66);
  s.view(6.6 * cos(0.6 * t), 1.59 + sin(t * 0.85), 10.1, 0, -0.06, -2.6, 59 + f.kick * 3.8, 0.092 * sin(t));
  for (let j = 0; j < 6; j++) {
    const z = 0.36 - 6.5 * j;
    const tip = 0.45 + 0.19 * sin(1.8 * t + j);
    const x = j % 2 ? 1.2 : -1.2;
    s.part('drum', x, 3.23, z, 3.52, 3.63, 3.52, s.steel, 0.57, 0, 0, tip);
    s.ring(x, 3.23, z, 1.85, s.side, 1.73, half, 0, tip);
    for (const d of [-1, 1]) {
      s.beam(x + d * 1.35, 3.52, z, x + d * 2, 11, z, 0.2, s.dark, 1.3, true);
      s.box(d * 6.5, 1.89, z, 1.41, 13.76, 1.44, s.steel, 0.62);
      s.light(d * 5.74, 2, z, 0.16, 8.51, 0.12, s.main, 1.18);
      s.box(d * 4.13, -3.21, z, 3.54, 1.66, 6.38, s.steel, 0.33);
    }
    const stream = 0.32 + 0.11 * sin(t * 4 + j) + 0.24 * s.hit;
    for (let k = 0; k < 13; k++) {
      const off = (hash(k * 9 + j) - 0.51) * stream;
      s.beam(x + off, 1.99, z + stream * sin(k), x + off * 1.9 + 0.23, -3.29, z + 0.62 * cos(k), 0.081 + hash(k) * 0.14, k % 3 ? s.side : s.fill, 1.11 + hash(k) * 1.67);
    }
    s.halo(x, -2.99, z, 7.64, s.side, 1.31 + s.hit);
    s.light(0, -3.5, z, 4.94, 0.3, 6.5, s.side, 0.5 + 0.22 * f.bass);
  }
  for (let i = 0; i < 360; i++) {
    const a = TAU * hash(i * 33);
    const p = wrap(i * 0.7729 + t * (0.8 + 0.96 * hash(i)));
    const r = p * (1.68 + 4.09 * hash(i + 12));
    const x = r * cos(a) - 1.1, z = r * sin(a);
    const y = -3.28 + 4 * p * (1 - p) * (1.11 + 5.28 * hash(i * 17));
    s.beam(x, y, z, x - 0.082 * cos(a), y + 0.32 * (2 * p - 1), z - 0.082 * sin(a), 0.028,
      i % 8 ? s.fill : s.main, 3.4 * (1 - p));
  }
};

/** The orbit follows a spinning suspension bridge connecting two antenna banks. */
export const skybridge: Paint = (s, f, t) => {
  s.grade(78, 165, 23, 114);
  const a = t * 0.59;
  s.view(20 * cos(a), 3.5 * sin(t * 0.86) + 2.51 + 14.1 * pow(cos(a), 6), 20 * sin(a), 0, 0.93, 0, 64 + 4 * f.kick, sin(t * 0.6) * 0.21);
  for (const d of [-1, 1]) {
    tower(s, d + 4, 11.61 * d, -34, 0, 6.58, 42, s.side, t, 29);
    s.box(11.61 * d, 11.34, 0, 0.41, 6.1, 0.41, s.steel, 1.3);
    s.halo(11.61 * d, 14.5, 0, 5.7, s.hot, 2.21, 4.5, true);
    s.light(0, 0, d * 1.56, 22.93, 0.13, 0.09, s.fill, 2.74);
    for (let j = 0; j < 42; j++) {
      const x = (j - 21) * 0.56;
      const y = 2.86 + x * x * 0.068;
      const z = d * 1.64;
      s.beam(x, y, z, x + 0.56, 2.86 + (x + 0.56) ** 2 * 0.068, z, 0.11, s.main, 2.37);
      s.beam(x, y, z, x, -0.48, z, 0.05, s.side, 0.73 + f.spectrum[j] * 1.17);
    }
    for (let i = 0; i < 11; i++) {
      const x = d * (wrap(i * 2.22 + t * 12.9, 24.42) - 12.21);
      s.light(x, 0.37, d * 0.91, 1.67, 0.29, 0.51, d < 0 ? s.side : s.hot, 2.1);
      s.halo(x, 0.57, d * 0.91, 1.92, s.main, 0.74);
    }
  }
  s.box(0, -0.59, 0, 23, 0.98, 3.15, s.steel, 0.47);
  for (let i = 0; i < 48; i++) {
    const r = 33 + 14 * hash(i), u = TAU * i / 48;
    tower(s, i, r * cos(u), -35, r * sin(u), 4.86, 19 + 27 * hash(i + 300), i % 3 ? s.fill : s.main, t, 14);
    s.halo(r * cos(u), -15.51, r * sin(u), 21, s.fill, 0.11);
  }
};
