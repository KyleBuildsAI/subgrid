import { abs, bell, cos, ease, half, hash, PI, sin, TAU, wrap, type Paint } from './studio';
import { stars, sun, tower } from './scenery';
import { body } from './worlds';

/** A continuous pursuit shot. Keep the contact wire over the pickup and all
 * near posts outside the camera rail, even on the fastest part of the swing. */
export const nightTrain: Paint = (s, f, t) => {
  s.grade(132, -32, 13, 93);
  const drift = 1.85 * sin(1.21 * t) - 2;
  const run = t * 40;
  s.view(4.13 + 1.56 * sin(0.85 * t), 2.47 + 1.01 * cos(t), 12, 0, 1.56, drift + 3,
    55 + s.hit * 5, 0.055 * sin(1.3 * t));
  s.sky(s.side, 0.39, -0.14, t * 0.012);
  const cab = drift + 1.31;
  s.part('cab', 0, 1.77, cab, 3.42, 2.77, 12, s.steel, 1.08, 0, 0, 0, 'hull');
  s.part('windscreen', 0, 1.77, cab, 3.42, 2.77, 12, s.steel, 0.92, 0, 0, 0, 'glass');
  for (let i = 1; i < 7; i++) {
    const z = drift - i * 9.6;
    s.part('panel', 0, 1.77, z, 3.32, 2.81, 9.38, s.steel, 0.78, 0, 0, 0, 'hull');
    s.part('panel', 0, 1.68, z + 4.8, 2.84, 2.39, 0.54, s.dark, 0.82);
  }
  for (let i = 0; i < 7; i++) {
    const z = drift - i * 9.6;
    s.part('panel', 0, 0.44, z, 3.06, 0.56, 9.29, s.dark, 1.11);
    s.part('panel', 0, 3.24, z - 1.74, 1.72, 0.31, 4.21, s.steel, 0.59, 0, 0, 0, 'hull');
    for (const d of [-1, 1]) {
      for (const end of [-1, 1]) {
        const bogie = z + end * 2.8;
        s.box(d * 1.44, 0.55, bogie, 0.24, 0.38, 2.52, s.steel, 0.33);
        for (const wheel of [-1, 1]) {
          s.part('drum', d * 1.17, 0.54, bogie + wheel * 0.71, 0.82, 0.43, 0.82, s.dark, 0.74, 0, 0, half);
          s.part('bolt', d * 1.56, 0.45, bogie + wheel * 0.71, 0.29, 0.14, 0.29, s.steel, 0.8, 0, 0, half);
        }
      }
      const strip = i === 0 ? z - 1.65 : z;
      const length = i === 0 ? 5.97 : 8.93;
      s.box(d * 1.67, 2.16, strip, 0.068, 1.07, length, s.dark, 0.65);
      s.light(d * (i === 0 ? 1.755 : 1.67), 1.3, strip, 0.052, 0.083, length, s.main, 2.23);
      for (let k = 0; k < (i === 0 ? 5 : 7); k++) {
        const pane = z - 3.74 + k * 1.21;
        s.part('panel', d * 1.719, 2.16, pane, 0.042, 0.78, 0.99, s.fill,
          0.36 + 0.77 * hash(i * 7 + k) + 0.39 * f.mid, 0, 0, 0, 'lit');
        s.box(d * 1.75, 2.31, pane, 0.03, 0.046, 1.02, s.dark);
      }
    }
    if (i % 2 === 0) {
      for (const d of [-1, 1]) {
        s.beam(d * 0.54, 3.38, z - 2.4, d * 0.44, 4.32, z - 0.7, 0.079, s.steel, 0.93, true);
        s.beam(d * 0.44, 4.32, z - 0.7, d * 0.24, 5.24, z - 2.2, 0.069, s.steel, 1.2, true);
      }
      s.box(0, 5.24, z - 2.2, 1.77, 0.075, 0.21, s.steel);
      s.halo(0, 5.22, z - 2.12, 1.43, s.side, 0.42 + f.snare, 0.8, true);
    }
  }
  s.box(0, 5.3, -31, 0.038, 0.045, 101, s.steel);
  s.part('panel', 0, 1.12, cab + 5.98, 1.29, 0.44, 0.27, s.dark, 0.68);
  s.light(0, 1.12, cab + 6.13, 0.58, 0.038, 0.04, s.hot, 1.7);
  for (const d of [-1, 1]) {
    const h = cab + 5.68;
    s.part('panel', d * 0.76, 1.58, h, 0.65, 0.32, 0.25, s.dark, 1.16, -0.48, d * 0.61, 0.22 * d);
    s.light(d * 0.81, 1.6, h + 0.13, 0.58, 0.081, 0.11, s.hot, 3.35, -0.48, d * 0.61, 0.22 * d);
    s.halo(d * 0.81, 1.6, h + 0.21, 5.3 + 1.32 * s.hit, s.main, 2.5, 1.91, true);
    s.shaft(d * 0.8, 1.57, h + 0.24, d * 2.35, -0.21, h + 9, 4.2, s.steel, 0.48);
    let px = 0, py = 0, pz = 0;
    for (let k = 0; k <= 16; k++) {
      const m = k / 16, q = m * m;
      const x = d * 1.74 * (1 - 0.48 * q), y = 1.32 + 0.275 * q, z = cab + 5.62 * m;
      if (k) s.beam(px, py, pz, x, y, z, 0.063, s.main, 2.2);
      px = x; py = y; pz = z;
    }
    s.box(d * 1.17, 0.07, -29, 0.15, 0.18, 103, s.steel);
    s.light(d * 2, -0.15, -29, 0.081, 0.1, 103, s.side, 1.9);
    for (let i = 0; i < 14; i++) {
      const z = 16 - wrap(i * 7.6 - run, 106.4);
      tower(s, i + d * 19, d * (12.2 + 2.7 * hash(i)), -17, z, 6.5, 20 + 22 * hash(i + d * 45), i % 2 ? s.side : s.fill, t);
      if (i % 2 === 0) {
        const x = 7.25 * d;
        s.box(x, 2.47, z, 0.26, 9.72, 0.44, s.steel);
        s.beam(x, 4.26, z, x * 0.64, 6.61, z, 0.16, s.steel, 0.91, true);
        s.light(x, 4.67, z + 0.25, 0.13, 1.51, 0.092, s.main, 1.92);
        if (d > 0) {
          s.part('box', 0, 6.61, z, 14.6, 0.37, 0.71, s.steel, 0.77, 0, 0, 0, 'hull');
          s.box(0, 5.93, z, 0.083, 1.26, 0.08, s.steel);
        }
      }
    }
  }
  s.part('box', 0, -0.49, -29, 5.7, 0.36, 102, s.steel, 0.29, 0, 0, 0, 'hull');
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
    // Twin guide cables flank the running rail. Opposite cages move at different speeds.
    s.box(x * 5, 30, z * 5, 0.54, 70, 0.59, s.steel, 0.76, 0, -a);
    for (const d of [-1, 1]) {
      s.part('tube', x * 4.72 + z * 0.43 * d, 30, z * 4.72 - x * 0.43 * d,
        0.079, 70, 0.079, s.steel, 0.83);
    }
    if (k % 3 === 0) {
      const y = wrap(k * 17 - t * (26.4 - k), 72) - 7;
      s.part('panel', x * 4.14, y, z * 4.14, 0.77, 7.9, 2.53, s.steel, 0.83, 0, -a, 0, 'hull');
      for (const end of [-1, 1]) {
        s.light(x * 3.74, y + 3.5 * end, z * 3.74, 0.087, 0.16, 2.04, s.hot, 2, 0, -a);
        s.halo(x * 3.67, y + 3.51 * end, z * 3.67, 2.3, s.main, 0.96);
      }
    }
    s.light(x * 4.65, 30, z * 4.65, 0.068, 70, 0.09, k % 2 ? s.main : s.side, 2.1);
    for (let i = 0; i < 14; i++) {
      const y = wrap(i * 5.35 - t * 16.5, 74.9) - 6;
      const angle = a + PI / 8;
      s.part('box', 5.78 * cos(angle), y, 5.78 * sin(angle), 1.86, 0.65, 4.82, s.steel, 0.64, 0, -angle, 0, 'hull');
      s.part('box', 7.67 * cos(angle), y + 2.63, 7.67 * sin(angle), 0.32, 5.33, 6.5, s.steel, 0.28, 0, -angle, 0, 'hull');
      const u = i % 2 ? 1 : -1;
      s.beam(5.37 * x, y + 0.25, 5.37 * z, 6.5 * cos(angle), y + 4.91, 6.5 * sin(angle), 0.13, s.steel, 0.82, true);
      s.part('bolt', x * 4.78 + u * 0.25, y, z * 4.78, 0.29, 0.22, 0.29, s.steel, 0.96);
      const c = k % 2 ? s.side : s.main;
      const lit = bell((i * 0.6 + k * 0.29 - wrap(t * 1.7, 9.6)) * 1.8);
      s.light(4.84 * cos(angle), y, 4.84 * sin(angle), 0.09, 0.11 + 0.13 * f.bass, 3.9, c, 1.11 + lit * 1.96, 0, -angle);
      for (let j = 0; j < 3; j++) s.light(7.42 * cos(angle), y + 1.12 + j * 1.1, 7.42 * sin(angle),
        0.05, 0.46, 3.94, s.fill, 0.25 + 0.83 * hash(k * 32 + i * 3 + j), 0, -angle);
    }
  }
  for (let j = 0; j < 4; j++) {
    const y = wrap(18.725 * j - t * 16.5, 74.9) - 6;
    s.ring(0, y, 0, 4.49, s.steel, 0.61, half, 0, 0, true);
    s.ring(0, y - 0.24, 0, 4.21, s.side, 1.6 + s.hit, half);
  }
  s.sphere(0, 52, 0, 5, s.hot, 2.85, true);
  s.halo(0, 40, 0, 42, s.main, 1.25);
};

