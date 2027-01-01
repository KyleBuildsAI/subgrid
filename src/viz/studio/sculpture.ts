import { TAU, PI, half, sin, cos, abs, sqrt, pow, max, wrap, hash, bell, type Paint } from './studio';
import { platform } from './scenery';

/** A single continuous band. The two edges trade places after one circuit. */
export const mobius: Paint = (s, f, t) => {
  s.grade(72, -41, 16, 59);
  s.view(2.3 * cos(0.35 * t), 3.7 * sin(t * 0.42), 12.9, 0, 0, 0, 53 + f.sub * 3.4, -0.31 + t * 0.087);
  s.sky(s.side, 0.16, 0.14, 0.08 * t, -0.8);
  const strip = s.surface(0, 192, 19, 'foil');
  strip.seam = 'twist';
  for (let k = 0; k < 19; k++) {
    let u = 0, v = 0, w = 0;
    const offset = (k - 9) * (0.161 + 0.037 * f.bass);
    for (let i = 0; i < 192; i++) {
      const a = TAU * i / 191, phase = 1.5 * a + t * 0.68;
      const r = 3.71 + offset * cos(phase) + 0.43 * sin(3 * a - t);
      const x = r * cos(a), y = r * sin(a) * 0.76;
      const z = 1.34 * sin(2 * a - t * 0.63) + offset * sin(phase);
      const sweep = bell(6 * (wrap(i / 191 - t * 0.49) - 0.5));
      strip.point(i, k, x, y, z, s.mix(s.side, s.main, abs(offset) / 1.91), 0.36 + sweep * 0.48);
      if ((k === 0 || k === 18) && i % 4 === 0 && i < 191) {
        s.part('pendant', x, y, z, 0.126, 0.22, 0.126, s.steel, 0.79 + 0.82 * sweep, phase, a, t + a, 'prism');
        if (i % 12 === 0) s.halo(x, y, z, 0.93, s.hot, 1.41 * sweep, 1.14, true);
      }
      if (i && k % 3 === 0) s.beam(u, v, w, x, y, z, k % 18 ? 0.023 : 0.071,
        k % 18 ? s.side : s.hot, 0.57 + sweep * 0.83);
      u = x; v = y; w = z;
    }
  }
  s.halo(0, 0, -4, 23, s.fill, 0.136 + 0.12 * s.hit);
};

/** The six struts of an icosahedral tensegrity assembly. */
export const tensegrity: Paint = (s, f, t) => {
  s.grade(101, 31, 14, 67);
  const a = 0.43 * t;
  s.view(12.3 * cos(a), 5.61 * sin(t * 0.67), 12.3 * sin(a), 0, 0, 0, 52 + 3 * s.hit, t * 0.105);
  s.sky(s.side, 0.17, 0.36, 0.01 * t, 0.47);
  const points: [number, number, number][] = [];
  for (let k = 0; k < 3; k++) {
    const r = 1.84 + 0.28 * f.spectrum[k * 21] + 0.22 * cos(2 * t + k);
    const h = 3.55 - s.hit * 0.31;
    for (const d of [-1, 1]) {
      for (const tip of [-1, 1]) {
        const p: [number, number, number] = k === 0 ? [r * d, h * tip, 0] : k === 1 ? [0, r * d, h * tip] : [h * tip, 0, r * d];
        points.push(p);
        s.part('bearing', ...p, 0.96, 0.53, 0.96, s.steel, 1.11, k === 1 ? half : 0, 0, k === 2 ? half : 0);
        s.part('sphere', ...p, 0.66, 0.66, 0.66, s.steel, 1.23, t, 0, 0, 'lens');
        s.halo(...p, 2.93, s.main, 1.32 + f.snare, 3.16, true);
      }
      const p = points.at(-2)!, q = points.at(-1)!;
      const center: [number, number, number] = k === 0 ? [r * d, 0, 0] : k === 1 ? [0, r * d, 0] : [0, 0, r * d];
      s.part('spool', ...center, 0.49, 2 * h, 0.49, s.steel, 1.16, k === 1 ? half : 0, 0, k === 2 ? half : 0, 'copper');
      for (let n = 0; n < 8; n++) {
        const u = 0.14 + n * 0.101;
        s.part('armillary', p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1]), p[2] + u * (q[2] - p[2]),
          0.49, 0.063, 0.49, s.steel, 0.86, k === 1 ? half : 0, 0, k === 2 ? half : 0);
      }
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
      s.beam(...p, ...q, 0.03, (i + j) % 2 ? s.main : s.side, 0.96);
      s.gem(p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1]), p[2] + u * (q[2] - p[2]), 0.092, s.hot, 2.55);
    }
  }
  s.part('pendant', 0, 0, 0, 2.04, 2.87, 2.04, s.mix(s.steel, s.side, 0.46), 1.58, t, t * 0.44, 0, 'prism');
  s.ring(0, 0, 0, 1.56, s.main, 1.97, 0.49 * t, 1.31 * t);
  s.halo(0, 0, 0, 18, s.side, 0.32);
};

