import { TAU, half, sin, cos, sqrt, floor, pow, max, min, exp, wrap, hash, ease, type Paint } from './studio';
import { stars } from './scenery';
import { body } from './worlds';

/** A moving funnel. Particles accelerate as their orbit tightens at the base. */
export const cyclone: Paint = (s, f, t) => {
  s.grade(127, -58, 21, 86);
  const yaw = 0.46 * t;
  s.view(17.8 * sin(yaw), 2.1 + 4.2 * sin(0.63 * t), 17.8 * cos(yaw), 0, -0.72, 0, 61 + 4 * s.hit, 0.17 * cos(t * 0.94));
  s.part('coin', 0, -8.55, 0, 79, 0.32, 79, s.dark, 0.86);
  for (let i = 0; i < 9; i++) {
    const r = wrap(i * 1.76 + 6.18 * t, 15.84) + 0.52;
    s.ring(0, -8.3, 0, r, i % 3 ? s.side : s.main, (1.22 + f.sub) * ease(1 - r / 16), half);
  }
  for (let i = 0; i < 1400; i++) {
    const u = wrap(hash(i) + t * (0.27 + 0.22 * hash(i + 89)));
    const a = t * 4.1 + u * (19 - u * 8) + 2.41 * i + hash(47 + i) * 0.94;
    const r = 0.81 + 8.61 * u * u + hash(29 + i) * (1.79 + 1.46 * u) + f.sub * 0.67;
    const x = sin(3.79 * u - t) * 1.77;
    const z = 0.99 * cos(3.75 * u + t);
    const y = -8.36 + 19.84 * u;
    const c = i % 6 < 3 ? s.main : i % 6 < 5 ? s.side : s.fill;
    const gain = ease((1 - u) * 3.6) * (0.47 + 0.62 * hash(99 + i) + 1.38 * f.spectrum[i % 114]);
    const w = 0.018 + 0.042 * hash(41 + i);
    const q = a - (0.064 + w) * (2.61 - u);
    s.beam(x + r * cos(a), y, z + r * sin(a), x + r * cos(q), y - 0.22, z + r * sin(q), w, c, gain);
    if (!(i % 6)) s.halo(x + r * cos(a), y, z + r * sin(a), 1.31, c, gain * 0.35);
  }
  s.halo(0, -7.94, 0, 11.74, s.main, 1.1 + f.kick, 3.62);
};

/** Two cutting wheels throw a fan of ballistic sparks across a mirrored anvil. */
export const sparkShower: Paint = (s, f, t) => {
  s.grade(-57, 112, 15, 61);
  s.view(5.27 * sin(t * 0.91), 1.44 + 2.06 * cos(t), 12.45, 0, 0.4, 0, 54 + 5.6 * s.hit, 0.14 * sin(0.81 * t));
  s.box(0, -4.55, -1, 62, 0.61, 28, s.dark, 0.38);
  const y = -2.23 + s.hit * 0.5;
  for (const side of [-1, 1]) {
    const x = side * 3.06;
    const c = side === 1 ? s.main : s.side;
    s.part('coin', x, y, 0, 6.02, 1.8, 6.02, s.steel, 0.52, half);
    s.part('coin', x, y, 0, 4.5, 1.95, 4.5, s.dark, 0.96, half);
    for (let i = 0; i < 36; i++) {
      const a = TAU * i / 36 + side * t * 3.11;
      const r = i % 2 ? 2.54 : 2.78;
      s.light(x + r * cos(a), y + r * sin(a), 0.94, 0.26, 0.048, 0.05, c, 0.98, 0, 0, a);
    }
    s.ring(x, y, 1.01, 2.24, c, 0.87 + f.lowMid);
    s.ring(x, y, 1.03, 0.94, s.steel, 0.83, 0, 0, 0, true);
  }
  s.halo(0, y, 1.05, 9.76, s.hot, 2.23 + s.hit, 6.26, true);
  s.halo(0, y, 1.02, 4.77, s.side, 1.44 + s.hit);
  for (let i = 0; i < 948; i++) {
    const age = wrap(t * (0.59 + hash(i + 32) * 0.89) + hash(i));
    const speed = 9.46 + 15.6 * hash(i + 79) + 3.1 * f.high;
    const a = TAU * hash(i + 23);
    const r = (1.34 + 15.12 * hash(i + 74)) * (0.9 + 0.26 * sin(2.21 * (t - age) + i));
    const x = cos(a) * r, z = sin(a) * r * 0.64;
    const c = i % 12 < 2 ? s.hot : i % 12 > 9 ? s.fill : i % 2 ? s.main : s.side;
    const h = y + age * (speed - 17 * age);
    const tail = min(age, 0.009 + 0.043 * hash(i + 18));
    const width = 0.017 + 0.039 * hash(i + 51);
    const power = (1.58 + f.snare) * ease(2 - 2 * age) * (0.93 + 0.36 * sin(i + t * 24));
    s.beam(x * age, h, z * age, x * (age - tail), h - tail * (speed - 34 * age), z * (age - tail), width, c, power);
    if (!(i % 4)) s.halo(x * age, h, z * age, 0.61, c, power * 0.61);
  }
};

