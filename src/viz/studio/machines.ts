import { TAU, PI, half, sin, cos, sqrt, pow, min, wrap, hash, type Paint, type Tint, type StudioScene } from './studio';
import { platform, dial } from './scenery';

/** Spur gears of equal pitch. Adjacent gears have inverse tooth-count velocities
 * and a half-tooth offset at their common tangent. */
function gear(s: StudioScene, x: number, y: number, z: number, teeth: number, phase: number, c: Tint): void {
  const r = teeth / 12;
  s.part('coin', x, y, z, 2 * r - 0.29, 0.51, 2 * r - 0.29, s.steel, 0.74, half, 0, phase);
  s.ring(x, y, z + 0.28, r - 0.21, c, 1.47);
  s.ring(x, y, z + 0.31, r * 0.38, s.dark, 1.3, 0, 0, 0, true);
  s.part('drum', x, y, z + 0.33, r * 0.46, 0.48, r * 0.46, s.steel, 0.94, half);
  for (let i = 0; i < teeth; i++) {
    const a = phase + i * TAU / teeth;
    const u = cos(a), v = sin(a);
    s.part('panel', x + u * (r - 0.03), y + v * (r - 0.03), z, 0.34, 0.203, 0.49, s.steel, 1.08, 0, 0, a);
    if (i % 4 === 0) {
      const b = r * 0.62;
      s.part('drum', x + b * u, y + b * v, z + 0.26, r * 0.246, 0.03, r * 0.246, s.dark, 0.29, half);
      s.ring(x + b * u, y + b * v, z + 0.29, r * 0.126, c, 1.02);
    }
  }
  for (let i = 0; i < 6; i++) {
    const a = phase + i * TAU / 6;
    s.gem(x + r * 0.16 * cos(a), y + r * 0.16 * sin(a), z + 0.57, 0.085, i ? c : s.hot, 1.86);
  }
}

export const gearbox: Paint = (s, f, t) => {
  s.grade(-49, 119, 17, 48);
  const phase = t * 1.14 + 0.21 * sin(t * 2.23);
  s.view(3.2 * cos(t * 0.73), 1.71 * sin(t * 0.94), 9.6 - 0.49 * s.hit, 0, 0, 0, 59 + 4 * f.kick, 0.24 * sin(t * 0.43));
  s.box(0, 0, -1.62, 34, 21, 0.79, s.dark, 0.54);
  gear(s, 0, 0, 0, 36, phase, s.main);
  for (let j = 0; j < 6; j++) {
    const a = j * TAU / 6, teeth = j % 2 ? 20 : 28;
    const r = 3 + teeth / 12;
    gear(s, r * cos(a), r * sin(a), 0, teeth, a + PI - (PI - (a - phase) * 36) / teeth, j % 2 ? s.side : s.fill);
    s.halo(r * cos(a), r * sin(a), -0.74, 9, j % 2 ? s.side : s.main, 0.54 + s.hit);
    s.beam(0, 0, -0.81, 10.8 * cos(a + 0.52), 10.8 * sin(a + 0.52), -0.81, 0.12, s.hot, 0.89);
  }
  s.ring(0, 0, 0.61, 0.48, s.main, 2.1 + f.bass);
  dial(s, 0, 0, -0.78, 8, -0.24 * t, s.side, 115, 1.39);
};

