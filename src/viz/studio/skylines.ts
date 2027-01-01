import { TAU, half, pow, sin, cos, abs, wrap, hash, bell, type Paint } from './studio';
import { sun, tower } from './scenery';

/** Weave low over the skyline. A rotating pair of beacons sweeps the rooftops. */
export const rooftops: Paint = (s, f, t) => {
  s.grade(102, -48, 25, 130);
  const fly = t * 24;
  s.view(4 * sin(t * 0.9), 8.2 + 1.3 * cos(t * 1.6), 4, 3.1 * sin(t * 0.83 + 1), -1, -19, 78 + 6 * f.kick, 0.3 * sin(t * 0.9));
  s.sky(s.fill, 0.51, -0.16, 0.24);
  sun(s, 17, 9.3, -88, 10, s.fill);
  for (let k = -4; k <= 4; k++) {
    s.box(k * 8.3, -18.93, -44, 8.31, 0.13, 142, s.dark);
    for (let i = 0; i < 22; i++) {
      const z = 16 - wrap(6.72 * i - t * (k % 2 ? 38 : 11), 147.84);
      const x = (k + 0.5) * 8.3 + 0.36 * sin(i);
      s.light(x, -18.61, z, 0.19, 0.23, 1.16 + hash(i) * 2.2, i % 2 ? s.hot : s.fill, 2.35);
    }
  }
  for (let i = 0; i < 15; i++) {
    const z = 14 - wrap(9 * i - fly, 135);
    for (let k = -4; k <= 4; k++) {
      const id = 9 * i + k + 4;
      const x = k * 8.3 + 1.3 * sin(i);
      const h = 6.9 + 10.15 * hash(id) + abs(k) * 2.74 + (abs(k) > 1 ? 12.5 * hash(id * 99) : 0);
      const c = id % 4 === 1 ? s.main : id % 5 ? s.side : s.fill;
      tower(s, id, x, -19, z, 5.81 + 1.1 * hash(id + 34), h, c, t, 6);
      if (id % 3 === 0) {
        for (const d of [-1, 1]) {
          s.part('box', x + d * 1.66, h - 18.61, z + 2.42, 1.58, 0.81, 0.86, s.steel, 0.52, 0, 0, 0, 'hull');
          s.part('drum', x + d * 1.66, h - 18.16, z + 2.42, 0.81, 0.094, 0.81, s.dark);
          s.box(x + d * 1.66, h - 18.07, z + 2.42, 0.77, 0.031, 0.079, s.steel, 1.1, 0, t * 7.1 + id);
        }
      }
      if (id % 11 === 0) {
        s.part('drum', x, h - 15.86, z, 4.84, 0.24, 4.84, s.steel, 0.38, 0, 0, 0, 'hull');
        s.ring(x, h - 15.71, z, 2.21, s.main, 1.96, half);
        const a = id + t * 1.4;
        s.shaft(x, h - 15.66, z, x + 19 * cos(a), h - 6, z + 19 * sin(a), 9, s.main, 0.61 + f.mid * 0.57);
        s.halo(x, h - 15.66, z, 6, s.hot, 2.16, 4, true);
      }
    }
  }
};