/** Shells launch, burst and fall under gravity. Each launch has a fixed centre and
 * radius for its lifetime. A second, smaller shell opens inside the first. */
export const fireworks: Paint = (s, f, t) => {
  s.grade(127, -74, 23, 104);
  s.view(3.63 * sin(t * 0.71), -3.91, 17.63, 0, 1.81, -3.58, 59 + 3 * f.kick, 0.05 * sin(t * 0.55));
  stars(s, 528, t);
  for (let j = 0; j < 7; j++) {
    const life = t * 0.419 + j / 7;
    const cycle = floor(life) * 7 + j;
    const age = wrap(life);
    const x = (j - 3) * 4.27 + 3.8 * (hash(cycle) - 0.5);
    const y = 0.55 + 7.49 * hash(cycle + 54);
    const z = -13.5 + hash(cycle + 26) * 17.2;
    const c = cycle % 3 === 0 ? s.side : cycle % 3 === 1 ? s.fill : s.main;
    if (age < 0.24) {
      const h = y - 26 * pow(1 - age / 0.24, 2);
      s.beam(x, h - 6, z, x, h, z, 0.036, c, 1.86);
      s.shaft(x, h, z, x, h - 14, z, 1.46, c, 0.96);
      s.halo(x, h, z, 1.38, s.hot, 2.12, 2.6);
      continue;
    }
    const u = (age - 0.24) / 0.76;
    const rad = 5.42 + hash(cycle + 13) * 5.12;
    s.halo(x, y, z, rad * 3.76, c, 0.68 * (1 - u) + 1.29 * exp(-30 * u));
    for (let i = 0; i < 176; i++) {
      const inner = i > 137;
      const v = max(0, u - (inner ? 0.18 : 0));
      const a = 2.4 * i + j;
      const b = hash(i * 5.04) * 2 - 1;
      const r = rad * (inner ? 0.47 : 1) * (0.77 + 0.38 * hash(i + 17));
      const dx = r * cos(a) * sqrt(1 - b * b), dy = r * b, dz = r * sin(a) * sqrt(1 - b * b);
      const d = 1 - exp(-v * 3.56);
      const px = x + dx * d, py = y + dy * d - v * v * 9.91, pz = z + dz * d;
      const len = min(v, 0.031 + 0.041 * hash(i + 71));
      const e = (1 - d) * len * 4.1;
      const k = inner ? s.hot : c;
      const glow = ease(3.1 * (1 - u)) * (1.26 + 0.64 * sin(i + t * 17) + f.high);
      s.beam(px, py, pz, px - e * dx, py - e * dy + len * 19.81 * v, pz - e * dz, 0.046, k, glow);
      if (v > 0 && !(i % 4)) s.halo(px, py, pz, 0.93, k, glow * 0.54);
    }
  }
};

/** The camera peers into a liquid drain. The particles spiral along the same
 * height field as the surface instead of clipping through it. */
