import { TAU, PI, sin, cos, abs, sqrt, pow, max, wrap, hash, bell, ease, type Paint, type Tint, type StudioScene } from './studio';
import { sun } from './scenery';

/** Sail between two intertwined chains and their illuminated cross-links. */
export const helix: Paint = (s, f, t) => {
  s.grade(139, 86, 15, 63);
  const spin = t * 1.84;
  s.view(2.45 * sin(0.64 * t), 2.72 * cos(0.61 * t), 8.33, 0, 0, -5, 74 + 7 * s.hit, -0.61 * t);
  const length = 52 * 1.31;
  for (let i = 0; i < 52; i++) {
    const z = 11 - wrap(i * 1.31 - 13.9 * t, length);
    const a = i * TAU / 13 + spin;
    const x = 4.65 * cos(a), y = 4.65 * sin(a);
    const signal = 0.47 + 0.67 * f.spectrum[i] + 0.26 * cos(1.73 * i + 3 * t);
    for (const d of [-1, 1]) {
      const c = d > 0 ? s.main : s.side;
      s.sphere(x * d, y * d, z, 0.52 + 0.16 * f.bass, c, 1.17);
      s.halo(x * d, y * d, z, 2.47, c, 0.72);
      const next = a + TAU / 13;
      s.beam(x * d, y * d, z, d * 4.65 * cos(next), d * 4.65 * sin(next), z - 1.31, 0.22, c, 1.29);
      s.beam(x * d, y * d, z, 0.48 * x * d, 0.48 * y * d, z, 0.19, s.steel, 1.18, true);
      for (let k = 1; k <= 4; k++) s.gem(x * k * d / 10, y * k * d / 10, z, 0.117 + 0.11 * signal, c, signal * 1.93);
    }
  }
  s.halo(0, 0, -33, 53.8, s.fill, 0.47);
};

/** Spreading fans of hard coral. Each fork grows out of the tip of its parent. */
function branch(s: StudioScene, t: number, x: number, y: number, z: number, heading: number, tilt: number,
  size: number, level: number, seed: number, c: Tint, sway: number): void {
  const a = heading + sway * sin(t * 1.43 + seed) * 0.15;
  const u = x + size * sin(a) * cos(tilt), v = y + size * cos(a) * cos(tilt), w = z + size * sin(tilt);
  s.beam(x, y, z, u, v, w, size * 0.27, c, 0.71, true);
  s.gem(u, v, w, size * 0.164, c, 0.69);
  if (level > 0) {
    for (const dir of [-1, 1]) {
      const n = seed * 2 + (dir < 0 ? 1 : 2);
      branch(s, t, u, v, w, a * 0.71 + dir * (0.34 + 0.72 * hash(n)), tilt * 0.74 + 0.74 * (hash(31 + n) - 0.5),
        size * (0.64 + 0.27 * hash(n * 6)), level - 1, n, c, sway);
    }
  } else {
    s.gem(u, v, w, size * 0.241, s.mix(c, s.hot, 0.33), 1.16 + 0.44 * sin(3.1 * t + seed));
    s.halo(u, v, w, 0.94, c, 0.26 + 0.18 * cos(t * 1.91 + seed));
  }
}

export const coral: Paint = (s, f, t) => {
  s.grade(128, -51, 14, 52);
  s.view(2.76 * sin(t * 0.37), 0.53 + 0.84 * cos(t * 0.47), 10.4, 0, -0.61, -1.31, 56 + f.bass * 3, 0.081 * sin(t * 0.56));
  for (let i = 0; i < 15; i++) {
    const x = (i - 7) * 1.67;
    const z = 1.84 - 8.23 * hash(i);
    const c = i % 3 === 0 ? s.main : i % 3 === 1 ? s.side : s.fill;
    const h = 1.07 + 1.35 * hash(271 + i);
    s.part('rock', x, -4.6, z, 5.72, 3.28, 5.47, s.steel, 0.26, 0.38, i);
    branch(s, t, x, -3.77, z, 0.68 * sin(i), 0.37 * cos(i), h, 4, i * 735, c, 0.48 + f.mid);
  }
  s.halo(0, 6.53, -11.2, 47.3, s.side, 0.52);
  for (let i = 0; i < 20; i++) {
    const x = (i - 10) * 1.6;
    s.shaft(x, 12, -11, x - 5 + sin(t + i), -4, -7, 5.14, s.fill, 0.21 * hash(i));
  }
  for (let k = 0; k < 196; k++) s.gem(23 * (hash(k + 3) - 0.5) + sin(k + t), wrap(hash(k) * 16 + t * 1.17, 16) - 5.47,
    6.45 - 21 * hash(k + 46), 0.017 + 0.033 * hash(k + 44), s.steel, 1.12);
};

