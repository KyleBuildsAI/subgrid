import { TAU, PI, half, sin, cos, sqrt, pow, min, wrap, hash, type Paint, type Tint, type StudioScene } from './studio';
import { platform, dial } from './scenery';

/** Spur gears of equal pitch. Adjacent gears have inverse tooth-count velocities
 * and a half-tooth offset at their common tangent. */
function gear(s: StudioScene, x: number, y: number, z: number, teeth: number, phase: number, c: Tint): void {
  const r = teeth / 12;
  const wheel = teeth === 36 ? 'gear36' : teeth === 28 ? 'gear28' : 'gear20';
  s.part(wheel, x, y, z, 1, 1, 1, s.steel, teeth === 36 ? 0.58 : 0.46, 0, 0, phase,
    teeth === 20 ? 'copper' : 'alloy');
  s.ring(x, y, z + 0.263, r - 0.28, c, 1.53);
  s.part('bearing', x, y, z + 0.29, r * 0.83, 0.39, r * 0.83, s.steel, 0.94, half, 0, phase);
  s.part('drum', x, y, z - 0.2, r * 0.39, 1.81, r * 0.39, s.dark, 0.94, half);
  s.part('bolt', x, y, z + 0.55, r * 0.42, 0.21, r * 0.42, s.steel, 0.94, half, 0, phase);
  for (let i = 0; i < teeth; i += 4) {
    const a = phase + i * TAU / teeth, u = cos(a), v = sin(a);
    const b = r * 0.615;
    s.ring(x + b * u, y + b * v, z + 0.259, r * 0.135, c, 1.19);
    s.light(x + u * (r - 0.36), y + v * (r - 0.36), z + 0.266, 0.12, 0.044, 0.018, s.hot, 1.11, 0, 0, a);
    const bolt = a + 2 * TAU / teeth;
    s.part('bolt', x + b * cos(bolt), y + b * sin(bolt), z + 0.26, 0.116 * r, 0.154, 0.116 * r, s.steel, 1.27, half, 0, bolt);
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
  s.part('box', 0, 0, -1.62, 34, 21, 0.79, s.steel, 0.23, 0, 0, 0, 'hull');
  s.part('armillary', 0, 0, -0.81, 17.49, 0.43, 17.49, s.steel, 1.12, half);
  s.part('armillary', 0, 0, -0.82, 11.27, 0.52, 11.27, s.steel, 0.83, half, 0, 0, 'copper');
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
  s.grade(71, -31, 15, 56);
  s.view(2.4 * sin(t * 0.33), 1.6 * cos(t * 0.47), 12.7, 0, 0, 0, 55 + s.hit * 4, -0.22);
  for (let j = 0; j < 3; j++) {
    const r = 2.41 + j * 1.25, a = t * (0.82 + 0.26 * j), b = 0.45 * t + 1.14 * j;
    const c = j === 0 ? s.main : j === 1 ? s.side : s.fill;
    s.part('armillary', 0, 0, 0, r * 2.13, r * 0.16, r * 2.13, s.steel, 1.04, a + half, b, 0,
      j === 1 ? 'copper' : 'alloy');
    s.ring(0, 0, 0, r * 1.04, s.steel, 0.76, a, b, 0, true);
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
        s.part('bearing', x * r, y * r, z * r, 0.33 * r, 0.23 * r, 0.33 * r, s.steel, 1.14, a + half, b);
        s.sphere(x * r, y * r, z * r, 0.089 * r, s.steel, 1.36);
        s.halo(x * l, y * l, z * l, 2.7, c, 1.7, 2.72, true);
      }
    }
  }
  const core = 2.41 + 0.64 * s.hit;
  s.part('sphere', 0, 0, 0, core, core, core, s.steel, 1.27, 0, t * 0.83, 0, 'board');
  s.part('piston', 0, 0, 0, 0.46, 4.22, 0.46, s.steel, 0.74, 0, t * 2.1);
  for (const d of [-1, 1]) s.part('bearing', 0, 1.27 * d, 0, 1.39, 0.38, 1.39, s.steel, 1.09, 0, t, 0, 'copper');
  for (let i = 0; i < 9; i++) s.ring(0, (i - 4) * 0.22, 0, 1.3 + 0.28 * s.hit - (i - 4) ** 2 * 0.023, s.main, 2, half);
  s.halo(0, 0, -5, 24, s.fill, 0.33);
};