export const whirlpool: Paint = (s, f, t) => {
  s.grade(76, 141, 19, 70);
  const a = t * 0.31;
  const d = 7.11 + 5.94 * cos(0.53 * t);
  s.view(d * cos(a), 13 + 4.3 * sin(t * 0.53), d * sin(a), 0, -1.24, 0, 70 + s.hit * 3.46, 0.16 * sin(t * 1.06));
  const water = s.surface(0, 111, 45);
  const lift = 0.53 + 0.42 * f.bass;
  for (let j = 0; j < 45; j++) {
    const r = 0.56 + 35.4 * pow(j / 44, 1.68);
    const depth = -24.5 / (r + 0.74);
    for (let i = 0; i < 111; i++) {
      const p = TAU * i / 110;
      const wave = cos(6 * p + r * 1.31 - 4.61 * t);
      const ridge = sin(14 * p + 1.66 * r - 8.71 * t);
      water.point(i, j, cos(p) * r, depth + lift * wave + 0.24 * ridge, sin(p) * r,
        s.mix(s.fill, s.side, 0.49 + 0.43 * wave), 0.48 + 0.37 * ridge);
    }
  }
  for (let i = 0; i < 863; i++) {
    const u = wrap(hash(i) - t * (0.17 + hash(i + 46) * 0.16));
    const r = 1.31 + 21 * u;
    const p = (4.61 * t - 1.31 * r + (i % 6) * TAU) / 6 + hash(i + 12) * 0.28;
    const y = -24.5 / (r + 0.74) + lift * cos(6 * p + r * 1.31 - 4.61 * t) + 0.35 + hash(i + 7) * 0.49;
    const x = cos(p) * r, z = sin(p) * r;
    const gain = (0.63 + f.spectrum[i % 94]) * ease(4 * (1 - u));
    const c = i % 4 ? s.main : s.hot;
    s.beam(x, y, z, (r + 0.19) * cos(p - 0.06), y + 0.05, (r + 0.19) * sin(p - 0.06), 0.061, c, gain);
    if (i % 6 === 0) s.halo(x, y, z, 1.56, c, gain * 0.84);
  }
  s.halo(0, -5.68, 0, 12.6, s.main, 0.86 + f.kick);
};

/** A slowly folding star nursery. The two curtains are independent, with a
 * sparse belt of brighter young stars on their crests. */
export const stardust: Paint = (s, f, t) => {
  s.grade(147, -73, 27, 95);
  s.view(6.29 * sin(0.17 * t), 2.67 * cos(t * 0.23), 14.47, 0, 0, -4.63, 57 + 1.6 * f.bass, 0.36 * sin(t * 0.14));
  stars(s, 906, t * 0.51, 1.38, 40);
  for (let j = 0; j < 2; j++) {
    const c = j ? s.fill : s.side;
    for (let i = 0; i < 731; i++) {
      const x = (hash(i + 742 * j) - 0.5) * 54;
      const p = x * 0.24 - t * 0.44 + j * 3.43;
      const spread = (0.91 + 3.7 * hash(i + 93)) * (0.78 + 0.48 * sin(0.62 * p));
      const z = 7.91 * cos(p) - 6.23 + spread * sin(i + t * 0.37);
      const y = 3.41 * sin(p) + x * 0.29 + spread * cos(i + t * 0.37);
      const radius = 0.17 + 0.31 * hash(i + 39);
      const u = 0.66 + 0.36 * sin(i + t * 1.74) + 0.37 * f.spectrum[i % 117];
      const tint = (i % 3) ? c : s.main;
      if (i % 7 === 0) s.halo(x, y, z, 9 * radius, tint, 0.059 * u, 17 * radius);
      s.halo(x, y, z, radius, tint, 1.47 * u);
      if (i % 19 === 0) s.halo(x, y, z + 0.01, radius * 7.2, s.white, 1.96 * u, radius * 7.2, true);
    }
  }
};

/** A chase camera follows an icy nucleus above a curved planetary limb. Give the
 * excited gas a thin straight tail and the heavier dust a wide, deflected trail. */