/** Three independently precessing gimbals. */
export const gyroscope: Paint = (s, f, t) => {
  s.grade(96, 176, 15, 56);
  s.view(2.4 * sin(t * 0.33), 1.6 * cos(t * 0.47), 12.7, 0, 0, 0, 55 + s.hit * 4, -0.22);
  for (let j = 0; j < 3; j++) {
    const r = 2.41 + j * 1.25, a = t * (0.82 + 0.26 * j), b = 0.45 * t + 1.14 * j;
    const c = j === 0 ? s.main : j === 1 ? s.side : s.fill;
    s.ring(0, 0, 0, r, s.steel, 0.83, a, b, 0, true);
    s.ring(0, 0, 0, r * 1.091, c, 2.21, a, b);
    s.ring(0, 0, 0, r * 0.913, c, 1.04 + f.mid, a, b);
    for (let i = 0; i < 64; i++) {
      const p = i * TAU / 64 - t * 0.46;
      const x = cos(p) * cos(b) + sin(p) * sin(a) * sin(b);
      const y = sin(p) * cos(a);
      const z = -cos(p) * sin(b) + sin(p) * sin(a) * cos(b);
      const l = (i % 8 ? 1.125 : 1.16) * r;
      s.beam(x * r, y * r, z * r, x * l, y * l, z * l, 0.04, c, 1.48);
      if (i % 16 === 0) {
        s.sphere(x * r, y * r, z * r, 0.13 * r, s.steel, 0.92);
        s.halo(x * l, y * l, z * l, 2.7, c, 1.7, 2.72, true);
      }
    }
  }
  s.sphere(0, 0, 0, 1.2 + 0.34 * s.hit, s.steel, 1.3);
  for (let i = 0; i < 9; i++) s.ring(0, (i - 4) * 0.22, 0, 1.3 + 0.28 * s.hit - (i - 4) ** 2 * 0.023, s.main, 2, half);
  s.halo(0, 0, -5, 24, s.fill, 0.33);
};

/** A cross-section of a firing bank. The wrist pin follows the slider-crank
 * equation, keeping the connecting rod length constant through the whole stroke. */
export const ignition: Paint = (s, f, t) => {
  s.grade(-66, 128, 18, 69);
  s.view(4.36 * sin(t * 0.68), 1.33 * cos(t * 0.71), 13.2, 0, 0.08, 0, 54 + 3 * f.bass, 0.068 * sin(t));
  s.box(0, 0, -2.64, 28, 15, 0.96, s.dark, 0.74);
  s.beam(-12.6, -2.38, 0, 12.6, -2.38, 0, 0.62, s.steel, 0.69, true);
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 3.18;
    const a = t * 8.84 + i * TAU / 6;
    const u = sin(a) * 1.01, v = cos(a) * 1.01;
    const z = -2.38 + v, y = z + sqrt(3.84 ** 2 - u * u);
    const ignition = pow(0.5 + 0.5 * cos(a), 10);
    s.part('drum', x, -2.38, 0, 2.67, 0.35, 2.67, s.steel, 0.76, half);
    s.ring(x, -2.38, 0.24, 1.24, s.fill, 1.84);
    s.beam(x + u, z, 0.51, x, y, 0.51, 0.39, s.steel, 1.12, true);
    s.beam(x + u, z, 0.812, x, y, 0.812, 0.068, s.main, 2.11);
    s.part('drum', x + u, z, 0.59, 0.74, 0.79, 0.74, s.dark, 1.23, half);
    s.ring(x + u, z, 1.03, 0.29, s.side, 1.43);
    s.part('panel', x, y, 0.24, 2.2, 1.16, 1.34, s.steel, 0.98);
    s.light(x, y + 0.42, 0.96, 2.06, 0.081, 0.12, s.main, 2.16);
    s.box(x, 4.66, 0, 3.1, 0.87, 2.06, s.steel, 0.57);
    for (const d of [-1, 1]) {
      s.box(x + 1.32 * d, 1.94, 0.37, 0.29, 4.48, 1.86, s.steel, 0.61);
      s.light(x + 1.29 * d, 1.94, 1.32, 0.07, 4.37, 0.07, s.side, 1.11);
    }
    s.halo(x, 3.75, 0.13, 6.2, s.side, 0.19 + 2.68 * ignition);
    for (let j = 0; j < 15; j++) {
      const p = wrap(t * 2.82 + j * 0.348);
      s.gem(x + 1.72 * (hash(j * 7) - 0.5) * p, 4.18 - (3.61 - y) * p, 0.47, 0.057, s.hot, 2.84 * ignition + f.high * 0.31);
    }
  }
};

