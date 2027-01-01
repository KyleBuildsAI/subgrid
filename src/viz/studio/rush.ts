import { abs, bell, cos, ease, half, hash, PI, sin, TAU, wrap, type Paint } from './studio';

/** Look down the throat of a turbine. The two fans pitch in opposite directions.
 * A sequence of stators comes past the camera between them. */
export const turbojet: Paint = (s, f, t) => {
  s.grade(115, -48, 9, 56);
  const spin = t * 2.2;
  s.view(1.3 * cos(t * 0.8), 0.93 * sin(t * 1.2), 5.2, 0, 0, -6, 80 + 12 * s.hit, 0.22 * t);
  for (let stage = 0; stage < 2; stage++) {
    const z = stage ? -13 : -4;
    const n = stage ? 21 : 15;
    const hub = stage ? 1.07 : 2.23 - s.hit * 0.24;
    s.part('bearing', 0, 0, z + 0.2, hub * 2.2, 0.97, hub * 2.2, s.steel, 0.89, half);
    for (let j = 0; j < 48; j++) {
      const a = j * TAU / 48 + spin * (stage ? -0.79 : 1);
      s.part('bolt', hub * 0.91 * cos(a), hub * 0.91 * sin(a), z + 0.61,
        0.087, 0.19, 0.087, s.steel, 0.9, half, 0, a);
    }
    const side = stage ? -1 : 1;
    const color = stage ? s.side : s.main;
    const speed = side * spin * (stage ? 0.79 : 1);
    for (let i = 0; i < n; i++) {
      const a = speed + i * TAU / n;
      const pitch = side * (0.53 + 0.19 * f.bass);
      const x = cos(a), y = sin(a);
      const r = stage ? 2.7 : 4.15 - s.hit * 0.24;
      const span = stage ? 3.7 : 3.55;
      s.part('impeller', x * r, y * r, z, span + 0.37, 1.75, 1.55, s.steel, 1.02, pitch * side, 0.24, a + side * 0.24);
      s.part('panel', x * (r + 1.71), y * (r + 1.71), z - 0.4, 0.23, 1.5, 0.86, s.steel, 0.8, 0, 0, a, 'hull');
      s.beam(x * (r - 1.6), y * (r - 1.6), z + 0.83, cos(a + side * 0.19) * (r + 1.56),
        sin(a + side * 0.19) * (r + 1.56), z, 0.043 + 0.03 * f.snare, color, 1.2 + f.spectrum[i * 3]);
    }
    s.ring(0, 0, z + 0.5, stage ? 1 : 2.21 - s.hit * 0.24, color, 2.7);
    s.ring(0, 0, z, stage ? 4.8 : 6, s.dark, 1.8, 0, 0, 0, true);
  }
  for (let k = 0; k < 48; k++) {
    const a = k * TAU / 48;
    s.part('box', 7.14 * cos(a), 7.14 * sin(a), -5.4, 0.34, 0.93, 30, s.steel, 0.51, 0, 0, a, 'hull');
    s.light(6.94 * cos(a), 6.94 * sin(a), -6.5, 0.035, 0.043, 29, k % 6 ? s.side : s.main, 1.36, 0, 0, a);
  }
  s.sphere(0, 0, -14, 0.97, s.hot, 3.4, true);
  s.halo(0, 0, -11, 18, s.main, 0.9 + s.hit);
  s.halo(0, 0, -10.9, 22, s.hot, 2.7, 5.6, true);
  for (let i = 0; i < 8; i++) {
    const z = 7 - wrap(i * 4.5 - t * 21, 36);
    s.ring(0, 0, z, 6.7, i % 3 ? s.side : s.main, 1.1 + f.high);
    s.ring(0, 0, z - 0.34, 6.88, s.steel, 0.46, 0, 0, 0, true);
  }
  for (let i = 0; i < 60; i++) {
    const a = TAU * i / 60;
    const z = 6 - wrap(30 * hash(i) - 32 * t, 30);
    s.light(6.42 * cos(a), 6.42 * sin(a), z, 0.08, 0.08, 1.4 + 5 * hash(i + 9), i % 4 ? s.main : s.hot, 1.9);
  }
};

