import { abs, bell, cos, ease, half, hash, PI, sin, TAU, wrap, type Paint } from './studio';
import { stars, sun, tower } from './scenery';

/** From a chase camera beside a train, through the electric glow of a midnight city. */
export const nightTrain: Paint = (s, f, t) => {
  s.grade(129, -53, 15, 91);
  s.view(4.85 + 1.6 * sin(0.85 * t), 2.85 + 1.45 * cos(t), 7, 0, 1.6, -2.5, 63 + s.hit * 6, 0.068 * sin(1.3 * t));
  const drift = sin(1.21 * t) * 3.3 - 1;
  const run = t * 40;
  for (let i = 0; i < 7; i++) {
    const z = drift - i * 9.6;
    s.part('panel', 0, 1.65, z, 3.32, 2.95, 9.33, s.steel, 0.83);
    s.box(0, 0.4, z, 3.16, 0.52, 9.41, s.dark, 0.8);
    s.box(0, 2.14, z, 3.38, 1.11, 8.67, s.dark, 0.46);
    s.box(0, 3.25, z, 1.72, 0.34, 4.21, s.steel, 0.32);
    for (const d of [-1, 1]) {
      s.light(d * 1.682, 1.3, z, 0.075, 0.12, 9.15, s.main, 1.84);
      for (let k = -3; k <= 3; k++) {
        s.light(d * 1.695, 2.14, z + k * 1.18, 0.052, 0.81, 0.92, s.fill, 0.36 + 1.19 * hash(i * 7 + k) + 0.46 * f.mid);
      }
    }
  }
  s.part('panel', 0, 1.39, drift + 4.77, 3.32, 2.49, 1.95, s.steel, 0.88, -0.38);
  s.part('panel', 0, 2.13, drift + 5.42, 2.84, 0.92, 0.12, s.dark, 0.6, -0.38);
  for (const d of [-1, 1]) {
    s.light(d, 1.31, drift + 5.94, 0.65, 0.24, 0.14, s.hot, 3.5);
    s.halo(d, 1.31, drift + 6.03, 4.8 + 1.46 * s.hit, s.main, 1.95, 1.85, true);
    s.shaft(d, 1.31, drift + 6.01, d * 2.35, -0.21, drift + 15, 4.7, s.main, 0.61);
    s.box(d * 1.1, 0.07, -29, 0.15, 0.18, 103, s.steel);
    s.light(d * 2, -0.15, -29, 0.081, 0.1, 103, s.side, 1.9);
    for (let i = 0; i < 14; i++) {
      const z = 16 - wrap(i * 7.6 - run, 106.4);
      tower(s, i + d * 19, d * (10.9 + 2.7 * hash(i)), -17, z, 6.5, 20 + 22 * hash(i + d * 45), i % 2 ? s.side : s.fill, t);
      if (i % 2 === 0) {
        s.box(3.7 * d, 3, z, 0.28, 7, 0.31, s.steel);
        s.light(3.7 * d, 4.7, z + 0.2, 0.14, 1.51, 0.092, s.main, 1.92);
        if (d > 0) s.box(0, 6.61, z, 8.6, 0.25, 0.25, s.steel);
      }
    }
  }
  for (let i = 0; i < 80; i++) s.box(0, -0.15, 14 - wrap(i * 1.19 - run, 95.2), 4.4, 0.22, 0.42, s.dark);
  s.halo(-13, 6, -39, 58, s.side, 0.74);
  for (let j = 0; j < 51; j++) {
    const z = 12 - wrap(j * 1.9 - run, 96.9);
    const x = (j % 2 ? 1 : -1) * (2.5 + 4.35 * hash(j));
    s.light(x, -1.04 - 0.76 * hash(j + 46), z, 0.091, 0.078, 1.88, s.side, 2.74);
  }
};