/** A nest of balanced tuning forks. The open ends flex at different frequencies. */
export const diapason: Paint = (s, f, t) => {
  s.grade(-34, 89, 18, 57);
  const a = t * 0.52;
  s.view(13.52 * sin(a), 4.14 + 1.8 * cos(t * 0.78), 13.52 * cos(a), 0, 0.1, 0, 59 - s.hit * 3, 0.13 * sin(t));
  s.sky(s.fill, 0.21, 0.23);
  platform(s, -3.34, 5.8, s.fill, 0.12 * t);
  s.part('armillary', 0, -3.22, 0, 10.47, 0.32, 10.47, s.steel, 0.91, 0, 0, 0, 'copper');
  s.part('armillary', 0, -3.18, 0, 8.19, 0.29, 8.19, s.steel, 0.91);
  for (let j = 0; j < 31; j++) {
    const p = j * TAU / 31;
    const v = f.spectrum[j * 3];
    const r = 4.68 + 0.24 * sin(j * 0.81 + t * 1.34);
    const y = -1.53 + 0.41 * cos(p * 3 + t);
    const x = cos(p) * r, z = sin(p) * r;
    const height = 3.1 + 1.46 * cos(3 * p - 1.53 * t) + v * 2.2;
    s.part('piston', x, -3.11, z, 0.46, 0.53, 0.46, s.steel, 0.97);
    s.part('spool', x, (y - 3.21) * 0.5, z, 0.21, y + 3.21, 0.21, s.steel, 0.96);
    s.part('bearing', x, y, z, 0.58, 0.17, 0.58, s.steel, 0.91, half, half - p, 0, 'copper');
    s.beam(x - 0.23 * sin(p), y, z + 0.23 * cos(p), x + 0.23 * sin(p), y, z - 0.23 * cos(p), 0.172, s.steel, 1.26, true);
    const spread = 0.21 + (0.036 + v * 0.121) * sin(31 * t + j * 1.5);
    for (const d of [-1, 1]) {
      const xx = x + d * spread * sin(p), zz = z - d * spread * cos(p);
      s.beam(x + 0.23 * d * sin(p), y, z - 0.23 * d * cos(p), xx, y + height, zz, 0.119, s.steel, 0.53, true);
      s.part('piston', xx, y + height - 0.17, zz, 0.22, 0.52, 0.22, s.steel, 1.04, 0, 0, 0, 'copper');
      s.part('crystal', xx, y + height + 0.16, zz, 0.19, 0.61, 0.19, d < 0 ? s.main : s.side, 1.66 + v, 0, t + j, 0, 'prism');
      s.halo(xx, y + height, zz, 1.43, s.side, 0.15 + 0.68 * v);
    }
  }
  for (let j = 0; j < 7; j++) {
    const p = wrap(t * 0.74 + j / 7);
    s.ring(0, 8.1 * p - 3, 0, 0.38 + p * 3.44, s.main, 1.32 * (1 - p), half);
  }
};

