import { TAU, PI, half, sin, cos, abs, sqrt, pow, max, wrap, hash, bell, type Paint } from './studio';
import { platform } from './scenery';

/** A single continuous band. The two edges trade places after one circuit. */
export const mobius: Paint = (s, f, t) => {
  s.grade(102, -45, 16, 59);
  s.view(2.3 * cos(0.35 * t), 3.7 * sin(t * 0.42), 12.9, 0, 0, 0, 53 + f.sub * 3.4, -0.31 + t * 0.087);
  const strip = s.surface(0, 192, 19);
  for (let k = 0; k < 19; k++) {
    let u = 0, v = 0, w = 0;
    const offset = (k - 9) * (0.161 + 0.037 * f.bass);
    for (let i = 0; i < 192; i++) {
      const a = TAU * i / 191, phase = 1.5 * a + t * 0.68;
      const r = 3.71 + offset * cos(phase) + 0.43 * sin(3 * a - t);
      const x = r * cos(a), y = r * sin(a) * 0.76;
      const z = 1.34 * sin(2 * a - t * 0.63) + offset * sin(phase);
      const sweep = bell(6 * (wrap(i / 191 - t * 0.49) - 0.5));
      strip.point(i, k, x, y, z, s.mix(s.side, s.main, abs(offset) / 1.91), 0.64 + sweep * 0.61);
      if (i && k % 3 === 0) s.beam(u, v, w, x, y, z, k % 18 ? 0.023 : 0.071,
        k % 18 ? s.side : s.hot, 1.04 + sweep * 0.97);
      u = x; v = y; w = z;
    }
  }
  s.halo(0, 0, -4, 23, s.fill, 0.136 + 0.12 * s.hit);
};

/** The six struts of an icosahedral tensegrity assembly. */
export const tensegrity: Paint = (s, f, t) => {
  s.grade(153, 86, 14, 67);
  const a = 0.43 * t;
  s.view(12.3 * cos(a), 5.61 * sin(t * 0.67), 12.3 * sin(a), 0, 0, 0, 52 + 3 * s.hit, t * 0.105);
  const points: [number, number, number][] = [];
  for (let k = 0; k < 3; k++) {
    const r = 1.84 + 0.28 * f.spectrum[k * 21] + 0.22 * cos(2 * t + k);
    const h = 3.55 - s.hit * 0.31;
    for (const d of [-1, 1]) {
      for (const tip of [-1, 1]) {
        const p: [number, number, number] = k === 0 ? [r * d, h * tip, 0] : k === 1 ? [0, r * d, h * tip] : [h * tip, 0, r * d];
        points.push(p);
        s.sphere(...p, 0.32, s.steel, 1.22);
        s.halo(...p, 2.93, s.main, 1.32 + f.snare, 3.16, true);
      }
      const p = points.at(-2)!, q = points.at(-1)!;
      s.beam(...p, ...q, 0.36, s.steel, 1.31, true);
      s.beam(p[0] + 0.19, p[1] + 0.19, p[2] + 0.19, q[0] + 0.19, q[1] + 0.19, q[2] + 0.19, 0.06, s.fill, 1.7);
    }
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    for (let j = i + 1; j < points.length; j++) {
      const q = points[j];
      if ((i >> 2) === (j >> 2)) continue;
      if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] <= 0) continue;
      const u = wrap(0.73 * t + hash(i + 17 * j));
      s.beam(...p, ...q, 0.036, (i + j) % 2 ? s.main : s.side, 1.51);
      s.gem(p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1]), p[2] + u * (q[2] - p[2]), 0.092, s.hot, 2.55);
    }
  }
  s.part('facet', 0, 0, 0, 2.37, 2.37, 2.37, s.side, 1.4, t, t * 0.44);
  s.halo(0, 0, 0, 18, s.side, 0.32);
};