/** Threads part for the shuttle then close behind it. */
export const loom: Paint = (s, f, t) => {
  s.grade(134, -38, 14, 54);
  s.view(4.73 * sin(t * 0.64), 6.64 + 1.21 * cos(t * 0.53), 10.7, 0, -0.31, 0, 61, 0.36 + 0.13 * cos(t));
  const phase = 3.43 * t;
  const px = sin(phase) * 7;
  s.part('panel', px, 0, 0, 2.06, 0.47, 0.53, s.steel, 1.23);
  s.halo(px, 0, 0, 6.12, s.fill, 1.3 + f.bass, 1.14, true);
  for (let j = 0; j < 56; j++) {
    const x = (j - 27.5) * 0.27;
    const sign = j % 2 ? 1 : -1;
    const y = sign * (1.24 + 0.72 * f.spectrum[j]) * cos(phase);
    const color = j % 2 ? s.side : s.main;
    s.beam(x, 0, -9, x, y, -1.3, 0.084, color, 1.36);
    s.beam(x, y, -1.3, x, 0, 4, 0.074, color, 1.27);
    s.beam(x, 0, 4, x, -0.93, 8, 0.061, color, 0.75);
    s.box(x, y + 2.09, -1.3, 0.06, 4.1, 0.071, s.steel, 0.57);
    s.gem(x, y, -1.3, 0.11, s.hot, 1.64);
    for (let i = 0; i < 14; i++) {
      const z = 4.12 + wrap(i * 0.27 + t * 1.51, 3.78);
      const h = (4 - z) * 0.231 + sign * (i % 2 ? 0.071 : -0.071);
      s.light(x, h, z, 0.29, 0.078, 0.15, i % 4 ? s.fill : s.main, 0.42 + 0.27 * f.high);
    }
  }
  for (const d of [-1, 1]) {
    s.part('drum', 0, -0.71, d === 1 ? -9 : 8, 1.45, 16.75, 1.45, s.steel, 0.67, 0, 0, half);
    s.box(d * 7.94, 0, -0.5, 0.66, 1.05, 19, s.steel, 0.96);
    s.light(d * 7.94, 0.61, -0.5, 0.11, 0.05, 18.94, s.fill, 2.21);
  }
};

/** A twelve-blade iris. Iridescent plates slide tangentially over a deep lens. */
export const aperture: Paint = (s, f, t) => {
  s.grade(83, 153, 16, 54);
  s.view(1.75 * sin(t * 0.73), 0.66 * cos(t * 0.95), 11.7, 0, 0, 0, 54 + f.mid * 4, t * 0.084);
  const opening = 1.15 + 0.59 * sin(t * 1.44) + 1.18 * s.hit;
  s.ring(0, 0, 0.76, 4.67, s.steel, 0.81, 0, 0, 0, true);
  s.ring(0, 0, 1.14, 4.62, s.main, 1.34);
  s.ring(0, 0, 0.44, 4.22, s.side, 1.63);
  dial(s, 0, 0, 1, 5.42, -0.32 * t, s.side, 120, 0.88);
  for (let j = 0; j < 12; j++) {
    const a = j * PI / 6 + opening * 0.33;
    const u = cos(a), v = sin(a);
    const r = (opening + 4.61) / 2;
    const x = r * u - v * 1.38, y = r * v + u * 1.38;
    s.part('panel', x, y, 0.3, 4.61 - opening, 3.51, 0.08, j % 3 ? s.steel : s.fill, 0.53, -0.16, 0, a);
    s.beam(opening * u + v * 0.31, opening * v - u * 0.31, 0.64,
      opening * u - v * 2.96, opening * v + u * 2.96, 0.24, 0.043, s.side, 1.67 + f.high);
    s.gem(x, y, 0.46, 0.092, s.main, 1.51);
  }
  s.sphere(0, 0, -3.62, 3.2, s.side, 0.86);
  s.halo(0, 0, -0.23, 5.41, s.main, 0.83 + 1.1 * f.kick);
  s.halo(0, 0, -0.11, 4.61, s.hot, 2.41, 2.48, true);
  for (let i = 0; i < 14; i++) s.ring(0, 0, -0.68 - 0.66 * i, 3.31, s.fill, 0.39 + 0.6 * f.bass);
};