/** Split the lock just before arrival. The low camera skims a corrugated water surface. */
export const floodgates: Paint = (s, f, t) => {
  s.grade(-58, 143, 18, 100);
  s.view(1.05 * sin(t * 1.3), 1.05 + 0.26 * cos(t * 2.1), 3, 0, 1.85, -10, 79 + 6 * s.hit, 0.052 * sin(1.75 * t));
  const run = t * 22;
  s.sky(s.side, 0.56, 0.12);
  const water = s.surface(0, 48, 84, 'water');
  for (let j = 0; j < 84; j++) {
    const z = 4 - j * 0.84 + wrap(run, 0.84);
    const phase = z - run;
    for (let i = 0; i < 48; i++) {
      const x = (i - 23.5) * 0.4;
      const y = 0.069 * sin(phase * 1.29 + 0.89 * x) + 0.051 * sin(3.1 * x + 2 * phase) + 0.048 * cos(2 * abs(x) - z * 2.6);
      const bands = bell((abs(x) - 5.8) * 1.4) + 0.44 * bell(x * 0.55);
      water.point(i, j, x, y, z, s.mix(s.steel, s.main, bands * 0.75), 0.24 + 0.57 * bands + 0.12 * f.bass);
      water.flow(i, j, x * 0.17, phase * 0.107);
    }
  }
  for (let i = 0; i < 7; i++) {
    const z = 9 - wrap(14 * i - run, 98);
    const spread = 0.25 + 7.4 * ease((z + 25) / 19);
    const c = i % 2 ? s.side : s.main;
    for (const d of [-1, 1]) {
      const x = (spread + 4) * d;
      s.part('box', x, 5.62, z, 8, 11.9, 0.83, s.steel, 0.74, 0, 0, 0, 'hull');
      s.part('piston', d * (spread + 0.36), 5.4, z + 0.75, 0.55, 11.67, 0.55, s.steel, 0.96);
      for (const y of [2.41, 8.66]) {
        s.part('piston', d * (spread + 4.61), y, z + 0.98, 0.49, 4.63, 0.49, s.steel, 1.12, 0, 0, half * d);
        s.part('drum', d * (spread + 1.91), y, z + 0.98, 0.22, 2.44, 0.22, s.steel, 1.48, 0, 0, half);
      }
      for (let n = 0; n < 17; n++) {
        const u = wrap(hash(i * 89 + n) + t * 1.8);
        const spray = bell((z + 12) * 0.085);
        s.gem(d * (spread - 1.47 * u), 0.08 + 4 * u * (1 - u) * (0.23 + 1.41 * hash(n)) * spray,
          z + 0.39 + 2.73 * hash(n * 831) * u, 0.019 + 0.039 * (1 - u), s.steel, 0.32 + 1.9 * spray);
      }
      s.light(spread * d, 5.4, z + 0.45, 0.11, 11.44, 0.18, c, 3.2);
      for (let k = 0; k < 9; k++) {
        const y = 0.56 + k * 1.27;
        s.part('panel', x, y, z + 0.54, 7.76, 1.19, 0.32, s.steel, 0.44, 0, 0, 0, 'hull');
        s.light(x - d * 0.9, y, z + 0.75, 5, 0.146, 0.12, c, 1.3 + 0.5 * f.snare, 0, 0, d * -0.18);
      }
      s.box(d * 7.96, 5.6, z, 1.27, 15, 1.75, s.steel, 0.94);
      s.light(d * 7.18, 0.69, z, 0.24, 0.3, 13.95, s.main, 2.6);
      s.halo(spread * d, 1.42, z + 1, 4.32, c, 1.26, 3, true);
    }
    s.part('box', 0, 11.91, z, 18, 1.21, 2.1, s.steel, 0.74, 0, 0, 0, 'hull');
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
  for (const z of [1.37, 1.58, 2.04]) s.box(0, 0.024, z, 110, 0.049, 0.052, s.steel, 0.89);
  for (let i = 0; i < 9; i++) {
    s.part('tube', 0, 5.91, i * 0.45 - 2.3, 0.11, 106, 0.11, s.steel, 0.62, 0, 0, half);
  }
  s.box(0, 6.42, 0, 120, 0.56, 21, s.dark, 0.8);
  for (let i = 0; i < 17; i++) {
    const x = (i - 5) * 5;
    s.box(x, 5.96, 0.3, 0.66, 0.46, 20, s.steel, 0.6);
    s.light(x, 5.68, 1.41, 3.82, 0.12, 0.39, s.steel, 1.85 + f.mid);
    s.part('box', x, 5.44, 1.34, 3.42, 0.68, 0.26, s.steel, 0.26, 0, 0, 0, 'board');
    s.halo(x, 5.5, 1.7, 5.6, s.side, 0.39 + f.high * 0.36, 1.23);
    for (let n = 0; n < 12; n++) {
      s.box(x + 0.4 * n - 2.2, 0.03, 1.17, 0.23, 0.082, 0.37, s.fill, 0.78, 0, 0.4);
    }
    s.light(x, 0.045, 1.75, 4.7, 0.04, 0.19, s.side, 1.44);
    for (let k = 0; k < 4; k++) s.box(x + k * 1.23, 0, 4.2, 0.036, 0.05, 6, s.dark, 0.3);
  }
  const run = t * 23;
  for (let i = 0; i < 11; i++) {
    const x = wrap(8.6 * i - run, 94.6) - 26;
    s.part('panel', x, 2.16, -2, 8.49, 5.09, 4.27, s.steel, 0.86, 0, 0, 0, 'hull');
    for (const d of [-1, 1]) {
      s.box(x + d * 0.81, 2.25, 0.24, 0.06, 4.16, 0.082, s.dark);
      s.part('panel', x + d * 0.24, 1.76, 0.32, 0.096, 0.55, 0.072, s.steel, 1.28);
      for (let r = 0; r < 4; r++) s.box(x + d * 2.41, 1.17 + 0.123 * r, 0.192, 2.86, 0.043, 0.06, s.steel, 0.91);
    }
    s.box(x + 4.22, 2.08, 0.094, 0.15, 4.11, 0.24, s.dark);
    s.light(x, 0.83, 0.171, 8.45, 0.16, 0.12, s.main, 1.64 + f.bass);
    s.light(x, 4.06, 0.17, 8.39, 0.51, 0.09, s.fill, 0.44);
    for (let k = -2; k <= 2; k++) {
      const u = x + k * 1.59;
      s.part('panel', u, 2.85, 0.18, 1.48, 1.67, 0.19, s.dark, 0.59);
      const c = i % 2 ? s.side : s.fill;
      const value = 0.34 + hash(k + 6 * i);
      s.light(u, 2.82, 0.287, 1.22, 1.39, 0.03, c, value);
      s.light(u, 3.39, 0.305, 1.22, 0.13, 0.034, s.white, value * 1.73);
      s.box(u, 2.28, 0.306, 1.22, 0.24, 0.05, s.steel, 0.49);
      s.halo(u, 0.14, 1.67, 2.46, c, value * 0.51, 1.2);
      s.light(u, 0, 3.95, 0.69, 0.011, 4.69, c, value * 0.18);
      s.box(u + 0.3, 2.78, 0.31, 0.078, 1.56, 0.08, s.dark);
      s.ring(u - 0.2, 3.19, 0.34, 0.124, s.dark, 0.46, 0, 0, 0, true);
      s.box(u - 0.2, 3.47, 0.33, 0.039, 0.37, 0.061, s.dark);
      if (!k) s.box(u, 2.03, 0.39, 0.107, 4.17, 0.089, s.dark);
    }
  }
  for (let i = 0; i < 8; i++) {
    const x = wrap(11.8 * i - t * 0.71, 94.4) - 19.1;
    s.part('panel', x, 3, 3.5, 0.68, 6.1, 0.76, s.steel, 0.54, 0, 0, 0, 'hull');
    for (const y of [0.22, 5.82]) s.part('panel', x, y, 3.5, 1.08, 0.42, 1.04, s.dark, 0.68);
    s.part('panel', x, 3.19, 3.91, 0.58, 1.67, 0.12, s.dark, 0.91);
    for (let r = 0; r < 6; r++) s.light(x, 2.69 + r * 0.18, 3.98, 0.36, 0.09, 0.05,
      r === 5 ? s.hot : s.main, 0.4 + 1.28 * f.spectrum[r * 12]);
    s.light(x, 4.67, 3.91, 0.63, 0.14, 0.05, s.main, 1.12 + s.hit);
  }
};

/** Orbital service bay. The pylons and their arc lights move independently
 * of the hull. The camera stays above the highest service arm throughout its orbit. */
export const dryDock: Paint = (s, f, t) => {
  s.grade(119, -26, 18, 103);
  const angle = 0.41 * t + 0.34;
  s.view(11.9 * cos(angle), 4.65 + 1.69 * sin(t * 0.72), 11.9 * sin(angle), 0, -0.21, -0.34,
    45 + s.hit * 4, 0.115 * sin(t * 0.4));
  s.sky(s.side, 0.47, 0.36, -0.075, 0.42);
  const y = 0.32 * cos(t * 0.91) + 0.13 * f.bass;
  // Compound canopy, faceted windscreen surround and a ventral spine.
  s.part('hull', 0, y, -0.82, 3.51, 2.48, 9.63, s.steel, 1.14, 0, PI, 0, 'hull');
  s.part('hull', 0, y - 0.58, -0.47, 2.93, 1.67, 8.38, s.dark, 1.23, 0, PI);
  s.part('sphere', 0, y + 1.19, -2.27, 1.57, 1.26, 3.44, s.steel, 0.93, -0.19);
  s.part('sphere', 0, y + 1.29, -2.34, 1.48, 1.22, 3.19, s.mix(s.dark, s.side, 0.24), 0.93, -0.19);
  s.part('tyre', 0, y + 1.326, -2.35, 0.733, 1.62, 0.43, s.steel, 0.86, half - 0.19);
  s.part('panel', 0, y + 1.11, 1.68, 1.58, 0.44, 3.32, s.steel, 0.74, 0, 0, 0, 'board');
  for (let k = 0; k < 12; k++) {
    s.box(0, y + 1.32, 0.41 + 0.207 * k, 1.12, 0.18, 0.12, s.steel, 0.74, 0.38);
  }
  for (const d of [-1, 1]) {
    s.part(d < 0 ? 'wingPort' : 'wingStarboard', d * 2.85, y, -0.37, 4.38, 1.93, 5.64,
      s.steel, 1.28, 0, 0, 0, 'hull');
    s.part('hull', d * 4.83, y + 0.29, 2.11, 0.51, 0.69, 2.63, s.steel, 1.12, 0, PI);
    s.light(d * 4.81, y + 0.56, 2.04, 0.11, 0.065, 1.4, s.main, 2.4);
    s.gem(d * 5.06, y + 0.43, 2.76, 0.084, s.hot, 3.1);
    s.halo(d * 5.06, y + 0.43, 2.76, 2.1, s.main, 1.29 + f.high, 1.29, true);
    s.beam(d * 1.03, y + 0.45, -3.06, d * 0.39, y + 0.07, -5.58, 0.056, s.main, 1.78);
    s.beam(d * 1.39, y + 0.26, -2.15, d * 4.77, y + 0.4, 1.93, 0.051, s.main, 2.46);
    for (let j = 0; j < 2; j++) {
      const x = d * (1.54 + j * 1.67);
      const z = 2.66 - j * 0.62, r = 1.49 - 0.46 * j;
      s.part('hull', x, y, z - 1.28, r * 1.4, r * 1.4, 5.7 - j, s.steel, 0.98, 0, PI, 0, 'hull');
      s.part('nozzle', x, y, z + 1.02, r, 2.07, r, s.steel, 1.02, half);
      s.part('bearing', x, y, z + 0.048, r * 1.17, 0.53, r * 1.17, s.steel, 0.93, half);
      for (let k = 0; k < 3; k++) s.ring(x, y, z + 0.29 + k * 0.19, r * 0.508, s.side, 2.2);
      s.part('drum', x, y, z + 1.79, 0.76 * r, 0.25, 0.76 * r, s.hot, 3.06, half, 0, 0, 'lit');
      s.ring(x, y, z + 2.03, r * 0.48, s.main, 2.62);
      s.halo(x, y, z + 2.15, 2.96, s.side, 1.39 + s.hit);
      s.shaft(x, y, z + 1.98, x, y, z + 3.7 + f.kick * 2.4, 1.37 * r, s.main, 1.51);
      if (j === 0) {
        const lean = 0.38;
        const rise = 2.22;
        const length = 2.38;
        const cx = x + 0.5 * d * rise * sin(lean);
        const cy = y + 0.44 + 0.5 * rise * cos(lean);
        s.part('stabilizer', cx, cy, 2.01, 0.27, rise, length, s.steel, 1.16, 0, 0, -lean * d, 'hull');
        const tip = cx * 2 - x, top = cy * 2 - y - 0.44;
        s.beam(tip, top, 2.01 + 0.32 * length, tip, top, 2.01 + 0.58 * length, 0.061, s.main, 1.86);
        s.gem(tip, top, 2.01 + 0.58 * length, 0.052, s.hot, 2 + f.high);
      }
    }
    for (let i = -6; i <= 6; i++) {
      const x = 7.7 * d, z = i * 2.42;
      s.part('box', x, -3.32, z, 4, 0.64, 2.36, s.steel, 0.66, 0, 0, 0, 'hull');
      s.light(5.6 * d, -3.1, z, 0.096, 0.25, 2.06, (i + 6) % 2 ? s.fill : s.side, 2);
      s.beam(x, -3.45, z, d * 9.7, 0.32, z, 0.52, s.steel, 0.84, true);
      s.beam(x, -3.45, z + 1.19, d * 9.7, 0.32, z, 0.21, s.dark, 1.04, true);
      s.light(9.68 * d, 0.31, z, 0.63, 0.1, 0.78, s.main, 1.7);
      if (i % 4 === 0) {
        const arm = 6.11 + 0.67 * sin(t + i + d);
        s.beam(d * 8.8, -2.22, z, d * 7.73, 1.24, z, 0.37, s.steel, 0.97, true);
        s.beam(d * 7.73, 1.24, z, d * arm, 0.66, z + 0.71, 0.29, s.steel, 0.87, true);
        s.part('piston', d * 7.73, 1.24, z, 0.86, 0.65, 0.86, s.steel, 1.06, half);
        s.gem(d * arm, 0.66, z + 0.71, 0.17, s.hot, 2.45);
        s.shaft(d * arm, 0.66, z + 0.71, d * 3.81, -2.67, z - 1.31, 3.19, s.side, 0.64);
      }
    }
  }
  for (let i = 0; i < 23; i++) {
    const z = i * 1.28 - 13.74;
    s.part('box', 0, -5.12, z, 12.62, 0.48, 1.21, s.steel, 0.42, 0, 0, 0, 'hull');
    s.light(0, -4.88, z, 1.96, 0.061, 0.31, s.side, 0.43 + 0.65 * bell(sin(i * 0.3 + t) * 4));
  }
  stars(s, 396, t, 1.56);
  body(s, 0, 'ocean', 20, 4, -45, 17, s.side, s.fill, t, 1.22);
  s.halo(0, -3, 0, 22, s.side, 0.26);
};

/** Transmission line at speed. Catenaries sag between the lattice pylons. */
export const pylon: Paint = (s, f, t) => {
  s.grade(-44, 137, 23, 117);
  s.view(1.75 * sin(1.01 * t), 0.51 + 0.93 * cos(0.71 * t), 5, 0, 0, -21, 78 + 8 * s.hit, 0.24 * sin(0.84 * t));
  s.sky(s.fill, 0.65, -0.11, 0.27);
  const run = 46 * t;
  sun(s, -11, 0, -75, 13, s.side);
  const dust = s.surface(0, 49, 83, 'rockface');
  for (let j = 0; j < 83; j++) {
    const z = 13 - j * 1.6 + wrap(run, 1.6), v = z - run;
    for (let i = 0; i < 49; i++) {
      const x = (i - 24) * 1.62;
      const y = -7.33 + 0.17 * sin(x + v * 0.7) + 0.09 * sin(1.91 * x - v);
      dust.point(i, j, x, y, z, s.mix(s.steel, s.fill, 0.62), 0.42);
      dust.flow(i, j, x * 0.052, v * 0.073);
    }
  }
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
        s.part('piston', x, y - 0.42, z, 0.4, 0.68, 0.4, s.steel, 0.81);
        s.beam(d * 3.77, y - 1.12, z, d * 6.6, y, z, 0.07, s.steel, 1.05, true);
        for (let k = 0; k < 12; k++) s.beam(x, y - 0.76 - 1.2 * sin(k * PI / 12), z - k * 1.75,
          x, y - 0.76 - 1.2 * sin((k + 1) * PI / 12), z - (k + 1) * 1.75, 0.053, i % 2 ? s.side : s.main, 1.5);
        s.halo(x, y, z + 0.3, 2.46, s.hot, 1.48, 2.51, true);
      }
      for (let i = 0; i < 10; i++) {
        const x = 18 + 34 * hash(10 * j + i);
        const h = 4 + 9 * hash(j * 20 + i + 15) + 0.31 * x;
        s.part('basalt', x * d, -8 + 0.38 * h, z - 2.1 * i, 16, h, 15,
          s.mix(s.steel, s.fill, 0.55), 0.59, 0.04, i, d * -0.14, 'stone');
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
  s.sky(s.main, 0.21, -0.09);
  s.box(0, -0.3, -37, 29, 0.55, 107, s.steel, 0.21);
  const road = s.surface(0, 49, 97, 'water');
  for (let j = 0; j < 97; j++) {
    const z = 11 - j + wrap(t * 39);
    for (let k = 0; k < 49; k++) {
      const x = (k - 24) * 0.61;
      const spill = 0.39 * Math.pow(abs(sin(x * PI / 5.21)), 19);
      road.point(k, j, x, -0.011, z, s.mix(s.steel, x < 0 ? s.side : s.fill, 0.8), 0.096 + spill);
      road.flow(k, j, x * 0.22, (z - t * 39) * 0.19);
    }
  }
  for (let k = 0; k < 31; k++) {
    const z = 11 - wrap(k * 3.16 - t * 39, 97.96);
    for (const d of [-1, 1]) s.light(d * 2.22, 0.018, z, 0.091, 0.013, 0.93, s.steel, 0.93);
  }
  for (let i = -2; i <= 2; i++) {
    s.light(i * 5.21 - 2.61, 0.004, -37, 0.086, 0.05, 107, i > 0 ? s.fill : s.side, 1.48);
    for (let j = 0; j < 4; j++) {
      if (!i) continue;
      const z = 12 - wrap(j * 27 - (i < 0 ? 58 : 13) * t - i * 13, 108);
      const x = i * 5.21 + 0.3 * cos(t * 0.95 + i + j);
      const c = i < 0 ? s.side : s.fill;
      const facing = i < 0 ? 0 : PI;
      s.part('coupe', x, 0.91, z, 2.71, 1.42, 5.09, s.mix(s.steel, c, 0.48), 0.81, 0, facing);
      s.part('sphere', x, 1.28, z - 0.14, 2.26, 1.1, 2.83, s.dark, 1.24);
      s.part('panel', x, 0.38, z + 2.33, 2.45, 0.24, 0.38, s.dark, 0.91);
      s.part('panel', x, 0.61, z + 2.54, 1.91, 0.32, 0.18, s.dark, 0.91, 0, 0, 0, 'hull');
      if (i > 0) {
        s.light(x, 1.03, z + 2.58, 2.13, 0.058, 0.049, c, 1.46 + f.bass);
        s.box(x, 1.36, z + 2.03, 2.32, 0.098, 0.39, s.dark);
      }
      for (const d of [-1, 1]) {
        s.light(x + d * 0.84, 0.87, z + 2.56, 0.71, 0.12, 0.08, c, 3.3, 0, 0, 0.19 * d);
        if (i > 0) s.box(x + d * 0.82, 1.19, z + 2.01, 0.072, 0.35, 0.21, s.steel, 0.51);
        else s.shaft(x + d * 0.84, 0.87, z + 2.56, x + d, 0, z + 7.3, 1.77, c, 0.49);
        for (const wheel of [-1, 1]) s.part('bolt', x + 1.391 * d, 0.49, z + 1.46 * wheel, 0.56, 0.14, 0.56, s.steel, 0.74, 0, 0, half);
        s.halo(x + d * 0.84, 0.87, z + 2.63, 4.67, c, 1.38, 1.16, true);
        s.light(x + d * 0.84, 0.021, z + 4.6, 0.29, 0.014, 3.98, c, 0.33 + f.kick * 0.31);
        s.part('drum', x + d * 1.28, 0.49, z + 1.46, 0.92, 0.22, 0.92, s.dark, 0.52, 0, 0, half);
        s.part('drum', x + d * 1.28, 0.49, z - 1.46, 0.92, 0.22, 0.92, s.dark, 0.52, 0, 0, half);
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    const z = 9 - wrap(12 * i - 39 * t, 108);
    s.part('box', 0, 7.8, z, 29, 1.42, 4.4, s.steel, 0.51, 0, 0, 0, 'hull');
    for (let j = -7; j < 7; j++) {
      const y = j % 2 ? 7.16 : 8.59;
      s.beam(j * 2, y, z + 2.31, j * 2 + 2, 15.75 - y, z + 2.31, 0.16, s.steel, 0.86, true);
    }
    for (const d of [-1, 1]) {
      s.part('box', d * 12.7, 3.5, z, 1.26, 7.41, 2.95, s.steel, 0.82, 0, 0, 0, 'hull');
      s.beam(d * 12.7, 3.73, z, d * 9.35, 7.25, z, 0.52, s.steel, 0.86, true);
      s.light(d * 12.05, 2.3, z + 1.14, 0.11, 3.62, 0.16, s.side, 1.41);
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