/** Both lobes travel through depth. Packets of light chase one another around the crossing. */
export const infinity: Paint = (s, f, t) => {
  s.grade(75, 117, 19, 64);
  s.view(3.51 * cos(t * 0.81), 1.16 * sin(t), 13, 0, 0, 0, 48 + s.hit * 6, 0.23 * sin(t * 1.19));
  s.sky(s.side, 0.16, -0.31);
  const core = s.surface(0, 155, 19, 'foil');
  core.seam = 'loop';
  core.joinRows = true;
  // The planar normal is always defined for this path. A second transverse
  // direction follows the tangent through the overpass without a sudden flip.
  for (let i = 0; i <= 154; i++) {
    const a = i / 154 * TAU;
    const x = 6.38 * sin(a), y = 2.27 * sin(2 * a), z = 2.21 * cos(a);
    const dx = 6.38 * cos(a), dy = 4.54 * cos(2 * a), dz = -2.21 * sin(a);
    const planar = sqrt(dx * dx + dy * dy), path = sqrt(planar * planar + dz * dz);
    const nx = -dy / planar, ny = dx / planar;
    const bx = -ny * dz / path, by = nx * dz / path, bz = planar / path;
    const twist = sin(2 * a) + a * 4 - t * 4;
    const r = 0.66 + 0.148 * sin(a * 6 - t * 4) + 0.19 * f.bass;
    const pulse = bell((wrap(i / 77 - 1.68 * t) - 0.5) * 7);
    for (let j = 0; j <= 18; j++) {
      const b = j * TAU / 18 + twist;
      const w = r * (j % 2 ? 0.74 : 0.88);
      const u = w * cos(b), v = w * sin(b);
      core.point(i, j, x + nx * u + bx * v, y + ny * u + by * v, z + bz * v,
        j % 2 ? s.side : s.steel, 0.62 + pulse);
    }
    for (let j = 0; j < 18; j++) {
      const k = Math.floor(j / 3), edge = j % 3;
      const wire = s.surface(1 + k, 155, 3, 'foil');
      wire.seam = 'loop';
      const b = k * TAU / 6 - twist + (edge - 1) * 0.243;
      const w = r * (edge === 1 ? 1.32 : 1.12);
      const u = w * cos(b), v = w * sin(b);
      const X = x + nx * u + bx * v, Y = y + ny * u + by * v, Z = z + bz * v;
      const c = k % 3 === 0 ? s.main : k % 3 === 1 ? s.side : s.fill;
      const head = bell((wrap(i / 77 - 1.68 * t - k / 6) - 0.5) * 11);
      wire.point(i, edge, X, Y, Z, s.mix(c, s.steel, 0.16), 0.36 + 0.97 * head);
      if (edge === 1 && i) {
        const prev = wire.at(i - 1, edge);
        s.beam(prev.x, prev.y, prev.z, X, Y, Z, 0.032 + 0.076 * head, c, 0.88 + 2.48 * head);
        if (i % 7 === 0) {
          s.part('pendant', X, Y, Z, 0.21, 0.246, 0.21, s.steel, 1.33, b, t + i, a, 'prism');
          s.halo(X, Y, Z, 2.03, c, head);
        }
      }
    }
  }
};

/** Dozens of latitude rings carry individual silver mirror tiles. The reflected
 * spots sweep in the opposite direction across a cylindrical dark room. */