/** A racing line that is continuous in world space as it bends and banks. */
export const hairpin: Paint = (s, f, t) => {
  s.grade(-92, 128, 18, 96);
  const run = t * 34;
  const at = (u: number) => 6.2 * sin(u * 0.069) + 2 * sin(u * 0.137);
  const hill = (u: number) => 2.1 * sin(0.081 * u);
  const bank = (u: number) => -0.33 * sin(u * 0.069);
  const base = at(run), altitude = hill(run);
  s.view(0.6 * sin(t), 1.65, 1.9, at(run + 14) - base, hill(run + 14) - altitude + 0.65, -14, 83 + 6 * s.hit, bank(run) * 0.46);
  s.sky(s.side, 0.19, -0.06, 0.24 * sin(t * 0.16));
  const road = s.surface(0, 11, 81);
  for (let j = 0; j <= 80; j++) {
    const d = j * 1.25 - 5 - wrap(run, 1.25);
    const u = run + d, a = bank(u);
    const x = at(u) - base, y = hill(u) - altitude;
    const k = Math.round(u / 1.25);
    for (let i = 0; i <= 10; i++) {
      const r = i - 5;
      const shine = i === 1 || i === 9;
      road.point(i, j, x + r * cos(a), y + r * sin(a), -d, shine ? s.side : s.steel, shine ? 0.37 : 0.104 + 0.035 * hash(k + i));
    }
    const b = bank(u + 1.25), nx = at(u + 1.25) - base, ny = hill(u + 1.25) - altitude;
    for (const side of [-1, 1]) {
      const r = 4.35 * side;
      const c = side > 0 ? s.main : s.side;
      const sx = x + cos(a) * r, sy = y + sin(a) * r;
      for (const lift of [0.055, 0.92]) s.beam(sx, sy + lift, -d, nx + cos(b) * r, ny + sin(b) * r + lift, -d - 1.25, 0.065, c, 1.9);
      // Bevelled curb lights, perforated safety barrier and inlaid braking markers.
      const slope = Math.atan2(sx - nx - cos(b) * r, 1.25);
      s.part('box', sx + side * 0.31, sy + 0.43, -d, 0.38, 1.07, 1.72, s.steel, 0.41, 0, slope, a, 'hull');
      s.light(sx - side * 0.23, sy + 0.053, -d, 0.32, 0.043, 1.19, k % 2 ? c : s.hot, k % 2 ? 0.96 : 0.32, 0, slope, a);
      if (k % 12 === 0) for (let m = 0; m < 3; m++) {
        const x1 = sx + side * (0.63 + m * 0.66);
        for (const up of [-1, 1]) s.beam(x1, sy + 2.27, -d, x1 + 0.48 * side, sy + 2.27 + up * 0.68, -d, 0.14, c, 1.65);
      }
      if (k % 3 === 0) s.box(sx, sy + 0.45, -d, 0.12, 1.12, 0.16, s.steel);
      if (k % 8 === 0) {
        s.beam(sx, sy, -d, sx + 2.9 * side, sy + 7.9, -d, 0.6, s.steel, 0.23, true);
        s.beam(sx, sy + 1.4, -d + 0.33, sx + 2.5 * side, sy + 7.8, -d + 0.33, 0.14, c, 2.2 + f.kick);
        s.halo(sx + side * 2.5, sy + 7.8, -d, 5, c, 0.68);
      }
    }
    if (k % 4 === 0) s.beam(x, y + 0.055, -d, nx, ny + 0.055, -d - 1.25, 0.082, s.hot, 2.3);
  }
  s.halo(0, 5, -52, 63, s.side, 0.47);
  for (let i = 0; i < 88; i++) {
    const z = -wrap(86 * hash(i) - run, 86);
    const x = (i % 2 ? 1 : -1) * (16 + 21 * hash(i + 15)) - base;
    const h = 4 + 27 * hash(i + 46);
    s.part('box', x, h / 2 - 9, z, 4, h, 3, s.steel, 0.31, 0, 0, 0, 'city');
    s.light(x, h - 9, z + 1.55, 3.95, 0.11, 0.08, i % 4 ? s.side : s.main, 1.6);
  }
};