/** A nest of balanced tuning forks. The open ends flex at different frequencies. */
export const diapason: Paint = (s, f, t) => {
  s.grade(-48, 127, 18, 57);
  const a = t * 0.52;
  s.view(11.7 * sin(a), 4.21 + 2.2 * cos(t * 0.78), 11.7 * cos(a), 0, -0.03, 0, 59 - s.hit * 3, 0.13 * sin(t));
  platform(s, -3.34, 5.8, s.fill, 0.12 * t);
  for (let j = 0; j < 31; j++) {
    const p = j * TAU / 31;
    const v = f.spectrum[j * 3];
    const r = 4.68 + 0.24 * sin(j * 0.81 + t * 1.34);
    const y = -1.53 + 0.41 * cos(p * 3 + t);
    const x = cos(p) * r, z = sin(p) * r;
    const height = 3.1 + 1.46 * cos(3 * p - 1.53 * t) + v * 2.2;
    s.beam(x, -3.27, z, x, y, z, 0.16, s.steel, 0.83, true);
    s.beam(x - 0.23 * sin(p), y, z + 0.23 * cos(p), x + 0.23 * sin(p), y, z - 0.23 * cos(p), 0.172, s.steel, 1.26, true);
    const spread = 0.21 + (0.036 + v * 0.121) * sin(31 * t + j * 1.5);
    for (const d of [-1, 1]) {
      const xx = x + d * spread * sin(p), zz = z - d * spread * cos(p);
      s.beam(x + 0.23 * d * sin(p), y, z - 0.23 * d * cos(p), xx, y + height, zz, 0.119, s.steel, 0.89, true);
      s.beam(xx, y + height - 0.51, zz, xx, y + height, zz, 0.19, d < 0 ? s.main : s.side, 2.04 + v);
      s.halo(xx, y + height, zz, 1.64, s.side, 0.37 + v);
    }
  }
  for (let j = 0; j < 7; j++) {
    const p = wrap(t * 0.74 + j / 7);
    s.ring(0, 8.1 * p - 3, 0, 0.38 + p * 3.44, s.main, 1.32 * (1 - p), half);
  }
};

/** Both lobes travel through depth. Packets of light chase one another around the crossing. */
export const infinity: Paint = (s, f, t) => {
  s.grade(156, -58, 19, 64);
  s.view(3.51 * cos(t * 0.81), 1.16 * sin(t), 13, 0, 0, 0, 48 + s.hit * 6, 0.23 * sin(t * 1.19));
  for (let j = 0; j < 13; j++) {
    let px = 0, py = 0, pz = 0;
    const c = j % 3 === 0 ? s.main : j % 3 === 1 ? s.side : s.fill;
    for (let i = 0; i <= 154; i++) {
      const a = i / 154 * TAU;
      const b = j * TAU / 13 + sin(a * 2) + a * 4 - t * 4;
      const r = 0.76 + 0.26 * sin(a * 6 - t * 4) + 0.36 * f.spectrum[j * 3];
      const x = 6.38 * sin(a) + r * cos(b) * sin(a);
      const y = 2.27 * sin(2 * a) + r * cos(b) * cos(a);
      const z = 2.21 * cos(a) + r * sin(b);
      const head = bell((wrap(i / 77 - 1.68 * t - j / 13) - 0.5) * 11);
      if (i) s.beam(px, py, pz, x, y, z, 0.044 + 0.101 * head, c, 0.49 + 2.48 * head);
      if (i % 6 === 0) s.halo(x, y, z, 1.45, c, head * 0.91);
      px = x; py = y; pz = z;
    }
  }
  for (let k = 0; k < 188; k++) {
    const p = TAU * wrap(k / 188 - t * 0.43);
    s.part('facet', 6.38 * sin(p), 2.27 * sin(2 * p), 2.21 * cos(p), 0.24, 0.25, 0.32, s.steel, 1.23, p, t + k);
  }
};

/** Dozens of latitude rings carry individual silver mirror tiles. The reflected
 * spots sweep in the opposite direction across a cylindrical dark room. */
export const mirrorBall: Paint = (s, f, t) => {
  s.grade(103, 177, 18, 52);
  s.view(1.29 * cos(t), 1.86 * sin(t * 0.49), 11.51, 0, 0, 0, 55 + s.hit * 3, 0.12 * sin(0.61 * t));
  const r = 3.34 + 0.23 * s.hit;
  const step = PI / 26;
  s.sphere(0, 0, 0, r * 0.97, s.dark, 0.33);
  s.box(0, 6.36, 0, 0.093, 6.13, 0.093, s.steel, 1.44);
  for (let i = 0; i < 26; i++) {
    const b = (i - 12.5) * step, n = max(4, Math.round(52 * cos(b)));
    for (let j = 0; j < n; j++) {
      const a = TAU * j / n + t * 0.82;
      const x = sin(a) * cos(b), y = sin(b), z = cos(a) * cos(b);
      const glint = pow(max(0, 0.84 * z + 0.36 * y - 0.406 * x), 164);
      const c = (j + i) % 7 === 1 ? s.side : i % 3 === 0 ? s.main : s.steel;
      s.box(x * r, y * r, z * r, r * step * 0.94, r * step * 0.93, 0.091, c, 0.78 + 0.39 * hash(j + 17 * i), -b, a);
      if (glint > 0.03) s.halo(x * r, y * r, z * r + 0.12, 6, s.white, 1.84 * glint, 6, true);
    }
  }
  for (let i = 0; i < 232; i++) {
    const a = TAU * (i % 29) / 29 - 0.5 * t + 0.32 * sin(i);
    const x = cos(a) * 13.71, y = 16.44 * sin(i * 18.91 + t * 0.15), z = sin(a) * 13.71 - 11;
    const c = i % 2 ? s.fill : s.side;
    s.halo(x, y, z, 1.03, c, 0.76 + f.high);
    if (i % 5 === 0) s.shaft(0, 0, 0, x, y, z, 1.16, c, 0.32 + 0.28 * f.mid);
  }
  s.halo(0, 0, -3.61, 23.9, s.fill, 0.38);
};