export const mirrorBall: Paint = (s, f, t) => {
  s.grade(103, 177, 18, 52);
  s.view(1.29 * cos(t), 1.86 * sin(t * 0.49), 11.51, 0, 0, 0, 55 + s.hit * 3, 0.12 * sin(0.61 * t));
  s.sky(s.fill, 0.17, 0.11);
  const r = 3.34 + 0.14 * s.hit;
  const step = PI / 26;
  s.sphere(0, 0, 0, r * 0.98, s.dark, 0.33);
  s.rod('tube', 0, r, 0, 0, 10, 0, 0.053, s.steel, 1.1);
  s.part('bearing', 0, r - 0.01, 0, 0.92, 0.33, 0.92, s.steel, 1.12, 0, t);
  s.part('nozzle', 0, r + 0.12, 0, 0.51, 0.39, 0.51, s.steel, 1.21);
  const ex = s.pose.position.x, ey = s.pose.position.y, ez = s.pose.position.z;
  // A fixed spotlight illuminates only the hemisphere facing it. Reflect its
  // incident direction in each tile normal and intersect a cylinder around the rig.
  const lx = -0.724, ly = 0.579, lz = 0.374;
  for (let i = 0; i < 26; i++) {
    const b = (i - 12.5) * step, n = max(4, Math.round(52 * cos(b)));
    const w = 2 * r * cos(b) * Math.tan(PI / n) * 0.948;
    for (let j = 0; j < n; j++) {
      const a = TAU * j / n + t * 0.63;
      const x = sin(a) * cos(b), y = sin(b), z = cos(a) * cos(b);
      const c = (j + i) % 7 === 1 ? s.side : i % 3 === 0 ? s.main : s.steel;
      s.part('box', x * r, y * r, z * r, w, r * step * 0.945, 0.068, c, 0.96 + 0.22 * hash(j + 17 * i), -b, a, 0, 'mirror');
      const lambert = x * lx + y * ly + z * lz;
      if (lambert < 0.05) continue;
      const u = 2 * lambert * x - lx, v = 2 * lambert * y - ly, q = 2 * lambert * z - lz;
      const X = (r + 0.056) * x, Y = (r + 0.056) * y, Z = (r + 0.056) * z;
      const dx = ex - X, dy = ey - Y, dz = ez - Z;
      const glint = pow(max(0, (u * dx + v * dy + q * dz) / sqrt(dx * dx + dy * dy + dz * dz)), 92);
      if (glint > 0.007) {
        s.halo(X, Y, Z, 8, s.white, 1.91 * glint, 7, true);
        s.halo(X, Y, Z, 3.5, s.side, 1.34 * glint);
      }
      const h = u * u + q * q, d = X * u + Z * q;
      if (h < 0.03) continue;
      const distance = (sqrt(d * d + h * (256 - X * X - Z * Z)) - d) / h;
      const wx = X + distance * u, wy = Y + distance * v, wz = Z + distance * q;
      const edge = max(0, 1 - abs(wy) / 17);
      if (edge <= 0) continue;
      const gain = lambert * edge * (1.46 + 1.23 * f.high);
      s.halo(wx, wy, wz, 2.3, c, gain, 1.82);
      s.halo(wx, wy, wz, 0.87, s.white, gain * 1.3);
      if ((i + j) % 4 === 0) s.shaft(X, Y, Z, wx, wy, wz, 1.04, c, gain * (0.26 + 0.18 * f.mid));
    }
  }
  s.shaft(-12, 9.6, 6.2, 0, 0, 0, 6, s.fill, 0.36);
  s.halo(0, 0, -3.61, 23.9, s.fill, 0.39);
};

/** A radial origami fold. The crease and valley print differently on the moving paper. */
export const fold: Paint = (s, f, t) => {
  s.grade(-18, 57, 20, 54);
  s.view(3.41 * cos(t * 0.41), 4.37 * sin(t * 0.37), 13.74, 0, 0, 0, 53, -0.23 * t);
  s.sky(s.side, 0.17, -0.3);
  for (let j = 0; j < 3; j++) {
    const petals = s.surface(j, 49, 13, 'paper');
    petals.seam = 'loop';
    for (let i = 0; i <= 48; i++) {
      let px = 0, py = 0, pz = 0;
      const a = TAU * i / 48 + 0.33 * j + sin(0.68 * t + j) * 0.21;
      const valley = i % 2 === 1;
      const fold = 0.71 + 0.38 * sin(4 * a + t * 1.61) + 0.31 * f.bass;
      const c = j === 0 ? s.fill : j === 1 ? s.main : s.side;
      const chase = bell((wrap((i + 2 * j) / 16 - t * 0.86) - 0.5) * 7);
      for (let k = 0; k <= 12; k++) {
        const p = k / 12;
        const r = 0.48 + j * 1.36 + (2.67 + 0.58 * cos(6 * a + t)) * p - (valley ? fold * p : 0);
        const v = a - 0.46 * p * fold;
        const x = r * cos(v), y = r * sin(v), z = 1.28 - j * 1.41 + p * (valley ? -0.86 : 1.43) * fold;
        petals.point(i, k, x, y, z, s.mix(c, s.steel, 0.06 + p * 0.24), valley ? 0.17 : 0.91);
        if (!valley && i < 48 && k) s.beam(px, py, pz, x, y, z, 0.016 + 0.018 * p, c, 0.51 + chase);
        if (i && (k === 12 || k === 10)) {
          const prev = petals.at(i - 1, k);
          s.beam(prev.x, prev.y, prev.z, x, y, z, k === 12 ? 0.023 : 0.013, s.steel, 0.73 + chase);
        }
        if (!valley && i < 48 && k === 12) {
          s.part('pendant', x, y, z, 0.18, 0.42, 0.18, s.steel, 1.13 + chase, 0.49, t, v - half, 'prism');
          s.halo(x, y, z + 0.07, 2.63, c, chase * 0.95, 2.63, true);
        }
        px = x; py = y; pz = z;
      }
    }
  }
  s.part('armillary', 0, 0, 1.61, 1.38, 0.15, 1.38, s.steel, 1.46, half, 0, t, 'copper');
  s.part('pendant', 0, 0, 1.79, 1.38, 1.61, 1.38, s.steel, 1.54, half + 0.36 * sin(t), t * 0.25, t, 'prism');
  s.halo(0, 0, -4, 26, s.side, 0.29 + 0.24 * f.sub);
};