export const comet: Paint = (s, f, t) => {
  s.grade(86, -64, 26, 111);
  s.view(3.61 * cos(t * 0.84), 1.39 + 3.02 * cos(t * 0.6), 14.71, 0, 0, -0.76, 55 + 6 * s.hit, 0.29 * sin(t * 0.82));
  stars(s, 654, t);
  body(s, 0, 'ocean', 9.12, -51, -44, 42, s.side, s.white, t, 0.81);
  const x = 5.27 + 1.4 * sin(t * 1.03), y = 1.91 * sin(2.38 * t);
  s.part('rock', x, y, 0, 2.18, 1.54, 1.63, s.steel, 1.23, 0.87 * t, 2.41 * t);
  s.halo(x - 0.35, y, 0.21, 10.74, s.main, 1.46 + f.bass);
  s.halo(x + 0.51, y, 0.82, 6.81, s.hot, 1.42 + f.high, 6.81, true);
  s.shaft(x, y, 0, -31, y - 3.61, -6.3, 13.3, s.side, 1.24);
  for (let i = 0; i < 877; i++) {
    const age = wrap(hash(i) + t * (0.61 + hash(i + 186) * 0.68));
    const r = (0.51 + 3.48 * age) * (0.27 + 0.68 * hash(i + 31));
    const a = 2.4 * i + t * 3.11;
    const xx = x - age * 37, yy = 1.91 * sin(2.38 * t - 4.31 * age) + sin(a) * r - age * 5.4;
    const z = cos(a) * r - age * 8.27;
    const c = (i % 5) ? s.main : s.fill;
    s.beam(xx, yy, z, xx - 1.24 * age - 0.24, yy - 0.076, z - 0.11, 0.031, c, (0.46 + f.mid) * (1 - age));
    if (!(i % 6)) s.halo(xx, yy, z, r + 0.51, c, (1 - age) * 0.21);
  }
  for (let i = 0; i < 108; i++) {
    const xx = wrap(34 * hash(i + 57) - 37 * t, 34) - 17, yy = 21 * hash(i * 13) - 10, z = 15 * hash(i) - 4;
    s.beam(xx, yy, z, xx + 1.2, yy + 0.09, z, 0.023, s.steel, 0.66);
  }
};

/** Three plasma arcs fork between the clouds and a sea of wind-blown embers. */
export const ionStorm: Paint = (s, f, t) => {
  s.grade(119, 164, 23, 91);
  s.view(3.67 * cos(1.31 * t), -2.84 + 1.64 * sin(1.19 * t), 14.3, 0, 1.03, -3.06, 69 + 3.87 * s.hit, 0.21 * sin(0.81 * t));
  for (let i = 0; i < 64; i++) {
    const x = wrap(i * 23.11 - t * 5.13, 89) - 44.5, y = hash(i) * 4.31 + 9.86, z = 4.17 - 36 * hash(i + 7);
    s.part('rock', x, y, z, 9 + 6.47 * hash(i + 19), 6.97, 8.81, s.side, 0.24 + 0.46 * f.high, i, 0.26 * t);
  }
  s.box(0, -7.61, -12, 121, 0.87, 94, s.dark, 0.79);
  for (let j = 0; j < 3; j++) {
    const c = j === 0 ? s.main : j === 1 ? s.fill : s.side;
    const gain = 0.86 + 0.27 * sin(t * 8.11 + j * 6.71) + f.spectrum[13 + 32 * j];
    const center = (j - 1) * 10.61 + 3.42 * sin(2.13 * t + j);
    const depth = -4.73 + 3.91 * cos(t * 2.41 + j * 1.81);
    let x = center, y = 11, z = depth;
    s.halo(x, 7.31, z, 21, c, gain * 0.67, 16);
    for (let i = 1; i <= 68; i++) {
      const p = i / 68, n = sin(17 * p - 9 * t + j) * 1.01;
      const xx = center + n + 0.52 * sin(i * 12.91 + t * 14) + 0.73 * cos(i * 4.31 - t * 29) + p * 1.87;
      const yy = 11 - 18.22 * p, zz = depth + 1.44 * sin(16 * p + 6.72 * t);
      s.beam(x, y, z, xx, yy, zz, 0.074 + 0.044 * f.snare, c, 1.84 * gain);
      s.halo(xx, yy, zz, 2.67, c, gain * 0.29);
      if (i % 9 === 4) {
        const side = i % 2 ? 1 : -1;
        let a = x, b = y;
        for (let k = 1; k <= 12; k++) {
          const ax = x + side * (k * 0.36 + 0.48 * sin(k * 14.36 - t * 11));
          const by = y - k * 0.23 + 0.42 * sin(t * 26 + i + k * 5);
          s.beam(a, b, z, ax, by, z, (13 - k) * 0.0038, c, gain);
          a = ax;
          b = by;
        }
      }
      x = xx; y = yy; z = zz;
    }
    s.halo(x, y + 0.41, z, 13, c, 1.42 * gain, 3.26);
  }
  for (let i = 0; i < 636; i++) {
    const x = wrap(i * 21.78 - t * 28, 70) - 35, y = 12 * pow(hash(i), 4) - 6.88, z = 11 - 35 * hash(i + 44);
    s.beam(x, y, z, x + 0.77, y - 0.12, z, 0.031, i % 2 ? s.main : s.white, 0.47 + f.high);
  }
};