/** Overlapping whorls unfurl at the golden angle. A raised central vein catches the light. */
export const bloom: Paint = (s, f, t) => {
  s.grade(151, -69, 22, 62);
  s.view(5.28 * sin(t * 0.41), 10.21 + 0.74 * cos(t * 0.43), 8.9, 0, 0, 0.38, 54 + 3 * s.hit, -0.17 + 0.081 * sin(t));
  for (let i = 0; i < 38; i++) {
    const petal = s.surface(i, 13, 7);
    const a = i * 2.39996323 + 0.13 * sin(i + t);
    const l = 1.68 + 4.03 * sqrt(i / 38);
    const tilt = 0.62 + 0.37 * cos(1.28 * t + i / 14) + 0.29 * f.bass;
    for (let j = 0; j < 13; j++) {
      const p = j / 12;
      const radius = 0.38 + p * l * (0.76 + 0.26 * tilt);
      const width = l * (0.026 + 0.28 * pow(sin(p * PI), 0.53));
      const angle = a + p * (0.11 + 0.11 * tilt);
      for (let k = 0; k < 7; k++) {
        const u = (k - 3) / 3;
        const x = cos(angle) * radius - sin(angle) * u * width;
        const y = sin(angle) * radius + cos(angle) * u * width;
        const z = (1 - p) * 0.21 + sin(PI * p) * 0.36 + tilt * p * p * 3.78 - i * 0.052 + width * u * u * 0.62;
        const c = s.mix(i < 14 ? s.fill : s.side, s.hot, p * p * 0.46);
        petal.point(j, k, x, y, z, c, (k === 3 ? 1.26 : 0.61) + 0.27 * f.spectrum[i]);
      }
    }
  }
  for (let i = 0; i < 124; i++) {
    const r = 0.067 * sqrt(i), a = 2.39996323 * i;
    s.gem(cos(a) * r, sin(a) * r, 1.21 - r * r * 0.7, 0.063, s.hot, 0.53 + 0.81 * hash(i));
  }
  for (let j = 0; j < 26; j++) {
    const a = TAU * j / 26 + 0.31 * t;
    const radius = 0.88 + 0.36 * sin(3 * a + t);
    const x = radius * cos(a), y = radius * sin(a);
    const z = 1.81 + 0.33 * cos(j * 2.31 + t);
    s.beam(0.45 * x, 0.45 * y, 0.47, x, y, z, 0.043, s.main, 1.35);
    s.gem(x, y, z, 0.126, s.hot, 1.71);
  }
  s.halo(0, 0, -2, 19, s.side, 0.27);
};

/** Four strands connect rotating relay nodes. Packets split at a node and race to the next. */
export const synapse: Paint = (s, f, t) => {
  s.grade(84, 148, 19, 78);
  const a = 0.62 * t;
  s.view(10 * sin(a), 3.2 * cos(a), 10 * cos(a), 0, 0, 0, 73 + 6 * s.hit, 0.22 * t);
  const nodes: [number, number, number][] = [];
  for (let i = 0; i < 71; i++) {
    const p = i * 2.39996323 + 0.14 * sin(t * 0.89 + i);
    const y = (i - 35) / 35;
    const r = (3.41 + 3.62 * hash(i)) * sqrt(max(0, 1 - y * y));
    const pt: [number, number, number] = [r * cos(p), 6.45 * y, r * sin(p)];
    nodes.push(pt);
    const c = i % 3 ? s.side : s.main;
    const v = f.spectrum[i] + bell(6 * (wrap(t * 1.58 + 0.09 * i) - 0.5));
    s.gem(...pt, 0.101 + 0.16 * v, c, 1.69 + v);
    s.halo(...pt, 2.21, c, 0.52 + v * 0.58);
  }
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i];
    for (const gap of [5, 8, 13, 21]) {
      const q = nodes[(i + gap) % nodes.length];
      const u = wrap(t * (1.15 + hash(i)) + i * 1.62 + gap * 0.41);
      const c = gap < 13 ? s.side : s.fill;
      s.beam(...p, ...q, 0.021, c, 0.58 + f.high * 0.21);
      s.gem(p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1]), p[2] + u * (q[2] - p[2]), 0.056, s.hot, 2.4);
    }
  }
};