/** Spiral lengths of cut glass. Waves run down the chains in successive colours. */
export const chandelier: Paint = (s, f, t) => {
  s.grade(66, -37, 18, 69);
  const a = 0.41 * t;
  s.view(13.3 * sin(a), -2.91 + 1.78 * cos(0.75 * t), 13.3 * cos(a), 0, 0.34, 0, 54 + f.sub * 3, 0.081 * sin(t));
  s.sky(s.main, 0.16, 0.38);
  s.part('spool', 0, 6.47, 0, 1.16, 2.46, 1.16, s.steel, 0.98, 0, a, 0, 'copper');
  for (let j = 0; j < 4; j++) {
    const r = 1.01 + j * 1.1;
    const y = 5.76 - j * 0.39;
    s.part('armillary', 0, y, 0, 2.05 * r, 0.19, 2.05 * r, s.steel, 1.42, 0, a, 0, 'copper');
    s.ring(0, y - 0.095, 0, r, s.side, 1.52, half);
    const n = 15 + j * 10;
    for (let i = 0; i < n; i++) {
      const p = TAU * i / n + j * 0.3;
      const h = 8.81 - 1.41 * j + 1.33 * sin(3 * p + j);
      const dx = 0.54 * sin(t * sqrt(9.8 / h) + 2 * p);
      const drop = sqrt(h * h - dx * dx);
      const x = r * cos(p), z = r * sin(p);
      if (i % (n / 5) === 0) s.rod('tube', x, y, z, 0, 6.52, 0, 0.093, s.steel, 1.43, 'copper');
      s.part('bolt', x, y - 0.095, z, 0.13, 0.15, 0.13, s.steel, 0.94);
      s.rod('tube', x, y, z, x + dx, y - drop, z, 0.018, s.steel, 0.46 + 0.23 * f.mid);
      const c = j % 2 ? s.main : s.side;
      const gain = bell(6 * (wrap(t * 0.58 - i / n + j * 0.11) - 0.5));
      const angle = Math.asin(dx / h), X = x + dx, Y = y - drop;
      s.part('nozzle', X, Y, z, 0.18, 0.24, 0.18, s.steel, 1.31, 0, a + p, angle, 'copper');
      const gx = X + 0.56 * dx / h, gy = Y - 0.56 * drop / h;
      s.part('pendant', gx, gy, z, 0.46, 1.12, 0.46, s.mix(c, s.steel, 0.53), 0.54 + 0.89 * gain, 0, a + p, angle, 'prism');
      s.halo(gx, gy - 0.37, z + 0.086, 2.39, c, 0.034 + 0.83 * gain, 2.39, true);
      for (let k = 1; k < 4; k++) {
        const v = k / 4;
        s.part('crystal', x + v * dx, y - v * drop, z, 0.147, 0.256, 0.147,
          i % 4 ? s.steel : s.fill, 0.56 + 1.21 * bell(8 * (wrap(t * 0.8 + i / n) - v)), 0, t + i, angle, 'prism');
      }
    }
  }
  s.halo(0, 2.36, 0, 18.71, s.fill, 0.32 + f.mid * 0.17);
};