/** Looking straight up an express lift. Offset safety cages turn around an open shaft. */
export const skylift: Paint = (s, f, t) => {
  s.grade(88, -67, 14, 82);
  s.view(1.4 * cos(0.6 * t), 0, 1.5 + sin(0.71 * t), 0, 14, -0.32, 89 + 5 * s.hit, t * 0.23);
  for (let k = 0; k < 8; k++) {
    const a = k * TAU / 8;
    const x = cos(a), z = sin(a);
    s.box(x * 5, 30, z * 5, 0.54, 70, 0.59, s.steel, 0.76, 0, -a);
    s.light(x * 4.65, 30, z * 4.65, 0.068, 70, 0.09, k % 2 ? s.main : s.side, 2.1);
    for (let i = 0; i < 14; i++) {
      const y = wrap(i * 5.35 - t * 16.5, 74.9) - 6;
      const angle = a + PI / 8;
      s.box(5.78 * cos(angle), y, 5.78 * sin(angle), 1.86, 0.65, 4.82, s.steel, 0.55, 0, -angle);
      s.box(7.67 * cos(angle), y - 1.8, 7.67 * sin(angle), 0.32, 4.2, 6.5, s.dark, 0.74, 0, -angle);
      const c = k % 2 ? s.side : s.main;
      const lit = bell((i * 0.6 + k * 0.29 - wrap(t * 1.7, 9.6)) * 1.8);
      s.light(4.84 * cos(angle), y, 4.84 * sin(angle), 0.09, 0.11 + 0.13 * f.bass, 3.9, c, 1.11 + lit * 1.96, 0, -angle);
      for (let j = 0; j < 3; j++) s.light(7.42 * cos(angle), y + 1.12 + j * 1.1, 7.42 * sin(angle),
        0.05, 0.46, 3.94, s.fill, 0.25 + 0.83 * hash(k * 32 + i * 3 + j), 0, -angle);
    }
  }
  s.sphere(0, 52, 0, 5, s.hot, 2.85, true);
  s.halo(0, 40, 0, 42, s.main, 1.25);
};

/** Split the lock just before arrival. The low camera skims a corrugated water surface. */
export const floodgates: Paint = (s, f, t) => {
  s.grade(-58, 143, 18, 100);
  s.view(1.05 * sin(t * 1.3), 1.05 + 0.26 * cos(t * 2.1), 3, 0, 1.85, -10, 79 + 6 * s.hit, 0.052 * sin(1.75 * t));
  const run = t * 22;
  const water = s.surface(0, 48, 84);
  for (let j = 0; j < 84; j++) {
    const z = 4 - j * 0.84 - wrap(run, 0.84);
    const phase = z - run;
    for (let i = 0; i < 48; i++) {
      const x = (i - 23.5) * 0.4;
      const y = 0.069 * sin(phase * 1.29 + 0.89 * x) + 0.051 * sin(3.1 * x + 2 * phase) + 0.048 * cos(2 * abs(x) - z * 2.6);
      water.point(i, j, x, y, z, s.mix(s.fill, s.side, bell(x * 0.32)), 0.69 + 0.16 * f.bass);
    }
  }
  for (let i = 0; i < 7; i++) {
    const z = 9 - wrap(14 * i - run, 98);
    const spread = 0.25 + 7.4 * ease((z + 25) / 19);
    const c = i % 2 ? s.side : s.main;
    for (const d of [-1, 1]) {
      const x = (spread + 4) * d;
      s.box(x, 5.62, z, 8, 11.9, 0.83, s.steel, 0.74);
      s.light(spread * d, 5.4, z + 0.45, 0.11, 11.44, 0.18, c, 3.2);
      for (let k = 0; k < 9; k++) {
        const y = 0.56 + k * 1.27;
        s.box(x, y, z + 0.54, 7.76, 1.19, 0.32, s.dark, 1.28);
        s.light(x - d * 0.9, y, z + 0.75, 5, 0.146, 0.12, c, 1.3 + 0.5 * f.snare, 0, 0, d * -0.18);
      }
      s.box(d * 7.96, 5.6, z, 1.27, 15, 1.75, s.steel, 0.94);
      s.light(d * 7.18, 0.69, z, 0.24, 0.3, 13.95, s.main, 2.6);
      s.halo(spread * d, 1.42, z + 1, 4.32, c, 1.26, 3, true);
    }
    s.box(0, 11.91, z, 18, 1.21, 2.1, s.steel, 0.64);
    s.light(0, 11.17, z, 14.4, 0.13, 0.3, s.hot, 2.35);
  }
  sun(s, 0, 6, -52, 6.7, s.side);
};