/** Charge streaks leap between the two open rails of an orbital mass driver. */
export const railgun: Paint = (s, f, t) => {
  s.grade(145, 48, 19, 102);
  s.view(sin(t * 1.9) * 1.33, 0.32 * cos(t * 3.5), 5, 0, 0, -20, 84 + s.hit * 11, sin(t * 0.91) * 0.72 + t * 0.26);
  s.sky(s.side, 0.125, 0.53, 0.3 * t, 0.67);
  for (const side of [-1, 1]) {
    const c = side < 0 ? s.main : s.side;
    for (const up of [-1, 1]) {
      s.box(side * 3.85, up * 2.18, -39, 1.22, 0.69, 100, s.steel, 0.5);
      s.light(side * 3.18, up * 2.14, -39, 0.18, 0.13, 100, c, 1.6);
      s.light(side * 3.23, up * 1.73, -39, 0.064, 0.032, 100, s.hot, 1.25);
    }
    for (let k = 0; k < 32; k++) {
      const z = 9 - wrap(k * 3 - 42 * t, 96);
      s.part('panel', side * 4.8, 0, z, 2, 8.3, 2.21, s.steel, 0.65, 0, 0.28 * side, 0, 'hull');
      s.part('bearing', side * 3.75, 0, z, 1.76, 0.56, 1.76, s.steel, 1.1, 0, 0, half);
      for (let band = -2; band <= 2; band++) {
        s.light(3.52 * side, 0.28 * band, z, 0.24, 0.08, 0.91, c, 0.85 + f.kick * 2.1);
      }
      for (const u of [-1, 1]) {
        s.beam(side * 4, 2.51 * u, z, side * 3, 2.51 * u, z - 1.55, 0.106, s.steel, 1.2, true);
        s.part('bolt', side * 3.47, 2.2 * u, z + 0.53, 0.34, 0.42, 0.34, s.steel, 1.44, 0, 0, half);
      }
      s.light(side * 3.68, 0, z, 0.1, 2.34, 0.48, c, 1.24 + f.kick * 1.46);
      for (const u of [-1, 1]) {
        s.beam(side * 4.1, u * 3.14, z, side * 2.45, u * 5.36, z - 1.3, 0.4, s.steel, 0.65, true);
        s.beam(side * 3.77, u * 3.14, z, side * 2.2, u * 5.28, z - 1.3, 0.11, k % 3 ? c : s.hot, k % 3 ? 0.77 : 1.75);
      }
    }
  }
  for (let j = 0; j < 9; j++) {
    const z = 4 - wrap(j * 8.1 - t * 50.4, 72.9);
    const spark = f.kick * 1.3 + 0.25 * f.bass;
    let y = 0;
    for (let i = 1; i <= 29; i++) {
      const xx = (i / 29 - 0.5) * 7.35;
      const tail = (0.15 + 0.6 * spark) * (hash(i + j * 37) - 0.5) + 0.29 * sin(i * 0.4 + t * 17 + j);
      s.beam(xx - 7.35 / 29, y, z - 0.2, xx, tail, z - 0.2, 0.021 + 0.036 * s.hit, j % 2 ? s.hot : s.side, 1.25 + 2 * spark);
      y = tail;
    }
  }
  s.sphere(0, 0, -36, 1.5 + f.bass, s.hot, 4, true);
  s.halo(0, 0, -32, 32, s.main, 1.3);
  s.halo(0, 0, -31, 45, s.side, 1.28, 8, true);
};