/** A cross-section of a firing bank. The wrist pin follows the slider-crank
 * equation, keeping the connecting rod length constant through the whole stroke. */
export const ignition: Paint = (s, f, t) => {
  s.grade(-66, 128, 18, 69);
  s.view(4.36 * sin(t * 0.68), 1.33 * cos(t * 0.71), 13.2, 0, 0.08, 0, 54 + 3 * f.bass, 0.068 * sin(t));
  s.part('box', 0, 0, -2.64, 28, 15, 0.96, s.steel, 0.34, 0, 0, 0, 'hull');
  for (let j = 0; j < 3; j++) {
    s.part('tube', 0, -4.1 - j * 0.41, -0.7, 0.35, 24.1, 0.35, s.steel, 1.11, 0, 0, half, 'copper');
  }
  s.part('drum', 0, -2.38, -0.51, 0.62, 22.91, 0.62, s.steel, 0.69, 0, 0, half);
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 3.18;
    const a = t * 8.84 + i * TAU / 6;
    const u = sin(a) * 1.01, v = cos(a) * 1.01;
    const z = -2.38 + v, y = z + sqrt(3.84 ** 2 - u * u);
    const ignition = pow(0.5 + 0.5 * cos(a), 10);
    s.part('bearing', x, -2.38, 0, 2.79, 0.47, 2.79, s.steel, 0.93, half, 0, -a);
    s.part('drum', x, -2.38, -0.08, 2.26, 0.36, 2.26, s.steel, 0.69, half, 0, -a, 'hull');
    s.part('bolt', x, -2.38, 0.12, 0.61, 0.44, 0.61, s.steel, 1.02, half, 0, -a);
    s.ring(x, -2.38, 0.24, 1.24, s.fill, 1.84);
    s.beam(x + u, z, 0.51, x, y, 0.51, 0.39, s.steel, 1.12, true);
    s.beam(x + u, z, 0.812, x, y, 0.812, 0.068, s.main, 2.11);
    s.part('bearing', x + u, z, 0.59, 0.97, 0.78, 0.97, s.steel, 1.13, half);
    s.part('bolt', x + u, z, 0.89, 0.52, 0.35, 0.52, s.steel, 0.81, half, 0, a);
    s.ring(x + u, z, 1.03, 0.29, s.side, 1.43);
    s.part('piston', x, y, 0.24, 2.21, 1.47, 2.21, s.steel, 1.12);
    s.part('bearing', x, y - 0.26, 1.31, 0.59, 0.24, 0.59, s.steel, 1.1, half);
    s.part('bolt', x, y - 0.26, 1.38, 0.32, 0.19, 0.32, s.steel, 0.97, half, 0, 0, 'copper');
    s.ring(x, y + 0.31, 0.24, 1.11, s.main, 1.87, half);
    s.part('panel', x, 4.66, 0, 3.1, 0.87, 2.06, s.steel, 0.77, 0, 0, 0, 'hull');
    s.part('piston', x, 4.14, 0.41, 0.41, 0.84, 0.41, s.steel, 1.17);
    s.shaft(x, 3.71, 0.41, x, y + 0.74, 0.41, 3.61, s.side, ignition * 2.17);
    for (const d of [-1, 1]) {
      s.part('box', x + 1.32 * d, 1.94, 0.37, 0.29, 4.48, 1.86, s.steel, 0.77, 0, 0, 0, 'hull');
      s.part('bolt', x + d, 4.65, 1.06, 0.29, 0.24, 0.29, s.steel, 1.11, half);
      s.part('piston', x + d * 0.62, 4.19 + 0.11 * sin(a + d), 0.44, 0.31, 0.64, 0.31,
        s.steel, 0.87, 0, 0, 0.26 * d);
      for (let j = 0; j < 6; j++) s.box(x + d * 1.37, 1.35 + j * 0.51, 0.53, 0.31, 0.19, 1.94, s.steel, 0.89);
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
  s.grade(71, -33, 14, 54);
  s.view(4.73 * sin(t * 0.64), 6.64 + 1.21 * cos(t * 0.53), 10.7, 0, -0.31, 0, 61, 0.36 + 0.13 * cos(t));
  const phase = 3.43 * t;
  const px = sin(phase) * 7;
  s.part('box', 0, -2.44, 0, 19, 0.48, 22, s.steel, 0.21, 0, 0, 0, 'hull');
  s.part('hull', px, 0, 0, 0.86, 0.61, 2.49, s.steel, 1.43, 0, half, 0, 'copper');
  s.part('spool', px, 0.18, 0, 0.49, 1.34, 0.49, s.steel, 1.24, 0, 0, half);
  s.beam(px, 0.23, 0, cos(phase) > 0 ? -7.71 : 7.71, 0, 0.04, 0.062, s.hot, 1.91);
  for (let i = 0; i < 6; i++) {
    s.part('spool', 0, 1.51 - 0.31 * i, -5.14 - i * 0.67, 0.38, 16.31, 0.38,
      s.steel, 0.74, t, 0, half, i % 2 ? 'copper' : 'alloy');
  }
  s.halo(px, 0, 0, 6.12, s.fill, 1.3 + f.bass, 1.14, true);
  for (let j = 0; j < 56; j++) {
    const x = (j - 27.5) * 0.27;
    const sign = j % 2 ? 1 : -1;
    const y = sign * (1.24 + 0.72 * f.spectrum[j]) * cos(phase);
    const color = j % 2 ? s.side : s.main;
    s.beam(x, 0, -9, x, y, -1.3, 0.072, color, 0.92);
    s.beam(x, y, -1.3, x, 0, 4, 0.071, color, 0.76);
    s.beam(x, 0, 4, x, -0.93, 8, 0.061, color, 0.75);
    s.box(x, y + 2.09, -1.3, 0.06, 4.1, 0.071, s.steel, 0.57);
    s.part('tyre', x, y, -1.3, 0.088, 0.19, 0.13, s.steel, 1.26);
    s.part('bolt', x, y + 4.11, -1.3, 0.17, 0.26, 0.17, s.steel, 1.16);
    s.gem(x, y, -1.3, 0.078, s.hot, 1.64);
    for (let i = 0; i < 14; i++) {
      const z = 4.12 + wrap(i * 0.27 + t * 1.51, 3.78);
      const h = (4 - z) * 0.231 + sign * (i % 2 ? 0.071 : -0.071);
      const stitch = (i * 2 + j) % 13;
      const color = stitch < 3 ? s.hot : stitch < 6 ? s.side : i % 4 ? s.fill : s.main;
      s.part('tube', x, h, z, 0.121, 0.294, 0.121, color, 0.64 + 0.31 * f.high, 0, 0, half);
    }
  }
  for (const d of [-1, 1]) {
    const z = d === 1 ? -9 : 8;
    s.part('spool', 0, -0.71, z, 1.79, 17.53, 1.79, s.steel, 0.92, 0, 0, half);
    for (let k = 0; k < 9; k++) {
      const a = k * TAU / 9 - t * 2.09;
      s.beam(-7.06, -0.71 + 0.67 * sin(a), z + 0.67 * cos(a), 7.06, -0.71 + 0.67 * sin(a),
        z + 0.67 * cos(a), 0.041, s.side, 1.42);
    }
    for (const side of [-1, 1]) {
      s.part('bearing', side * 8.25, -0.71, z, 2.19, 0.77, 2.19, s.steel, 1.06, 0, 0, half);
      s.part('bolt', side * 8.72, -0.71, z, 0.84, 0.71, 0.84, s.steel, 1.04, 0, 0, half, 'copper');
    }
    s.box(d * 7.94, 0, -0.5, 0.66, 1.05, 19, s.steel, 0.96);
    s.light(d * 7.94, 0.61, -0.5, 0.11, 0.05, 18.94, s.fill, 2.21);
  }
};

/** A twelve-blade iris. Iridescent plates slide tangentially over a deep lens. */
export const aperture: Paint = (s, f, t) => {
  s.grade(67, -48, 16, 54);
  s.view(1.75 * sin(t * 0.73), 0.66 * cos(t * 0.95), 11.7, 0, 0, 0, 54 + f.mid * 4, t * 0.084);
  const opening = 1.15 + 0.59 * sin(t * 1.44) + 1.18 * s.hit;
  s.part('armillary', 0, 0, 0.64, 10.47, 0.95, 10.47, s.steel, 0.89, half);
  s.part('armillary', 0, 0, 0.44, 9.41, 0.65, 9.41, s.steel, 0.74, half, 0, 0, 'copper');
  s.ring(0, 0, 0.76, 4.67, s.steel, 0.81, 0, 0, 0, true);
  s.ring(0, 0, 1.14, 4.62, s.main, 1.34);
  s.ring(0, 0, 0.44, 4.22, s.side, 1.63);
  dial(s, 0, 0, 1, 5.42, -0.32 * t, s.side, 120, 0.88);
  for (let j = 0; j < 12; j++) {
    const a = j * PI / 6 + opening * 0.33;
    const u = cos(a), v = sin(a);
    // Radius of the outer edge follows the lens barrel. The slope in depth
    // lets each vane slide under its neighbour throughout the entire stroke.
    const vane = s.surface(j, 25, 12, 'foil');
    const low = -opening * 0.32;
    const high = sqrt(4.78 ** 2 - opening ** 2);
    let prevX = 0, prevY = 0, prevZ = 0;
    for (let i = 0; i <= 24; i++) {
      const p = i / 24, along = low + (high - low) * p;
      const end = sqrt(4.84 ** 2 - along ** 2), edge = opening - 0.18 * sin(p * PI);
      for (let k = 0; k < 12; k++) {
        const w = k / 11, r = edge + (end - edge) * w;
        const x = u * r - v * along, y = v * r + u * along;
        const z = 0.56 - 0.54 * p - 0.071 * cos(w * PI);
        vane.point(i, k, x, y, z, s.mix(s.steel, s.side, 0.17 * (j % 3) + w * 0.39),
          k < 1 ? 1.31 : 0.37 + 0.25 * (1 - w));
        if (!k) {
          if (i) s.beam(prevX, prevY, prevZ + 0.016, x, y, z + 0.016, 0.038, s.side, 1.27 + f.high);
          prevX = x; prevY = y; prevZ = z;
        }
      }
    }
    s.part('bolt', 5.02 * u, 5.02 * v, 1.12, 0.26, 0.18, 0.26, s.steel, 1.13, half, 0, a);
    s.part('iris', u * 4.37 - v * 0.53, v * 4.37 + u * 0.53, 0.88, 0.53, 1.21, 0.08,
      s.steel, 0.71, 0, 0, a, 'copper');
  }
  s.part('sphere', 0, 0, -3.62, 6.74, 6.74, 6.4, s.steel, 1.12, 0, 0, 0, 'lens');
  s.halo(0, 0, -0.23, 4.81, s.main, 0.23 + 0.53 * f.kick);
  s.halo(0, 0, -0.11, 2.53, s.hot, 1.21, 1.63, true);
  for (let i = 0; i < 14; i++) s.ring(0, 0, -0.68 - 0.66 * i, 3.31, s.fill, 0.39 + 0.6 * f.bass);
};

/** Carbide cutting edges and chips ejected tangentially at the contact point. */
export const drillBit: Paint = (s, f, t) => {
  s.grade(-53, 112, 15, 65);
  s.view(8.22 * sin(t * 0.78), 0.55 + 1.47 * cos(t), 10.51, 0, 0, 0, 61 + s.hit * 4, 0.82 + 0.22 * sin(t * 0.92));
  const tip = -3.67 - s.hit * 0.44;
  const turn = t * 8.46;
  s.part('drill', 0, tip + 5.66, 0, 2.65, 11.32, 2.65, s.steel, 1.16, 0, turn);
  s.part('piston', 0, tip + 11.41, 0, 3.33, 2.61, 3.33, s.steel, 1.13, 0, turn);
  s.part('bearing', 0, tip + 10.43, 0, 3.77, 0.69, 3.77, s.steel, 0.9, 0, turn, 0, 'copper');
  for (let k = 0; k < 8; k++) {
    const a = k * TAU / 8 - turn;
    s.part('bolt', 1.53 * cos(a), tip + 10.08, 1.53 * sin(a), 0.31, 0.26, 0.31, s.steel, 1.12, PI);
  }
  for (let j = 0; j < 3; j++) {
    const helix = s.surface(j, 142, 5);
    let xx = 0, yy = 0, zz = 0;
    for (let i = 0; i < 142; i++) {
      const a = -(0.8 + i * 0.073) * 20.16 / 11.32 - turn + j * TAU / 3;
      const z = sin(a), x = cos(a), y = tip + 0.8 + i * 0.073;
      const r = min(1, 0.73 + i * 0.046);
      for (let k = 0; k < 5; k++) {
        const radius = (0.82 + 0.21 * k) * r;
        helix.point(i, k, radius * x, y + k * 0.069, radius * z, k > 2 ? s.steel : s.fill, 0.49);
      }
      const p = x * 1.67 * r, q = z * 1.67 * r;
      if (i) s.beam(xx, yy, zz, p, y + 0.28, q, 0.063, j === 2 ? s.side : s.main, 1.67 + f.kick);
      xx = p; yy = y + 0.28; zz = q;
    }
  }
  platform(s, -3.76, 5.65, s.side, -0.16 * t);
  s.part('bearing', 0, -3.71, 0, 4.82, 0.39, 4.82, s.steel, 0.87);
  for (let i = 0; i < 16; i++) {
    const a = i * TAU / 16;
    s.part('bolt', 3.47 * cos(a), -3.68, 3.47 * sin(a), 0.41, 0.26, 0.41, s.steel, 1.31);
  }
  s.halo(0, -3.21, 0, 9.1, s.side, 1.48 + 1.34 * f.bass);
  for (let k = 0; k < 215; k++) {
    const u = wrap(1.7 * t + k * 0.1387);
    const a = k * 2.4 + t * 0.83;
    const r = 0.72 + u * (2.5 + 7.21 * hash(k));
    const h = -3.53 + u * (1 - u) * (3 + hash(k + 19) * 16);
    s.part('quill', r * cos(a), h, r * sin(a), 0.092, 0.34, 0.13, k % 3 ? s.side : s.steel, 2.13 * (1 - u), u * 15, a, 0, 'copper');
  }
};

/** Twisted copper conductors and a three-phase alternator. */
export const dynamo: Paint = (s, f, t) => {
  s.grade(-48, 136, 18, 64);
  s.view(5.8 * sin(0.66 * t), 2.24 * cos(t), 12, 0, 0, 0, 54 + s.hit * 5, 0.31 * t);
  const rotor = t * 4.22;
  s.part('box', 0, 0, -3, 31, 21, 0.43, s.steel, 0.19, 0, 0, 0, 'board');
  s.part('armillary', 0, 0, -0.17, 11.65, 2.12, 11.65, s.steel, 0.86, half, 0, 0, 'hull');
  s.part('bearing', 0, 0, -0.12, 4.26, 2.41, 4.26, s.steel, 1.06, half, 0, rotor);
  s.part('piston', 0, 0, 0, 2.62, 2.74, 2.62, s.steel, 0.83, half, 0, rotor, 'hull');
  s.ring(0, 0, 1.31, 1.85, s.main, 1.88);
  dial(s, 0, 0, 1.27, 1.35, rotor, s.side, 48, 1.64);
  for (let k = 0; k < 12; k++) {
    const a = TAU * k / 12;
    const x = cos(a), y = sin(a);
    const gain = pow(0.5 + 0.5 * cos(3 * (a - rotor)), 5);
    s.part('panel', 3.76 * x, 3.76 * y, 0, 2.93, 0.82, 1.46, s.steel, 0.48, 0, 0, a, 'hull');
    s.part('bolt', 5.56 * x, 5.56 * y, 0.97, 0.32, 0.24, 0.32, s.steel, 1.24, half, 0, a);
    for (const r of [2.67, 4.86]) s.part('armillary', r * x, r * y, 0, 2.14, 0.17, 2.14, s.steel, 1.12, 0, 0, a - half);
    for (let i = 0; i < 12; i++) {
      const r = 2.87 + i * 0.16;
      s.part('tyre', r * x, r * y, 0, 0.94, 0.94, 0.91, s.steel, 0.51 + 0.65 * gain, 0, half, a, 'copper');
      if (i % 3 === 0) s.ring(r * x, r * y, 0, 1.06, s.side, 0.41 + 2.4 * gain + f.high, 0, half, a);
    }
    s.part('impeller', 1.73 * cos(a + rotor), 1.73 * sin(a + rotor), 1.39, 1.21, 1.12, 0.72, s.steel,
      0.74, 0.37, 0, a + rotor);
    s.light(1.71 * cos(a + rotor), 1.71 * sin(a + rotor), 1.41, 0.63, 0.16, 0.14, k % 3 ? s.main : s.hot, 1.42, 0, 0, a + rotor);
    s.halo(x * 2.72, y * 2.72, 1.41, 3.01, s.main, gain * (1.25 + s.hit));
  }
  s.part('bearing', 0, 0, 1.59, 1.99, 0.82, 1.99, s.steel, 1.13, half);
  s.part('bolt', 0, 0, 1.89, 1.13, 0.52, 1.13, s.steel, 1.16, half, 0, rotor);
  s.ring(0, 0, 2.14, 0.46, s.hot, 2.17);
  s.ring(0, 0, -1.36, 5.62, s.fill, 1.04 + f.snare);
};