/** On the platform looking along a passing train. The windows are individual bays
 * with a moving view of the inner track and hanging hand rails beyond the doors. */
export const subway: Paint = (s, f, t) => {
  s.grade(-55, 93, 17, 67);
  s.view(0.9 * sin(t * 0.73), 2.34, 7.2, 5.8 + sin(t), 2.25, -0.7, 64 + f.kick * 3.7, 0.026 * sin(t * 2.1));
  s.box(0, -0.28, 6, 120, 0.5, 11, s.steel, 0.24);
  s.box(0, 6.42, 0, 120, 0.56, 21, s.dark, 0.8);
  for (let i = 0; i < 17; i++) {
    const x = (i - 5) * 5;
    s.box(x, 5.96, 0.3, 0.66, 0.46, 20, s.steel, 0.6);
    s.light(x, 5.68, 1.41, 3.82, 0.12, 0.39, s.side, 1.85 + f.mid);
    s.light(x, 0.045, 1.75, 4.7, 0.04, 0.19, s.side, 1.44);
    for (let k = 0; k < 4; k++) s.box(x + k * 1.23, 0, 4.2, 0.036, 0.05, 6, s.dark, 0.3);
  }
  const run = t * 23;
  for (let i = 0; i < 11; i++) {
    const x = wrap(8.6 * i - run, 94.6) - 26;
    s.part('panel', x, 2.16, -2, 8.49, 5.09, 4.27, s.steel, 0.98);
    s.light(x, 0.83, 0.171, 8.45, 0.16, 0.12, s.main, 1.64 + f.bass);
    s.light(x, 4.06, 0.17, 8.39, 0.51, 0.09, s.fill, 0.44);
    for (let k = -2; k <= 2; k++) {
      const u = x + k * 1.59;
      s.part('panel', u, 2.85, 0.18, 1.48, 1.67, 0.19, s.dark, 0.59);
      s.light(u, 2.82, 0.287, 1.22, 1.39, 0.03, i % 2 ? s.side : s.fill, 0.53 + hash(k + 6 * i));
      s.box(u + 0.3, 2.78, 0.31, 0.078, 1.56, 0.08, s.dark);
      s.ring(u - 0.2, 3.19, 0.34, 0.124, s.dark, 0.46, 0, 0, 0, true);
      s.box(u - 0.2, 3.47, 0.33, 0.039, 0.37, 0.061, s.dark);
      if (!k) s.box(u, 2.03, 0.39, 0.107, 4.17, 0.089, s.dark);
    }
  }
  for (let i = 0; i < 8; i++) {
    const x = wrap(11.8 * i - t * 0.71, 94.4) - 19.1;
    s.part('panel', x, 3, 3.5, 0.75, 6.1, 0.75, s.steel, 0.66);
    s.light(x, 3.3, 3.884, 0.38, 1.24, 0.05, s.main, 1.24 + s.hit);
  }
};