/** The camera rides along a braid of continuous, independently twisting light trails. */
export const slipstream: Paint = (s, f, t) => {
  s.grade(94, -50, 12, 56);
  s.view(0, 0, 6, -1.5 * sin(t * 0.64), 0.73 * cos(t), -8, 77 + 9 * s.hit, -0.28 * t);
  s.sky(s.side, 0.17, -0.44, t * 0.081, 0.55);
  for (let j = 0; j < 9; j++) {
    const c = j % 3 === 1 ? s.side : j % 3 === 2 ? s.fill : s.main;
    const ribbon = s.surface(j, 156, 5, true);
    let prevX = 0, prevY = 0;
    const base = TAU * (j / 9) + t * (j % 2 ? 1.35 : -1.46);
    for (let i = 0; i < 156; i++) {
      const z = 8 - i * 0.38;
      const a = base + i * 0.066 + 0.69 * sin(i * 0.09 + j + t * 2.91);
      const r = 4.5 + 1.6 * cos(i * 0.1 + 2.5 * t + j * 0.57) + 1.4 * f.spectrum[3 + j * 7];
      const x = r * cos(a) + 1.9 * sin(t + z * 0.19), y = r * sin(a) + 1.5 * sin(t * 1.3 + z * 0.13);
      const head = wrap(i * 0.024 + 1.65 * t + j * 0.274);
      const hot = bell((head - 0.5) * 8);
      for (let k = 0; k < 5; k++) {
        const w = (k - 2) * (0.31 + 0.13 * f.mid);
        ribbon.point(i, k, x + w * sin(a), y - w * cos(a), z, c, 0.27 + 0.63 * hot + 0.1 * f.level);
      }
      const tx = x + 0.55 * sin(a), ty = y - 0.55 * cos(a);
      if (i) s.beam(prevX, prevY, z + 0.38, tx, ty, z, 0.019, c, 1.4 + hot);
      prevX = tx;
      prevY = ty;
      if (i % 4 === 0) {
        s.gem(x, y, z, 0.034 + 0.08 * hot, c, 2.1);
        const off = sin(0.13 * i + j + t * 3) * 0.53;
        s.part('quill', x - cos(a) * 0.43, y + sin(a) * off, z, 0.091, 0.9 + hot, 0.076, c, 0.79, half, off, 0, 'silkMetal');
      }
    }
  }
  for (let i = 0; i < 290; i++) {
    const a = i * 2.4 + t * 0.2, r = 2.2 + 14 * hash(i);
    const z = 5 - wrap(hash(i + 912) * 54 - t * 41, 54);
    s.light(r * cos(a), r * sin(a), z, 0.018, 0.018, 0.2 + 2.6 * hash(i + 130), i % 2 ? s.hot : s.side, 1.4);
  }
  s.halo(0, 0, -28, 30, s.main, 0.43 + s.hit);
};

/** A pendulum swings across a run of lit pop bumpers. */
export const pinball: Paint = (s, f, t) => {
  s.grade(130, 69, 10, 59);
  s.view(1.48 * sin(0.92 * t), 5 + s.hit, 6, 0, 0.35, -4, 70, 0.14 * cos(t * 1.3));
  s.sky(s.fill, 0.09, 0.32);
  for (let i = 0; i < 14; i++) {
    const z = 9 - wrap(i * 4.1 - t * 17, 57.4);
    s.part('box', 0, -0.28, z, 15, 0.51, 4.098, s.steel, 0.35, 0, 0, 0, 'board');
    for (const side of [-1, 1]) {
      s.part('bearing', 4.08 * side, -0.09, z, 3.71, 0.26, 3.71, s.dark, 2.2);
      s.part('panel', side * 7.85, 1.28, z, 2.1, 3.1, 4.04, s.steel, 0.65, 0, 0, 0.23 * side, 'hull');
      s.beam(side * 6.4, 2.31, z, side * 6.4, 2.31, z - 3.94, 0.12, s.hot, 1.5);
    }
  }
  for (const side of [-1, 1]) {
    s.light(6.26 * side, 0.13, -22, 0.096, 0.15, 63, s.main, 2);
    s.box(6.57 * side, 0.38, -22, 0.37, 0.84, 63, s.steel, 0.52);
  }
  for (let i = 0; i < 14; i++) {
    const z = 9 - wrap(i * 4.1 - t * 17, 57.4);
    for (const side of [-1, 1]) {
      const x = side * (4.08 + 0.55 * cos(i * 8 + side));
      const c = (i + (side > 0 ? 1 : 0)) % 3 ? s.side : s.main;
      const trig = bell((z + 1) * 0.7);
      s.part('bumper', x, 0.61, z, 2.28, 1.22, 2.28, s.steel, 1.12);
      s.part('bearing', x, 1.39 + 0.32 * trig, z, 2.12, 0.21, 2.12, s.steel, 0.84);
      s.part('bolt', x, 1.42 + 0.32 * trig, z, 0.48, 0.32, 0.48, s.steel, 1.3);
      s.part('drum', x, 1.22 + 0.32 * trig, z, 2.21, 0.3, 2.21, c, 0.48 + trig * 1.52, 0, 0, 0, 'lit');
      s.ring(x, 1.41 + 0.32 * trig, z, 1.04, s.hot, 2.7, half);
      s.ring(x, 0.041, z, 1.42, c, 2.3, half);
      s.halo(x, 1.54, z, 4.8, c, 0.46 + 1.3 * trig);
      for (let k = 0; k < 4; k++) s.gem(5.89 * side, 0.18, z - k, 0.112, k ? s.fill : s.hot, 1.6);
    }
  }
  for (let i = 0; i < 18; i++) {
    const p = t - i * 0.012;
    const x = 1.51 * sin(p * 8.6);
    const y = 0.8 + 0.58 * abs(cos(p * 8.6)) + 0.73 * f.kick;
    if (!i) {
      s.sphere(x, y, 0, 0.79, s.white, 1.42);
      s.ring(x, y, 0, 0.81, s.main, 2.2, p * 5, p * 7);
    } else s.halo(x, y, i * 0.19, 1.94 - i * 0.083, s.main, 0.36 * (1 - i / 18));
  }
  // Recessed chevrons and two columns of runway studs below the travelling ball.
  for (let i = 0; i < 14; i++) {
    const z = 9 - wrap(i * 4.1 - t * 17, 57.4);
    for (const d of [-1, 1]) {
      s.beam(0, 0.01, z, d, 0.01, z + 0.8, 0.08, s.fill, 0.52 + f.mid);
      s.beam(0, 0.01, z + 0.37, d, 0.01, z + 1.17, 0.048, s.fill, 0.35 + f.mid);
      s.gem(2.22 * d, 0.01, z, 0.103, s.hot, 1.4);
      s.box(d * 6.56, 0.46, z, 0.72, 1.48, 1.3, s.steel, 0.66);
      s.light(d * 6.56, 1.23, z, 0.72, 0.12, 1.26, s.side, 1.89);
    }
  }
  s.halo(0, 2, -35, 38, s.fill, 0.6);
};