/** A banking murmuration. The paired wings follow the tangent of each flight path. */
export const flock: Paint = (s, f, t) => {
  s.grade(-49, 109, 27, 107);
  s.view(3 * sin(t * 0.49), 1.56 * cos(t), 13.6, 0, 0, -4, 66 + 5 * s.hit, -0.18 * cos(t * 0.71));
  sun(s, -17, 7, -64, 10.7, s.side, 0.75);
  s.halo(0, -4, -44, 97, s.fill, 0.44, 28);
  for (let i = 0; i < 493; i++) {
    const r = 6.16 + 5.71 * hash(i) + s.hit;
    const a = TAU * hash(i + 511) + t * (0.87 + 0.22 * hash(i + 9));
    const x = r * cos(a), y = 3.16 * sin(2 * a + 0.76 * t) + 3.1 * (hash(i + 247) - 0.5);
    const z = -2.81 + r * sin(a);
    const flap = sin(t * (11.94 + 4 * hash(i)) + i);
    const span = 0.28 + 0.21 * hash(i * 32);
    const c = i % 3 === 0 ? s.hot : i % 3 === 1 ? s.main : s.fill;
    const rise = 0.61 * cos(2 * a + 0.76 * t);
    for (const d of [-1, 1]) {
      const tipX = x + span * (d * cos(a) + 0.57 * sin(a));
      const tipY = y + span * (flap * 0.71 - 0.28 * d - 0.57 * rise);
      const tipZ = z + span * (d * sin(a) - 0.57 * cos(a));
      s.beam(x, y, z, tipX, tipY, tipZ, 0.054, c, 0.78 + 0.37 * f.mid);
    }
    s.beam(x, y, z, x + 0.46 * sin(a), y - 0.46 * rise, z - 0.46 * cos(a), 0.079, s.steel, 1.12);
  }
  for (let i = 0; i < 48; i++) {
    const x = i * 2.46 - 58.36;
    s.part('rock', x, -18.6, -21 - 16 * hash(i), 10, 14.2 + 16.42 * hash(i + 54), 9, s.dark, 0.83, 0, i);
  }
};

/** A ray gliding above the rippled seabed. The travelling wave starts at the
 * shoulders and takes almost half a cycle to reach the tapered wingtips. */