/** A shuttle suspended above an orbital dry dock. */
export const dryDock: Paint = (s, f, t) => {
  s.grade(103, -59, 16, 89);
  const angle = 0.33 * t;
  s.view(11.8 * cos(angle), 3.8 + 2.61 * sin(t * 0.52), 11.8 * sin(angle), 0, 0, 0, 53 + s.hit * 4, 0.15 * sin(t * 0.4));
  const y = 0.38 * cos(t * 0.91) + 0.13 * f.bass;
  s.part('pike', 0, y, -2, 2.91, 8.7, 2.42, s.steel, 0.96, -half, 0, 0);
  s.part('panel', 0, y + 0.36, -1.11, 1.29, 1.06, 4.75, s.steel, 0.96);
  s.part('sphere', 0, y + 0.92, -1.95, 1.13, 0.87, 2.83, s.side, 0.86, 0.15);
  for (const d of [-1, 1]) {
    s.part('panel', d * 2.46, y, 0.62, 3.91, 0.24, 2.97, s.steel, 0.7, 0, -0.6 * d);
    s.part('panel', d * 2.71, y + 0.82, 2.06, 0.23, 2.27, 1.43, s.steel, 0.79, 0.32, 0, -0.51 * d);
    s.beam(d, y + 0.16, -2.3, d * 4.73, y + 0.16, 0.73, 0.084, s.main, 2.2);
    for (let j = 0; j < 2; j++) {
      const x = d * (0.83 + j * 1.96);
      s.part('drum', x, y, 1.18, 1.32, 4.8, 1.32, s.steel, 0.76, half);
      for (let k = 0; k < 7; k++) s.ring(x, y, 1.95 + 0.26 * k, 0.69, k === 6 ? s.main : s.dark, k === 6 ? 2.17 : 0.87, 0, 0, 0, k !== 6);
      s.ring(x, y, 3.66, 0.56, s.hot, 2.8);
      s.halo(x, y, 3.84, 2.88, s.side, 1.56 + s.hit);
      s.shaft(x, y, 3.74, x, y, 5.3 + f.kick * 2.4, 1.86, s.main, 1.6);
    }
    for (let i = -5; i <= 5; i++) {
      const x = 7.7 * d, z = i * 2.42;
      s.box(x, -3.32, z, 4, 0.64, 2.31, s.steel, 0.46);
      s.light(5.6 * d, -3.1, z, 0.096, 0.25, 2.06, (i + 6) % 2 ? s.fill : s.side, 2);
      s.beam(x, -3.45, z, d * 10, 3, z, 0.52, s.dark, 1.1, true);
      s.light(10.06 * d, 3.07, z, 0.63, 0.1, 0.78, s.main, 1.7);
    }
  }
  for (let i = 0; i < 19; i++) s.box(0, -5.12, i * 1.28 - 11.54, 12.62, 0.48, 1.21, s.steel, 0.18);
  stars(s, 296, t);
  s.halo(0, -3, 0, 22, s.side, 0.26);
};

/** Transmission line at speed. Catenaries sag between the lattice pylons. */
export const pylon: Paint = (s, f, t) => {
  s.grade(-44, 137, 23, 117);
  s.view(1.75 * sin(1.01 * t), 0.51 + 0.93 * cos(0.71 * t), 5, 0, 0, -21, 78 + 8 * s.hit, 0.24 * sin(0.84 * t));
  const run = 46 * t;
  sun(s, -11, 0, -75, 13, s.side);
  s.box(0, -7.26, -48, 200, 0.38, 132, s.dark, 1.47);
  for (let j = 0; j < 7; j++) {
    const z = 23 - wrap(21 * j - run, 147);
    for (const d of [-1, 1]) {
      s.beam(d * 9, -7, z, d * 3, 8, z, 0.38, s.steel, 1.12, true);
      s.beam(d * 10, -7, z, d * 4, 8, z, 0.28, s.steel, 1.05, true);
      for (let i = 0; i < 12; i++) {
        const x = (i % 2 ? 10 : 9) - 0.5 * i, y = -7 + 1.25 * i;
        s.beam(d * x, y, z, d * (x + (i % 2 ? -1.5 : 0.5)), y + 1.25, z, 0.115, s.hot, 0.72, true);
      }
      for (let i = 0; i < 3; i++) {
        const y = 4.9 + 1.54 * i;
        s.box(d * 3.32, y, z, 6.94, 0.25, 0.39, s.steel, 1.26);
        s.light(d * 3.32, y + 0.15, z + 0.24, 6.94, 0.058, 0.077, s.main, 1.76 + f.bass);
        const x = d * (1.17 + 2.34 * i);
        for (let k = 0; k < 12; k++) s.beam(x, y - 1.2 * sin(k * PI / 12), z - k * 1.75,
          x, y - 1.2 * sin((k + 1) * PI / 12), z - (k + 1) * 1.75, 0.053, i % 2 ? s.side : s.main, 1.5);
        s.halo(x, y, z + 0.3, 2.46, s.hot, 1.48, 2.51, true);
      }
      for (let i = 0; i < 10; i++) {
        const x = 18 + 34 * hash(10 * j + i);
        s.part('pike', x * d, -6.96, z - 2.1 * i, 15, 6 + 39 * hash(j * 20 + i + 15), 14, s.fill, 0.28, 0, i);
      }
    }
  }
  for (let k = 0; k < 90; k++) {
    const z = 8 - wrap(122 * hash(k) - run, 122);
    const h = 2.6 + 4.8 * hash(k * 393);
    const x = (k % 2 ? 1 : -1) * (10.5 + 5.62 * hash(k + 101));
    s.box(x, -7 + h * 0.5, z, 0.56, h, 0.61, s.steel, 0.74);
    s.light(x, -7 + h, z, 0.57, 0.22, 0.63, k % 3 ? s.side : s.main, 2.76);
    s.light((hash(k + 738) - 0.5) * 20, -6.89, z, 0.12, 0.12, 4, s.side, 1.28 + f.kick);
  }
};