/** Tachometer with a gunmetal bezel, an independently moving needle and radial LED bars. */
export const redline: Paint = (s, f, t) => {
  s.grade(-89, 99, 12, 42);
  s.view(1.6 * cos(t), 1.3 * sin(t * 0.7), 9.4 - s.hit * 0.7, 0, 0, 0, 54, 0.15 * sin(t));
  s.part('coin', 0, 0, -0.52, 9.2, 0.65, 9.2, s.dark, 0.52, half);
  s.ring(0, 0, -0.41, 4.44, s.steel, 0.57, 0, 0, 0, true);
  s.ring(0, 0, 0, 4.32, s.side, 1.4);
  const speed = Math.min(1, 0.22 + 0.22 * sin(t * 3.2) + f.level * 0.42 + s.hit * 0.31);
  s.part('bearing', 0, 0, -0.51, 9.66, 0.86, 9.66, s.steel, 0.64, half);
  s.part('coin', 0, 0, -0.12, 8.31, 0.12, 8.31, s.steel, 0.15, half, 0, 0, 'board');
  for (let i = 0; i < 12; i++) {
    const theta = i * TAU / 12;
    s.part('bolt', cos(theta) * 4.55, sin(theta) * 4.55, 0.01, 0.19, 0.21, 0.19, s.steel, 1.3, half, 0, theta);
  }
  for (let i = 0; i < 24; i++) {
    const h = f.spectrum[i * 2] * 0.66 + 0.05;
    s.light(i * 0.13 - 1.5, -1.64 + h / 2, 0, 0.083, h, 0.035, i > 19 ? s.side : s.main, 1.41);
  }
  for (let i = 0; i <= 84; i++) {
    const u = i / 84;
    const a = PI * (1.28 - u * 1.56), x = cos(a), y = sin(a);
    const c = u > 0.76 ? s.side : s.main;
    s.light(x * 3.68, y * 3.68, 0, 0.66, 0.115, 0.16, c, u > speed ? 0.087 : 2.1, 0, 0, a);
    const mark = i % 7 === 0;
    s.light(x * 3, y * 3, 0.05, mark ? 0.38 : 0.155, mark ? 0.084 : 0.037, 0.07, s.hot, mark ? 1.63 : 0.7, 0, 0, a);
    const power = 0.1 + 1.8 * f.spectrum[i] + 0.4 * bell(5 * (u - wrap(t)));
    s.light(x * (4.97 + power * 0.5), y * (4.97 + power * 0.5), -0.6, power, 0.076, 0.21, c, 0.86 + f.high, 0, 0, a);
  }
  const a = PI * (1.28 - speed * 1.56);
  s.beam(-cos(a) * 0.56, -sin(a) * 0.56, 0.43, cos(a) * 3.2, sin(a) * 3.2, 0.43, 0.091, s.side, 3.3);
  s.halo(cos(a) * 3.2, sin(a) * 3.2, 0.5, 1.2, s.side, 2.55);
  s.part('drum', 0, 0, 0.3, 1.3, 0.56, 1.3, s.steel, 1.4, half);
  s.ring(0, 0, 0.59, 0.5, s.main, 2.2);
  for (let j = 0; j < 4; j++) {
    const z = -2 - wrap(5 * j - t * 16, 20);
    s.ring(0, 0, z, 8.2, s.fill, 1.2 + f.snare);
  }
  for (let i = 0; i < 220; i++) {
    const r = 5.1 + 8 * hash(i);
    s.light(cos(i) * r, sin(i) * r, -wrap(14 * hash(i + 91) - t * 30, 14), 0.026, 0.026, 0.66 + 3.7 * hash(i + 88), i % 2 ? s.main : s.side, 1.78);
  }
};