export const manta: Paint = (s, f, t) => {
  s.grade(91, 143, 14, 57);
  const phase = t * 1.88;
  s.view(4.8 * sin(0.27 * t), 6.9 + 2.1 * cos(0.46 * t), 9.46, 0, -0.51, -0.8, 57 + f.mid * 3, 0.073 * cos(t));
  const ray = s.surface(0, 65, 23);
  for (let i = 0; i < 65; i++) {
    const u = (i - 32) / 32, a = abs(u);
    const x = u * 6.8;
    const chord = 0.038 + 5.68 * pow(1 - a, 1.33);
    for (let j = 0; j < 23; j++) {
      const v = j / 22;
      const lift = sin(phase - a * 2.91 + v * 1.14) * a ** 1.49 * (1.95 + f.sub);
      const y = 0.68 * sin(v * PI) * (1 - a) + 0.35 * cos(phase) + lift;
      const z = (v - 0.5) * chord + 0.69 * a - 0.16;
      const markings = j === 0 || j === 22 ? 1.41 : 0.52 + 0.29 * pow(sin(u * 22 + v * 4), 4);
      const c = a < 0.21 ? s.fill : j < 3 || j > 19 ? s.main : s.side;
      ray.point(i, j, x, y, z, c, markings);
      if (j === 16 && i % 2 === 0) s.gem(x, y + 0.048, z, 0.062, s.hot, 1.31);
    }
  }
  const y = 0.35 * cos(phase);
  s.part('sphere', 0, y + 0.15, 0, 2.62, 0.99, 4.93, s.fill, 0.82);
  for (const d of [-1, 1]) {
    s.part('sphere', d * 0.83, y + 0.15, 1.97, 0.48, 0.58, 1.79, s.side, 0.75, -0.15, -0.22 * d);
    s.sphere(d * 0.94, y + 0.33, 1.79, 0.098, s.hot, 2.4, true);
  }
  let px = 0, py = y;
  for (let j = 1; j <= 45; j++) {
    const p = j / 45;
    const x = 1.26 * p * sin(phase - 5 * p);
    const yy = y + 0.74 * p * cos(phase - 5 * p);
    s.beam(px, py, -1.91 - (j - 1) * 0.151, x, yy, -1.91 - j * 0.151, 0.24 - p * 0.22, s.side, 0.93);
    px = x; py = yy;
  }
  const floor = s.surface(1, 46, 55);
  for (let i = 0; i < 46; i++) {
    for (let j = 0; j < 55; j++) {
      const x = i * 0.92 - 21, z = 12 - j * 0.86, v = z + 5.6 * t;
      floor.point(i, j, x, -4.3 + 0.21 * sin(v * 0.71 + sin(x * 0.4)), z, s.side, 0.12 + 0.088 * sin(0.72 * x + 0.62 * v));
    }
  }
  for (let k = 0; k < 221; k++) {
    s.gem((hash(k) - 0.5) * 28, -2.31 + 6 * hash(k + 51), 9 - wrap(41 * hash(k + 111) + t * 5.85, 41), 0.022, s.side, 0.87);
  }
  s.halo(0, 6, -11, 26, s.side, 0.49);
};

/** A cycle of germination, unfolding leaves and falling seeds. */
export const sprout: Paint = (s, f, t) => {
  s.grade(-51, 89, 19, 65);
  s.view(6.65 * sin(t * 0.26), 2.41 + 1.69 * sin(t * 0.45), 13.3, 0, 0.64, 0, 57 + 3 * s.hit, 0.082 * sin(t * 0.61));
  const y = -4.17;
  s.sphere(0, -9.26, 0, 5.3, s.dark, 0.62);
  for (let j = 0; j < 17; j++) {
    const phase = wrap(0.086 * t + j * 0.61803);
    const life = ease(phase * 4.81) * (1 - ease((phase - 0.84) / 0.16));
    const phi = j * 2.39996323;
    let x0 = 0, y0 = y, z0 = 0;
    const height = 4.28 + 4.91 * hash(j * 13);
    for (let i = 1; i <= 14; i++) {
      const p = i / 14;
      const r = (1.79 + 4.13 * hash(13 + j)) * p ** 1.31 * life;
      const a = phi + p * 0.79 + sin(t * 1.33 + j) * 0.14;
      const x = r * cos(a), z = r * sin(a), h = y + life * height * p;
      s.beam(x0, y0, z0, x, h, z, 0.15 - 0.11 * p, s.main, 0.6 + f.mid * 0.28);
      if (i > 3) {
        const tilt = i % 2 ? 0.67 : -0.67;
        const size = 0.025 + 1.21 * life * sin(PI * p);
        const angle = a + tilt;
        s.part('facet', x + 0.38 * size * cos(angle), h + 0.19 * size, z + 0.38 * size * sin(angle), size, 0.13 * size, 0.46 * size,
          i % 3 ? s.main : s.fill, 1.08, tilt, -angle, 0.29);
      }
      x0 = x; y0 = h; z0 = z;
    }
    s.gem(x0, y0, z0, 0.23 * life, s.hot, 1.32 + f.high);
    s.halo(x0, y0, z0, 3.46, s.side, life);
    for (let k = 0; k < 11; k++) {
      const u = wrap(phase * 2 + k * 0.27);
      s.gem(x0 + 3.6 * u * cos(k + t), y0 - u * u * height * life, z0 + u * 2.77 * sin(k), 0.044, s.side, 1.46 * life);
    }
  }
  s.halo(0, -3.27, 0, 12, s.main, 0.37);
};