/** A radial origami fold. The crease and valley print differently on the moving paper. */
export const fold: Paint = (s, f, t) => {
  s.grade(-63, 129, 20, 54);
  s.view(3.41 * cos(t * 0.41), 4.37 * sin(t * 0.37), 13.86, 0, 0, 0, 53, -0.23 * t);
  for (let j = 0; j < 3; j++) {
    const petals = s.surface(j, 49, 9);
    for (let i = 0; i <= 48; i++) {
      let px = 0, py = 0, pz = 0;
      const a = TAU * i / 48 + 0.33 * j + sin(0.68 * t + j) * 0.21;
      const valley = i % 2 === 1;
      const fold = 0.71 + 0.38 * sin(4 * a + t * 1.61) + 0.31 * f.bass;
      for (let k = 0; k <= 8; k++) {
        const p = k / 8;
        const r = 0.48 + j * 1.36 + (2.37 + 0.68 * cos(6 * a + t)) * p - (valley ? fold * p : 0);
        const v = a - 0.46 * p * fold;
        const x = r * cos(v), y = r * sin(v), z = 1.28 - j * 1.41 + p * (valley ? -1.07 : 1.45) * fold;
        const c = j === 0 ? s.fill : j === 1 ? s.main : s.side;
        petals.point(i, k, x, y, z, valley ? s.dark : c, valley ? 0.54 : 1.14);
        if (!valley && k) s.beam(px, py, pz, x, y, z, 0.031, c, 1.72);
        px = x; py = y; pz = z;
      }
    }
  }
  s.part('facet', 0, 0, 1.35, 1.56, 1.56, 1.56, s.steel, 1.43, t * 0.66, t * 0.43);
  s.halo(0, 0, -4, 26, s.side, 0.29 + 0.24 * f.sub);
};

/** Spiral lengths of cut glass. Waves run down the chains in successive colours. */
export const chandelier: Paint = (s, f, t) => {
  s.grade(116, -55, 18, 69);
  const a = 0.41 * t;
  s.view(13.3 * sin(a), -2.91 + 1.78 * cos(0.75 * t), 13.3 * cos(a), 0, 0.34, 0, 54 + f.sub * 3, 0.081 * sin(t));
  for (let j = 0; j < 4; j++) {
    const r = 1.01 + j * 1.1;
    const y = 5.76 - j * 0.39;
    s.ring(0, y, 0, r, s.side, 1.52, half);
    const n = 15 + j * 10;
    for (let i = 0; i < n; i++) {
      const p = TAU * i / n + j * 0.3;
      const h = 8.81 - 1.41 * j + 1.33 * sin(3 * p + j);
      const dx = 0.37 * sin(t * sqrt(9.8 / h) + 2 * p);
      const x = r * cos(p), z = r * sin(p);
      s.beam(x, y, z, x + dx, y - h, z, 0.017, s.steel, 0.49 + 0.25 * f.mid);
      const c = j % 2 ? s.main : s.side;
      const gain = bell(6 * (wrap(t * 0.58 - i / n + j * 0.11) - 0.5));
      s.part('facet', x + dx, y - h, z, 0.35, 1.17 + 0.39 * gain, 0.35, c, 0.96 + 1.45 * gain, 0, a + p, dx / h);
      s.halo(x + dx, y - h - 0.31, z, 2.73, c, 0.36 + 1.4 * gain, 2.73, true);
      for (let k = 1; k < 4; k++) s.gem(x + k * dx / 4, y - h * k / 4, z, 0.072,
        i % 4 ? s.steel : s.fill, 0.51 + 1.46 * bell(8 * (wrap(t * 0.8 + i / n) - k / 4)));
    }
  }
  s.halo(0, 2.36, 0, 18.71, s.fill, 0.32 + f.mid * 0.17);
};