/** A race through alternating skewed gates with a chequered, rolling half pipe. */
export const chicane: Paint = (s, f, t) => {
  s.grade(164, 82, 14, 78);
  const travel = t * 32;
  s.view(1.6 * sin(t * 1.41), -0.2 + 0.55 * cos(2.2 * t), 5, 0, 0, -9, 84 + 6 * f.kick, 0.46 * cos(t * 1.21));
  s.sky(s.side, 0.18, 0.18, t * 0.052);
  for (let i = 0; i < 36; i++) {
    const z = 9 - wrap(i * 2.5 - travel, 90);
    const a = sin(i * TAU / 18) * 0.88 + 0.33 * sin(t * 1.5);
    const x = 1.52 * sin(i * TAU / 12);
    const width = 6.6 - 0.76 * f.bass;
    for (let j = 0; j < 16; j++) {
      const angle = a + PI * (1.5 + (j - 7.5) * 0.066);
      const c = (i + j) % 2 ? s.steel : s.dark;
      s.part('box', x + cos(angle) * width, sin(angle) * width, z, 0.23, 1.36, 2.39, c, 0.85, 0, 0, angle, 'hull');
      if (j % 5 === 0) s.light(x + cos(angle) * (width - 0.17), sin(angle) * (width - 0.17), z, 0.07, 0.14, 2.44, j % 2 ? s.main : s.fill, 1.85, 0, 0, angle);
    }
    if (i % 3 === 0) {
      for (let k = 0; k < 4; k++) {
        const a1 = a + k * half + PI * 0.25, a2 = a1 + half;
        const p = width - 0.16;
        const u = x + p * cos(a1), v = p * sin(a1);
        const xx = x + p * cos(a2), yy = p * sin(a2);
        s.beam(u, v, z, xx, yy, z, 0.53, s.steel, 0.54, true);
        s.beam(u, v, z + 0.4, xx, yy, z + 0.4, 0.13, (k + i) % 2 ? s.main : s.side, 2.7 + f.snare);
        s.part('bearing', u, v, z, 1.36, 1.06, 1.36, s.steel, 0.91, half);
        s.part('bolt', u, v, z + 0.5, 0.61, 0.32, 0.61, s.dark, 1.21, half);
        for (let n = 0; n < 7; n++) {
          const tx = (xx - u) / 7, ty = (yy - v) / 7;
          s.beam(u + n * tx, v + n * ty, z, u + (n + 1) * tx, v + (n + 1) * ty, z - 1.4, 0.12, s.steel, 1.13, true);
        }
        s.beam(u, v, z - 1.4, xx, yy, z - 1.4, 0.21, s.steel, 0.92, true);
        s.halo(u, v, z + 0.5, 4.1, s.side, 0.6 * ease((6 - z) / 2));
      }
    }
  }
  s.halo(0, 0, -41, 44, s.fill, 0.93);
};