/** A vertical garden of stacked discs, with counter-rotating sky restaurants. */
export const spindle: Paint = (s, f, t) => {
  s.grade(-36, 54, 24, 96);
  const a = 0.27 * t;
  s.view(sin(a) * 19, 2.2 + 7.7 * cos(t * 0.34), cos(a) * 19, 0, 3.2, 0, 59 + 4 * s.hit, 0.063 * sin(t * 0.57));
  s.sky(s.side, 0.47, 0.12, 0.15);
  for (let i = 0; i < 39; i++) {
    const phi = i * TAU / 39;
    const r = 27 + 14 * hash(i);
    const y = -12 + 15 * hash(i + 123);
    tower(s, i, r * cos(phi), -30, r * sin(phi), 3.8, 30 + y, i % 3 ? s.fill : s.side, t, 12);
  }
  s.part('drum', 0, -1.8, 0, 2.58, 30, 2.58, s.steel, 0.46, 0, -t * 0.37, 0, 'city');
  for (let i = 0; i < 32; i++) {
    const y = -10.4 + i * 0.74;
    const r = 1.52 + (1.64 + 2.05 * bell((i - 19) / 5)) * (0.5 + 0.48 * sin(i * 0.46 + sin(t * 0.5))) + f.spectrum[i] * 0.47;
    const c = i % 3 ? s.side : s.main;
    const turn = i * 0.088 + t * (i < 15 ? 0.26 : -0.35);
    s.part('drum', 0, y, 0, r * 2, 0.36, r * 2, s.steel, 0.57, 0, -turn, 0, 'hull');
    s.part('drum', 0, y + 0.37, 0, r * 1.73, 0.43, r * 1.73, s.steel, 0.54, 0, -turn, 0, 'city');
    if (i % 4 === 1) {
      s.part('bearing', 0, y - 0.04, 0, r * 2.13, 0.31, r * 2.13, s.steel, 1.21, 0, turn);
      for (let n = 0; n < 9; n++) {
        const theta = n * TAU / 9 + turn;
        s.part('blade', r * 0.96 * cos(theta), y + 0.47, r * 0.96 * sin(theta), 0.39, 0.88, 0.34,
          s.main, 1.22, 0.73, -theta, 0.1, 'silkMetal');
      }
    }
    s.ring(0, y + 0.19, 0, r, c, 1.47, half);
    for (let j = 0; j < 16; j++) {
      const p = TAU * j / 16 + turn;
      const w = r * 0.89;
      s.light(w * cos(p), y + 0.35, w * sin(p), 0.091, 0.32, w * 0.25, j % 3 ? c : s.fill, 0.24 + 0.74 * hash(j + 17 * i), 0, -p);
    }
  }
  s.part('piston', 0, 14.34, 0, 1.41, 3.45, 1.41, s.steel, 1.13);
  s.part('tube', 0, 17.08, 0, 0.13, 2.05, 0.13, s.steel);
  for (let n = 0; n < 6; n++) s.ring(0, 14.99 + 0.4 * n, 0, 1.31 - 0.22 * n, s.main, 1.42, half);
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
  s.sky(s.side, 0.56, 0.42, 0.1);
  const run = t * 30;
  for (let k = 0; k < 3; k++) {
    const x = (k - 1) * 10.45;
    const y = k === 1 ? 8 : 1.8;
    const c = k === 1 ? s.side : s.main;
    s.box(x, y, -39, 5.25, 1.68, 112, s.steel, 0.51);
    for (const d of [-1, 1]) {
      s.box(x + 2.15 * d, y - 1.05, -39, 0.48, 0.61, 112, s.dark);
      s.light(x + 2.56 * d, y - 0.97, -39, 0.086, 0.13, 112, c, 1.94);
      for (let i = 0; i < 12; i++) {
        const z = 11 - wrap(i * 8.82 - t * (d < 0 ? 50 : 14), 105.84);
        s.part('coupe', x + 1.79 * d, y + 1.44, z, 2.21, 1.19, 4.24, s.steel, 0.82, 0, d < 0 ? 0 : TAU / 2);
        s.light(x + 2.91 * d, y + 1.47, z, 0.12, 0.12, 3.9, d < 0 ? s.fill : s.hot, 2.5);
        s.halo(x + 2.91 * d, y + 1.47, z + 1.86, 2.46, s.hot, 1.02);
      }
    }
    for (let i = 0; i < 21; i++) {
      const z = 14 - wrap(5.2 * i - run, 109.2);
      s.part('box', x, y - 0.88, z, 4.06, 0.17, 5.18, s.steel, 0.58, 0, 0, 0, 'hull');
      s.box(x, y - 1.16, z, 5, 0.25, 0.52, s.steel);
      for (const d of [-1, 1]) {
        s.beam(x + d * 1.96, y - 1.15, z, x + d * 0.31, y - 1.17, z - 5.19, 0.14, s.steel, 0.84, true);
        s.beam(x + d * 2.29, y - 1.12, z, x + d * 2.29, y + 0.76, z + 2.61, 0.18, s.steel, 0.84, true);
        s.part('bolt', x + d * 2.21, y - 1.39, z, 0.38, 0.27, 0.38, s.steel, 0.93);
      }
      s.light(x, y - 1.31, z, 3.48, 0.051, 0.35, c, 1.61 + f.bass);
      if (i % 3 === 0) {
        const dx = k === 1 ? (i % 2 ? -5 : 5) : x;
        s.part('box', dx, -8, z, 1.64, 15.88, 1.93, s.steel, 0.53, 0, 0, 0, 'hull');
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
  // The traces and the substrate share the same travel coordinate.
  s.box(0, -0.61, -8, 80, 0.83, 67, s.dark, 0.88);
  for (let i = 0; i < 8; i++) {
    const z = 18 - wrap(7.1 * i - t * 13.5, 56.8);
    for (let j = -3; j <= 3; j++) {
      const x = j * 7.65;
      const id = i * 7 + j;
      const h = 0.68 + hash(id + 9) * 2.15 + f.spectrum[abs(id)] * 0.94;
      s.part('box', x, -0.11, z, 7.65, 0.19, 7.10, s.mix(s.steel, s.main, 0.39), 0.54, 0, 0, 0, 'board');
      s.part('panel', x, 0.13, z, 3.71, 0.21, 3.68, s.steel, 0.46, 0, 0, 0, 'hull');
      for (const d of [-1, 1]) {
        for (let pin = -3; pin <= 3; pin++) {
          const dx = pin * 0.39, height = 0.18 + h * 0.29;
          s.box(x + dx, 0.09, z + 1.99 * d, 0.139, 0.131, 0.41, s.steel, 1.09);
          s.beam(x + dx, height, z + d * 1.57, x + dx, 0.15, z + d * 1.89, 0.13, s.steel, 1.26, true);
        }
        s.part('bolt', x + d * 2.45, 0.019, z - 2.42, 0.35, 0.14, 0.35, s.hot, 0.97);
        s.part('panel', x + d * 1.69, 0.31, z + 2.85, 0.46, 0.51, 0.91, s.steel, 0.46, 0, 0, 0, 'hull');
      }
      const c = j % 2 ? s.main : s.side;
      s.part('panel', x, h * 0.5, z, 3.34, h, 3.27, s.steel, 0.27);
      s.part('box', x, h + 0.066, z, 2.76, 0.14, 2.76, s.steel, 0.74, 0, 0, 0, 'hull');
      if ((id + 3) % 3 === 0) {
        for (let k = -4; k <= 4; k++) s.box(x + 0.249 * k, h + 0.32, z, 0.103, 0.38, 2.24, s.steel, 0.81);
      } else {
        s.light(x, h + 0.14, z, 1.73, 0.03, 1.73, c, 0.43 + f.mid * 0.85);
        s.part('box', x, h + 0.207, z, 1.55, 0.13, 1.55, s.mix(c, s.steel, 0.38), 0.86, 0, 0, 0, 'board');
        for (let n = 0; n < 5; n++) s.light(x + 0.14 - 0.17 * n, h + 0.29, z + 0.39, 0.093,
          0.019, 0.16, c, 0.21 + 2.21 * bell(sin(t * 6.1 + n * 0.62 + j) * 3));
      }
      for (let k = -2; k <= 2; k++) {
        const v = k * 0.49;
        s.box(x, 0.14, z + v, 4.23, 0.21, 0.22, s.steel, 1.3);
        s.light(x + 3.83, 0.017, z + v, 3.6, 0.038, 0.052, c, 0.76);
        s.light(x + v, 0.017, z - 3.56, 0.046, 0.04, 3.82, s.fill, 0.74);
        const p = wrap(hash(id + k * 9) + t * 1.83);
        s.light(x + 2.25 + p * 3.14, 0.09, z + v, 0.57, 0.065, 0.093, s.hot, 2.81);
      }
      s.part('piston', x + 2.81, 0.67, z + 2.5, 1.1, 1.47, 1.1, s.steel, 0.73);
      s.ring(x + 2.81, 1.47, z + 2.5, 0.49, c, 1.86, half);
    }
  }
};

/** Street signs lean out of a narrow alley. The foreground is in motion, with the
 * reflected strips following the same travelling coordinate as their signs. */
export const streetLevel: Paint = (s, f, t) => {
  s.grade(117, -45, 12, 79);
  s.view(sin(t * 1.21), 1.61 + 0.25 * cos(t * 1.77), 4, 1.09 * cos(1.7 * t), 4.91, -9, 81 + s.hit * 7, 0.21 * sin(0.83 * t));
  s.sky(s.side, 0.33, -0.03);
  const road = s.surface(0, 41, 83, 'water');
  for (let j = 0; j < 83; j++) {
    const z = 9 - j + wrap(t * 20);
    for (let k = 0; k < 41; k++) {
      const x = (k - 20) * 0.28;
      const tint = s.mix(s.main, x > 0 ? s.side : s.fill, 0.74);
      road.point(k, j, x, -0.03, z, tint, 0.21 + 0.48 * bell(abs(x) - 3.3));
      road.flow(k, j, x * 0.14, (z - t * 20) * 0.11);
    }
  }
  for (let i = 0; i < 16; i++) {
    const z = 12 - wrap(i * 5.7 - 20 * t, 91.2);
    for (const d of [-1, 1]) {
      const h = 19 + 33 * hash(i + 51 * d);
      const c = (i + d) % 3 ? i % 2 ? s.fill : s.side : s.main;
      s.part('box', 8.1 * d, h * 0.5, z, 6.45, h, 5.61, s.steel, 0.32, 0, 0, 0, 'city');
      s.part('box', 4.81 * d, 4.47, z, 2.26, 0.41, 5.6, s.steel, 0.68, 0, 0, 0, 'hull');
      s.part('box', 4.28 * d, 0.046, z, 1.51, 0.16, 5.68, s.steel, 0.47, 0, 0, 0, 'hull');
      s.part('tube', 4.51 * d, 4.13, z + 2.53, 0.29, 8.4, 0.29, s.steel, 0.72);
      s.part('panel', 4.29 * d, 2.13, z - 2.53, 0.56, 3.93, 0.64, s.steel, 0.61, 0, 0, 0, 'hull');
      s.light(3.98 * d, 3.54, z - 2.53, 0.11, 0.74, 0.45, s.hot, 1.41);
      s.light(3.66 * d, 4.49, z, 0.13, 0.18, 5.51, c, 1.27 + 1.06 * f.mid);
      for (let j = 0; j < 11; j++) {
        const y = 7.75 + j * 1.75;
        if (y + 0.35 < h) s.light(4.79 * d, y, z, 0.12, 0.41, 4.47, c, 0.48 + hash(i * 13 + j));
      }
      for (let j = 0; j < 4; j++) {
        const x = (4.63 - j * 0.62) * d;
        const door = z + (j - 1.5) * 1.27;
        s.part('box', 4.8 * d, 2.16, door, 0.12, 3.47, 1.19, s.mix(c, s.steel, 0.35),
          0.63, 0, 0, 0, 'glass');
        s.light(4.68 * d, 3.54, door, 0.11, 0.35, 1.19, c, 0.62 + 0.83 * hash(i + j * 81));
        s.part('box', 4.65 * d, 0.58, door, 0.24, 0.91, 1.21, s.steel, 0.41, 0, 0, 0, 'hull');
        s.box(4.67 * d, 2.16, door + 0.61, 0.14, 3.51, 0.089, s.dark);
        s.box(4.61 * d, 2.09, door - 0.41, 0.088, 0.74, 0.071, s.steel, 1.26);
        s.light(4.52 * d, 1.13, door, 0.061, 0.042, 1.13, c, 1.36);
        for (const h of [1.13, 2.93]) s.box(4.68 * d, h, z + (j - 1.5) * 1.27, 0.13, 0.102, 1.25, s.dark);
        s.light(x, 0.01, z + 1.63 * hash(j + i), 0.21, 0.013, 1.91 + 3.55 * hash(i * 27 + j), c, 0.33);
      }
      const y = 8 + hash(i + d * 0.5) * 4;
      s.part('panel', 3.7 * d, y, z, 2.14, 4.44, 0.34, s.steel, 0.55, 0, 0, 0, 'hull');
      s.light(3.7 * d, y, z + 0.18, 1.94, 4.19, 0.049, c, 0.14 + 0.25 * f.high);
      s.light(d * 2.64, y, z + 0.18, 0.049, 4.24, 0.079, c, 1.81);
      for (let k = -1; k < 2; k++) {
        const v = y + k * 1.19;
        if (i % 3 === 0) {
          s.ring(3.7 * d, v, z + 0.26, 0.39, s.hot, 1.78);
          s.beam(3.35 * d, v, z + 0.29, 4.05 * d, v + 0.36, z + 0.29, 0.071, s.hot, 1.84);
        } else if (i % 3 === 1) {
          for (let n = -2; n <= 2; n++) s.light((3.7 + 0.22 * n) * d, v, z + 0.27, 0.116,
            0.16 + 0.79 * f.spectrum[i + n + 4], 0.07, s.hot, 1.4);
        } else {
          for (const side of [-1, 1]) s.beam(3.31 * d, v, z + 0.28, 4.07 * d, v + side * 0.37,
            z + 0.28, 0.077, s.hot, 1.66 + 0.61 * sin(t * 6 - k * 2.1));
        }
      }
    }
    if (i % 3 === 0) for (let j = -4; j <= 4; j++) {
      const h = 5.7 + 0.11 * j * j;
      if (j < 4) s.beam(j, h + 0.23, z, j + 1, 5.93 + 0.11 * (j + 1) ** 2, z, 0.033, s.steel, 0.71, true);
      s.part('tube', j, h, z, 0.36, 0.48, 0.36, s.fill, 1.41, 0, 0, 0, 'lit');
      s.part('piston', j, h + 0.28, z, 0.42, 0.14, 0.42, s.steel, 0.98);
      s.gem(j, h - 0.19, z, 0.14, s.hot, 1.81);
      s.halo(j, h, z + 0.18, 2.46, s.fill, 0.67);
    }
  }
  s.halo(0, 7, -36, 43, s.side, 0.79);
};

/** The luminous pour, sparks and a receding row of suspended smelting crucibles. */
export const foundry: Paint = (s, f, t) => {
  s.grade(-70, -44, 17, 66);
  s.view(6.6 * cos(0.6 * t), 1.59 + sin(t * 0.85), 10.1, 0, -0.06, -2.6, 59 + f.kick * 3.8, 0.092 * sin(t));
  s.sky(s.side, 0.28, 0.21);
  const pourX = (j: number, tip: number) => (j % 2 ? -1 : 1) * (2.18 - 1.76 * sin(tip) - 1.62 * cos(tip));
  const tilt = (j: number) => 0.98 + 0.16 * sin(1.8 * t + j);
  for (let j = 0; j < 6; j++) {
    const z = 0.36 - 6.5 * j;
    const turn = tilt(j);
    const sign = j % 2 ? -1 : 1;
    const tip = turn * sign, x = 2.18 * sign;
    s.part('crucible', x, 3.23, z, 3.52, 3.63, 3.52, s.steel, 0.94, 0, 0, tip, 'hull');
    s.part('drum', x - 1.53 * sin(tip), 3.23 + 1.53 * cos(tip), z, 3.02, 0.074, 3.02, s.side, 1.89, 0, 0, tip, 'lit');
    s.ring(x, 3.23, z, 1.63, s.side, 1.73, half, 0, tip);
    for (const d of [-1, 1]) {
      s.part('piston', x, 3.23, z + 1.64 * d, 0.89, 0.72, 0.89, s.steel, 1.16, half * d);
      s.part('bearing', x, 3.23, z + 1.96 * d, 1.27, 0.32, 1.27, s.steel, 0.84, half);
      s.beam(x, 3.23, z + 1.93 * d, x, 9.53, z + 2.1 * d, 0.23, s.steel, 0.79, true);
      s.part('box', d * 6.5, 1.89, z, 1.41, 13.76, 1.44, s.steel, 0.62, 0, 0, 0, 'hull');
      s.light(d * 5.74, 2, z, 0.16, 8.51, 0.12, s.fill, 1.18);
      s.part('box', d * 4.13, -3.21, z, 3.54, 1.66, 6.38, s.steel, 0.57, 0, 0, 0, 'hull');
      for (let n = 0; n < 4; n++) {
        s.box(d * 4.34, -2.26, z + 3 - n * 1.59, 3.57, 0.17, 0.14, s.steel, 0.52);
        s.part('basalt', d * 5.07, -1.77, z + 3 - n * 1.59, 1.33, 1.4, 1.89, s.fill, 0.36, 0, n, 0, 'stone');
      }
      s.beam(6.5 * d, 7.32, z, 6.5 * d, -1, z - 6.5, 0.28, s.steel, 0.62, true);
      s.part('box', d * 8.22, 2.62, z, 0.34, 14.5, 6.51, s.steel, 0.35, 0, 0, 0, 'hull');
    }
    // Follow the low side of the rotating lip. Ballistic travel accelerates the
    // stream downwards and narrows it before it breaks up over the trough.
    const startX = pourX(j, turn);
    const startY = 3.23 + 1.76 * cos(turn) - 1.62 * sin(turn);
    const stream = s.surface(j, 21, 38, 'molten');
    for (let row = 0; row < 38; row++) {
      const u = row / 37;
      const d = u * (0.18 + 0.82 * u);
      const r = (0.36 + 0.12 * s.hit + 0.048 * sin(u * 28 - 16 * t)) / (1 + u);
      const xx = startX - sign * 0.96 * u;
      const yy = startY - (startY + 3.46) * d;
      for (let i = 0; i < 21; i++) {
        const a = i * TAU / 20;
        const q = r * (1 + 0.12 * sin(a * 3 + u * 29 - 12 * t));
        stream.point(i, row, xx + q * cos(a), yy, z + q * sin(a),
          s.mix(s.side, s.fill, 0.18 + 0.17 * sin(a + d * 4)), 1.62 + f.bass * 0.51);
        stream.flow(i, row, i / 20, 1.8 * u - t * 2.91);
      }
    }
    s.halo(startX, startY, z, 4.12, s.side, 1.19);
    s.halo(startX - sign * 0.96, -2.99, z, 7.64, s.side, 1.31 + s.hit);
  }
  const trough = s.surface(6, 31, 77, 'molten');
  for (let j = 0; j < 77; j++) for (let i = 0; i < 31; i++) {
    const z = 9 - 0.61 * j, x = (i - 15) * 0.16;
    const v = z - t * 1.73;
    trough.point(i, j, x, -3.36 + 0.041 * sin(v * 7 + x), z, s.side, 0.74 + 0.32 * f.bass);
    trough.flow(i, j, x * 0.131 + 0.05 * sin(v), v * 0.126);
  }
  for (let i = 0; i < 360; i++) {
    const a = TAU * hash(i * 33);
    const p = wrap(i * 0.7729 + t * (0.8 + 0.96 * hash(i)));
    const r = p * (1.68 + 4.09 * hash(i + 12));
    const x = r * cos(a) + pourX(0, tilt(0)) - 0.96, z = r * sin(a) + 0.36;
    const y = -3.28 + 4 * p * (1 - p) * (1.11 + 5.28 * hash(i * 17));
    s.beam(x, y, z, x - 0.082 * cos(a), y + 0.32 * (2 * p - 1), z - 0.082 * sin(a), 0.028,
      i % 8 ? s.fill : s.main, 3.4 * (1 - p));
  }
};

/** The orbit follows a spinning suspension bridge connecting two antenna banks. */
export const skybridge: Paint = (s, f, t) => {
  s.grade(78, 165, 23, 114);
  const a = t * 0.4;
  s.view(20 * cos(a), 3.5 * sin(t * 0.86) + 2.51 + 14.1 * pow(cos(a), 6), 20 * sin(a), 0, 0.93, 0, 64 + 4 * f.kick, sin(t * 0.6) * 0.21);
  s.sky(s.fill, 0.57, 0.13, -0.27);
  for (const d of [-1, 1]) {
    tower(s, d + 4, 11.61 * d, -34, 0, 6.58, 42, s.side, t, 29);
    s.part('piston', 11.61 * d, 11.34, 0, 0.58, 6.1, 0.58, s.steel, 1.3);
    for (const side of [-1, 1]) {
      s.part('box', 11.61 * d, 10.46, side * 1.64, 0.74, 4.95, 0.77, s.steel, 0.81, 0, 0, 0, 'hull');
      if (side > 0) s.box(11.61 * d, 12.48, 0, 0.87, 0.42, 4.41, s.steel, 0.94);
      s.light(11.61 * d, 13.04, side * 1.64, 0.51, 0.09, 0.54, s.main, 2.1);
      s.beam(11.61 * d, 12.36, side * 1.64, 8.51 * d, 8, side * 1.64, 0.14, s.steel, 1.16, true);
    }
    s.halo(11.61 * d, 14.5, 0, 5.7, s.hot, 2.21, 4.5, true);
    s.light(0, 0, d * 1.56, 22.93, 0.13, 0.09, s.fill, 2.74);
    for (let j = 0; j < 42; j++) {
      const x = (j - 21) * 0.56;
      const y = 2.86 + x * x * 0.068;
      const z = d * 1.64;
      s.beam(x, y, z, x + 0.56, 2.86 + (x + 0.56) ** 2 * 0.068, z, 0.11, s.main, 2.37);
      s.beam(x, y, z, x, -0.48, z, 0.05, s.side, 0.73 + f.spectrum[j] * 1.17);
      s.part('bolt', x, y, z, 0.17, 0.22, 0.17, s.steel, 0.87, half);
      s.beam(x, -0.19, z, x + 0.56, -1.21, z, 0.091, s.steel, 0.8, true);
      s.beam(x, -1.21, z, x + 0.56, -0.19, z, 0.091, s.steel, 0.8, true);
    }
    for (let i = 0; i < 11; i++) {
      const x = d * (wrap(i * 2.22 + t * 12.9, 24.42) - 12.21);
      s.part('coupe', x, 0.29, d * 0.91, 0.76, 0.56, 1.72, s.steel, 0.92, 0, half * d);
      s.light(x + 0.86 * d, 0.26, d * 0.91, 0.061, 0.093, 0.51, d < 0 ? s.side : s.hot, 2.1);
      s.halo(x, 0.57, d * 0.91, 1.92, s.main, 0.74);
    }
  }
  s.part('box', 0, -0.59, 0, 23, 0.98, 3.15, s.steel, 0.58, 0, 0, 0, 'hull');
  s.light(0, -1.17, 0, 23, 0.06, 3.31, s.main, 0.93);
  for (let i = 0; i < 48; i++) {
    const r = 33 + 14 * hash(i), u = TAU * i / 48;
    tower(s, i, r * cos(u), -35, r * sin(u), 4.86, 19 + 27 * hash(i + 300), i % 3 ? s.fill : s.main, t, 14);
    s.halo(r * cos(u), -15.51, r * sin(u), 21, s.fill, 0.11);
  }
};