/** Carbide cutting edges and chips ejected tangentially at the contact point. */
export const drillBit: Paint = (s, f, t) => {
  s.grade(-53, 112, 15, 65);
  s.view(8.22 * sin(t * 0.78), 0.55 + 1.47 * cos(t), 10.51, 0, 0, 0, 61 + s.hit * 4, 0.82 + 0.22 * sin(t * 0.92));
  const tip = -3.67 - s.hit * 0.44;
  const turn = t * 8.46;
  s.part('drum', 0, tip + 7.41, 0, 1.83, 12.46, 1.83, s.steel, 0.79);
  s.part('pike', 0, tip + 0.88, 0, 2.36, 1.78, 2.36, s.steel, 1.37, PI, turn);
  for (let j = 0; j < 3; j++) {
    const helix = s.surface(j, 142, 5);
    let xx = 0, yy = 0, zz = 0;
    for (let i = 0; i < 142; i++) {
      const a = i * 0.143 + turn + j * TAU / 3;
      const z = sin(a), x = cos(a), y = tip + 0.8 + i * 0.073;
      const r = min(1, 0.42 + i * 0.046);
      for (let k = 0; k < 5; k++) {
        const radius = (0.82 + 0.21 * k) * r;
        helix.point(i, k, radius * x, y + k * 0.069, radius * z, k > 2 ? s.steel : s.fill, 0.82);
      }
      const p = x * 1.67 * r, q = z * 1.67 * r;
      if (i) s.beam(xx, yy, zz, p, y + 0.28, q, 0.063, j === 2 ? s.side : s.main, 1.67 + f.kick);
      xx = p; yy = y + 0.28; zz = q;
    }
  }
  platform(s, -3.76, 5.65, s.side, -0.16 * t);
  s.halo(0, -3.21, 0, 9.1, s.side, 1.48 + 1.34 * f.bass);
  for (let k = 0; k < 215; k++) {
    const u = wrap(1.7 * t + k * 0.1387);
    const a = k * 2.4 + t * 0.83;
    const r = 0.72 + u * (2.5 + 7.21 * hash(k));
    const h = -3.53 + u * (1 - u) * (3 + hash(k + 19) * 16);
    s.part('triangle', r * cos(a), h, r * sin(a), 0.11, 0.33, 0.17, k % 3 ? s.side : s.steel, 2.13 * (1 - u), u * 15, a);
  }
};

/** Twisted copper conductors and a three-phase alternator. */
export const dynamo: Paint = (s, f, t) => {
  s.grade(-48, 136, 18, 64);
  s.view(5.8 * sin(0.66 * t), 2.24 * cos(t), 12, 0, 0, 0, 54 + s.hit * 5, 0.31 * t);
  const rotor = t * 4.22;
  s.part('drum', 0, 0, 0, 4.1, 2.4, 4.1, s.steel, 0.64, half);
  s.ring(0, 0, 1.31, 1.85, s.main, 1.88);
  dial(s, 0, 0, 1.27, 1.35, rotor, s.side, 48, 1.64);
  for (let k = 0; k < 12; k++) {
    const a = TAU * k / 12;
    const x = cos(a), y = sin(a);
    const gain = pow(0.5 + 0.5 * cos(3 * (a - rotor)), 5);
    s.part('panel', 3.76 * x, 3.76 * y, 0, 2.93, 0.83, 1.71, s.steel, 0.53, 0, 0, a);
    for (let i = 0; i < 12; i++) {
      const r = 2.87 + i * 0.16;
      s.ring(r * x, r * y, 0, 0.94, s.side, 0.85 + 1.16 * gain, 0, half, a, true);
      if (i % 3 === 0) s.ring(r * x, r * y, 0, 1.06, s.side, 0.41 + 2.4 * gain + f.high, 0, half, a);
    }
    s.light(1.71 * cos(a + rotor), 1.71 * sin(a + rotor), 1.41, 1.47, 0.24, 0.2, k % 3 ? s.main : s.fill, 1.84, 0, 0, a + rotor);
    s.halo(x * 2.72, y * 2.72, 1.41, 3.01, s.main, gain * (1.25 + s.hit));
  }
  s.sphere(0, 0, 1.48, 0.75, s.steel, 1.38);
  s.ring(0, 0, -1.36, 5.62, s.fill, 1.04 + f.snare);
};