/** Two stacked levels, opposing headlights and falling rain. */
export const turnpike: Paint = (s, f, t) => {
  s.grade(107, -73, 20, 96);
  s.view(0.82 * cos(t * 0.84), 1.08 + 0.22 * sin(t), 6, 1.7 * sin(t * 0.7), 1.35, -20, 80 + s.hit * 6, 0.057 * cos(t * 0.95));
  s.box(0, -0.3, -37, 29, 0.55, 107, s.steel, 0.21);
  for (let i = -2; i <= 2; i++) {
    s.light(i * 5.21 - 2.61, 0.004, -37, 0.086, 0.05, 107, i > 0 ? s.fill : s.side, 1.48);
    for (let j = 0; j < 4; j++) {
      if (!i) continue;
      const z = 12 - wrap(j * 27 - (i < 0 ? 58 : 13) * t - i * 13, 108);
      const x = i * 5.21 + 0.3 * cos(t * 0.95 + i + j);
      const c = i < 0 ? s.side : s.fill;
      s.part('panel', x, 0.7, z, 2.68, 1.06, 4.96, s.steel, 0.53);
      s.part('panel', x, 1.24, z - 0.09, 2.36, 0.71, 2.87, s.dark, 0.64);
      for (const d of [-1, 1]) {
        s.light(x + d * 0.84, 0.87, z + 2.5, 0.71, 0.19, 0.08, c, 3.3);
        s.halo(x + d * 0.84, 0.87, z + 2.63, 4.67, c, 1.38, 1.16, true);
        s.light(x + d * 0.84, 0.021, z + 4.6, 0.29, 0.014, 3.98, c, 0.33 + f.kick * 0.31);
        s.part('drum', x + d * 1.28, 0.49, z + 1.46, 0.92, 0.22, 0.92, s.dark, 0.52, 0, 0, half);
        s.part('drum', x + d * 1.28, 0.49, z - 1.46, 0.92, 0.22, 0.92, s.dark, 0.52, 0, 0, half);
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    const z = 9 - wrap(12 * i - 39 * t, 108);
    s.box(0, 7.8, z, 29, 1.42, 4.4, s.steel, 0.44);
    for (const d of [-1, 1]) {
      s.box(d * 12.7, 3.5, z, 1.26, 7.41, 2.95, s.steel, 0.82);
      s.light(d * 6.38, 6.93, z, 11.6, 0.17, 0.3, i % 2 ? s.main : s.side, 2.1);
      s.halo(d * 6.37, 6.75, z + 0.41, 9.24, s.side, 0.56, 2.47);
      tower(s, i, 22.46 * d, -6, z, 8.1, 12 + 26 * hash(i + d * 24), s.side, t);
    }
  }
  for (let i = 0; i < 423; i++) {
    const x = (hash(i + 101) - 0.5) * 38;
    const y = wrap(hash(i + 302) * 12 - t * 11, 12);
    const z = 6 - wrap(hash(i + 710) * 59 - t * 38, 59);
    s.beam(x, y, z, x + 0.04, y + 0.29, z - 0.9, 0.014, s.steel, 0.51 + 0.35 * f.high);
  }
  s.halo(0, 3.6, -49, 43, s.main, 0.51);
};
