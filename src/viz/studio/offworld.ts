import { TAU, PI, half, sin, cos, sqrt, pow, max, wrap, hash, bell, ease, type Paint, type StudioScene } from './studio';
import { stars, platform } from './scenery';
import { body } from './worlds';

/** A close, raking pass over the ice bands of a gas giant. */
export const perigee: Paint = (s, f, t) => {
  s.grade(88, -55, 31, 103);
  s.view(2.1 * cos(t * 0.28), 2.05 + 1.2 * sin(t * 0.17), 15, 0, 0.15, 0, 51 + 3 * s.hit, -0.29 + 0.13 * sin(0.21 * t));
  s.sky(s.side, 0.23, 0.31, t * 0.013, 0.74);
  stars(s, 860, t, 1.84);
  s.halo(-5.51, 0.23, -8, 12, s.hot, 0.73, 3.2, true);
  const r = 4.37 + f.sub * 0.18;
  body(s, 0, 'gas', -0.8, 0, 0, r, s.side, s.main, t, 1.18);
  s.halo(-1, 0, -3, 26, s.side, 0.29 + f.mid * 0.2);
  const rings = s.surface(0, 121, 37, true);
  for (let j = 0; j < 37; j++) {
    const r = 5.48 + j * 0.13;
    const gain = (j === 19 || j === 20 ? 0.015 : 0.17 + 0.79 * hash(13 + j)) * (0.83 + 0.21 * f.bass);
    for (let k = 0; k <= 120; k++) {
      const a = k * TAU / 120;
      const shade = 0.16 + 0.84 * ease((1.12 - cos(a + 0.94)) * 2.86);
      rings.point(k, j, r * cos(a) - 0.8, 0.042 * r * cos(a), r * sin(a), j < 20 ? s.steel : s.fill, shade * gain);
    }
  }
  // A dense inner disc and an intermittent outer shelf, with a cleared gap.
  for (let i = 0; i < 236; i++) {
    const track = hash(i * 19);
    const radius = track < 0.53 ? 6.92 + 1.07 * track : 8.4 + 1.79 * track;
    const a = TAU * hash(i * 33) + t * 7.4 * pow(radius, -1.5);
    const size = 0.024 + 0.21 * hash(67 * i + 3) ** 4;
    const gain = 0.19 + 0.81 * ease((1.12 - cos(a + 0.94)) * 2.86);
    s.part('floe', radius * cos(a) - 0.8, radius * 0.042 * cos(a) + 0.46 * (hash(i + 18) - 0.5),
      radius * sin(a), size * 1.46, size * 0.63, size * 1.78, s.steel, gain * 1.08, t + i, a, i, 'ice');
  }
  for (let i = 0; i < 715; i++) {
    const r = 5.42 + 3.95 * hash(i + 81);
    const a = TAU * hash(i) + t * 6.9 * pow(r, -1.5);
    s.gem(r * cos(a) - 0.8, r * 0.042 * cos(a) + 0.38 * (hash(123 + i) - 0.5), r * sin(a),
      0.011 + hash(i + 53) * 0.022, i % 4 ? s.side : s.hot, 0.63 + f.high);
  }
  body(s, 1, 'moon', 8.4 * cos(t * 0.4), 3.54 * sin(t * 0.4), 8.1 * sin(t * 0.4), 0.72, s.side, s.steel, t * 3);
};

/** The camera banks between tumbling boulders and flecks of incandescent ore. */
export const asteroid: Paint = (s, f, t) => {
  s.grade(126, -60, 22, 116);
  s.view(1.26 * sin(t * 1.72), 0.73 * cos(t * 1.2), 4, 0, 0, -14, 82 + 9 * s.hit, t * 0.24 + 0.49 * sin(t));
  s.sky(s.side, 0.52, -0.19, 0.41, 0.53);
  stars(s, 674, t, 1.54);
  body(s, 0, 'ocean', 7, -17, -70, 30, s.side, s.main, t, 1.5);
  s.halo(-8, 9, -62, 66, s.side, 0.69 + f.mid * 0.4);
  for (let i = 0; i < 210; i++) {
    const a = i * 2.4;
    const size = 0.21 + 3.41 * pow(hash(3 * i), 2);
    const r = 3.2 + size + 27 * pow(hash(i + 823), 2);
    const x = r * cos(a), y = r * sin(a);
    const z = 13 - wrap(hash(i + 31) * 120 - 37 * t, 120);
    const theta = t * (hash(i + 702) - 0.5) * 2.32 + i;
    const color = s.mix(s.steel, i % 4 ? s.fill : s.main, 0.18 + hash(i) * 0.26);
    s.part('rock', x, y, z, size * 1.72, size * (1.12 + hash(i) * 0.92), size * 2.31,
      color, 0.93 + 0.34 * f.kick, i, theta, 0.61 * theta, i % 3 ? 'ore' : 'stone');
    for (let k = 0; k < 3; k++) {
      const b = k * 2.073 + theta * 0.39;
      const q = size * (0.083 + 0.28 * hash(k + i));
      s.part('basalt', x + size * 1.3 * cos(b), y + size * 1.25 * sin(b), z + size * cos(i + b), q, q * 1.69, q,
        s.steel, 0.74, b, i, theta, 'stone');
    }
  }
  for (let i = 0; i < 216; i++) {
    const r = 2.9 + hash(i * 1.54) * 18;
    s.light(r * cos(i), r * sin(i), 7 - wrap(i * 8.72 - t * 37, 68), 0.028, 0.028, 0.32 + hash(i) * 1.34, i % 3 ? s.fill : s.hot, 1.95);
  }
};

// Every prominence bends on the same meridian. Cache its angular basis and
// use the addition formula so a frame does not recompute it for every strand.
const arc = Array.from({ length: 33 }, (_, k) => {
  const u = k / 32, a = u * PI;
  return { u, x: cos(a), y: sin(a), s4: sin(4 * a), c4: cos(4 * a), s5: sin(5 * a), c5: cos(5 * a) };
});

/** Loops of plasma arc over the curved limb, then rain back onto the photosphere. */
export const solarFlare: Paint = (s, f, t) => {
  s.grade(-62, -43, 31, 93);
  s.view(sin(t * 0.31) * 3.4, 1.21, 13, 0, 0.49, 0, 55 + s.hit * 8, -0.23 + 0.17 * sin(t * 0.3));
  s.sky(s.side, 0.26, 0.34, t * 0.01);
  stars(s, 457, t, 1.25);
  body(s, 0, 'star', 0, -16.6, -1, 16, s.side, s.fill, t, 0.51 + 0.093 * f.sub);
  s.halo(0, -1.32, -4, 37, s.side, 0.75 + s.hit * 0.44);
  const sx = 0.35 * sin(t * 2.1), cx = 0.35 * cos(t * 2.1);
  for (let i = 0; i < 342; i++) {
    const p = wrap(hash(i) + t * (0.17 + 0.29 * hash(i + 321)));
    const x = 23 * (hash(33 + i) - 0.5);
    const z = -4.42 + 6.27 * hash(i + 55);
    const base = -16.63 + sqrt(256 - x * x - (z + 1) ** 2);
    const r = 0.11 + hash(i + 772) ** 5 * 5.36;
    s.beam(x + (p - 0.5) * 2, base + 4 * p * (1 - p) * r, z,
      x + (p - 0.5) * 2 + 0.041, base + 4 * p * (1 - p) * r + (1 - p * 2) * 0.142,
      z + 0.019, 0.011 + 0.02 * hash(i + 123), s.fill, 0.91 + s.hit);
  }
  for (let j = 0; j < 36; j++) {
    const p = wrap(t * (0.13 + hash(j) * 0.18) + hash(j + 41));
    const wave = sin(p * PI);
    const h = wave * (2.61 + hash(j + 124) * 7.28 + f.bass * 1.34);
    const center = hash(j + 21) * 20 - 10;
    const z = 5 * sin(j * 4.02) - 1;
    const wide = 1.51 + 2.12 * hash(j);
    let ax = 0, ay = 0, az = 0;
    const sz = 0.48 * sin(t * 1.82 + j), cz = 0.48 * cos(t * 1.82 + j);
    const travel = wrap(t * 0.8 + j / 24);
    for (let k = 0; k < arc.length; k++) {
      const a = arc[k];
      const x = center + wide * a.x + cx * a.s4 + sx * a.c4;
      const v = z + cz * a.s5 + sz * a.c5;
      const y = -17 + sqrt(max(1, 255 - x * x - (v + 1) ** 2)) + h * a.y;
      const pulse = bell(5 * (travel - a.u));
      if (k) s.beam(ax, ay, az, x, y, v, 0.026 + 0.043 * pulse, j % 6 ? s.fill : s.main, 0.53 + 1.6 * pulse);
      if (k % 2 === 0) s.halo(x, y, v, 1.18, s.side, (0.14 + 0.31 * pulse) * wave);
      if (j % 3 === 0) {
        const sheet = s.surface(j / 3, 33, 7, true);
        for (let q = -3; q <= 3; q++) {
          const spread = q * wave * a.y;
          sheet.point(k, q + 3, x + 0.15 * spread * a.x, y + spread * 0.53, v + spread * 0.23,
            q > 0 ? s.side : s.fill, (0.26 + 0.53 * pulse) * wave);
        }
      }
      ax = x; ay = y; az = v;
    }
  }
};

/** A rotating astronomical chart in three dimensions. Its lines connect points on
 * the sphere, while a pair of tilted great circles sweeps the axis. */
export const starChart: Paint = (s, f, t) => {
  s.grade(83, -47, 24, 94);
  s.view(1.74 * cos(t * 0.26), 1.34 * sin(t * 0.42), 12, 0, 0, 0, 54 + f.sub * 3, 0.12 * sin(t * 0.17));
  s.sky(s.side, 0.27, -0.16, -0.09 * t, -0.61);
  stars(s, 724, t, 1.65);
  // Brass sighting circle, vernier ticks, and four inset pivots.
  const turn = t * 0.119;
  s.part('armillary', 0, 0, -0.15, 11.64, 0.23, 11.64, s.fill, 0.8, half, 0, turn);
  for (let i = 0; i < 180; i++) {
    const a = i * TAU / 180 + turn;
    const x = cos(a), y = sin(a);
    s.light(5.59 * x, 5.59 * y, -0.015, i % 5 ? 0.13 : 0.31, i % 5 ? 0.011 : 0.032, 0.019,
      i % 5 ? s.hot : s.fill, 0.52 + f.spectrum[i % 90], 0, 0, a);
    if (i % 45 === 0) {
      s.part('bearing', x * 5.59, y * 5.59, 0.16, 0.69, 0.39, 0.69, s.steel, 1.12, half);
      s.gem(x * 5.59, y * 5.59, 0.32, 0.16, s.main, 2.1);
    }
  }
  s.part('armillary', 0, 0, 0, 10.07, 0.21, 10.07, s.steel, 0.57, 0, 0.27 * t, 0.31);
  s.ring(0, 0, 0, 4.98, s.main, 1.28, half, 0.27 * t, 0.31);
  const r = 4.1 + s.hit * 0.21;
  body(s, 0, 'umbra', 0, 0, 0, r * 0.9, s.fill, s.side, t, 0.76);
  for (let i = 0; i < 10; i++) {
    const a = PI * i / 10 + t * 0.117;
    s.ring(0, 0, 0, r, s.side, 0.23, 0, a, 0.31);
  }
  for (let i = -3; i <= 3; i++) {
    const phi = i * PI / 9;
    s.ring(-0.305 * r * sin(phi), 0.952 * r * sin(phi), 0, r * cos(phi), s.side, 0.29, half, 0, 0.31);
  }
  for (let j = 0; j < 16; j++) {
    let x0 = 0, y0 = 0, z0 = 0;
    for (let i = 0; i < 6; i++) {
      const u = j * 6 + i;
      const a = TAU * hash(j * 91) + j + i * 0.198 + t * 0.117;
      const b = 1.81 * (hash(j * 38) - 0.5) + 0.48 * (hash(u) - 0.5);
      const x = 1.13 * r * cos(a) * cos(b), y = 1.13 * r * sin(b), z = 1.13 * r * sin(a) * cos(b);
      if (i) s.beam(x0, y0, z0, x, y, z, 0.021, s.main, 0.89);
      const gain = f.spectrum[u];
      s.gem(x, y, z, 0.042 + gain * 0.11, s.hot, 2.67);
      s.halo(x, y, z, 1 + gain, s.hot, 1.85, 1 + gain, true);
      x0 = x; y0 = y; z0 = z;
    }
  }
  s.ring(0, 0, 0, 5.86, s.fill, 0.69, 1.23, t * 0.17);
  s.ring(0, 0, 0, 6.23, s.main, 0.89, 1.4, -t * 0.16);
  s.halo(0, 0, -3, 24, s.fill, 0.36);
};

/** A spinning neutron star. Tight jets swing across the frame as diagonal spokes. */
export const pulsar: Paint = (s, f, t) => {
  s.grade(109, 63, 16, 85);
  s.view(2 * sin(t * 0.73), 0.56, 12 - s.hit, 0, 0, 0, 55, 0.47 + sin(t * 0.58) * 0.27);
  s.sky(s.side, 0.34, 0.14, 0.11 * t, -0.64);
  stars(s, 732, t, 1.69);
  const spin = t * 3.05;
  const r = 1.61 + 0.35 * s.hit;
  body(s, 0, 'star', 0, 0, 0, r, s.side, s.main, t * 7.5, 0.78);
  s.halo(0, 0, 0, 15, s.main, 0.42 + 0.35 * s.hit);
  for (const d of [-1, 1]) {
    const u = 0.71 * cos(spin) * d, v = 0.69 * sin(spin) * d;
    s.shaft(0, 0, 0, 18 * u, 18 * d, 18 * v, 8.4, s.side, 1.16);
    s.beam(0, 0, 0, 16 * u, 16 * d, 16 * v, 0.14, s.hot, 2.67);
    for (let i = 0; i < 128; i++) {
      const h = wrap(t * 16 + 16 * hash(i + 91), 16);
      const a = i * 2.4 + h * 2 - t * 5.47;
      const radius = 0.24 + h * 0.082;
      s.gem(u * h + radius * cos(a), h * d, v * h + radius * sin(a), 0.043, s.main, 2.5);
    }
  }
  // Dipole field lines sweep outward between the two magnetic poles.
  for (let i = 0; i < 24; i++) {
    const a = i * TAU / 24 + spin * 0.29;
    const scale = 3.08 + 1.57 * hash(i + 0.5) + f.spectrum[i * 4] * 0.85;
    const ca = cos(a), sa = sin(a);
    let px = 0, py = 0, pz = 0;
    for (let j = 0; j <= 41; j++) {
      const u = j * PI / 41;
      const radius = 1.4 + sin(u) ** 2 * scale;
      const y = radius * cos(u), d = radius * sin(u);
      const x = d * ca + y * 0.27 * cos(spin), z = d * sa + y * 0.27 * sin(spin);
      const spark = bell((wrap(j / 41 - spin * 0.14 + 0.37 * i) - 0.5) * 14);
      if (j) s.beam(px, py, pz, x, y, z, 0.011 + 0.015 * spark, s.side, 0.31 + 1.68 * spark);
      if (j % 3 === 0) s.halo(x, y, z, 0.53, s.side, 0.029 + 0.19 * spark);
      px = x; py = y; pz = z;
    }
  }
  for (let i = 0; i < 756; i++) {
    const r = 3.01 + 3.19 * hash(i) + 0.61 * f.sub;
    const a = i * 2.4 + spin * 7 / r;
    const bright = 0.77 + 0.45 * sin(a * 3 + spin);
    s.light(cos(a) * r, 0.58 * sin(a * 2 + t) + (hash(i + 417) - 0.5) * 0.49, sin(a) * r,
      0.034, 0.034, 0.45 + hash(i + 33) * 0.52, i % 3 ? s.side : s.main, bright, 0, -a);
  }
};

/** A low-gravity hopper. The four landing legs fold towards the tank as the
 * plume rises. Dust travels radially along the pad, never with the camera. */
function lander(s: StudioScene, t: number) {
  const u = 0.5 - 0.5 * cos(t * 0.91);
  const rise = ease((u - 0.11) / 0.87);
  const fold = ease((rise - 0.21) * 1.82);
  const flame = ease(u * 6) * (0.73 + 0.21 * s.hit + 0.06 * sin(t * 34));
  const y = 2.11 + 3.54 * rise + 0.21 * s.hit * rise;
  const spin = 0.32 * rise;
  s.part('capsule', 0, y + 1.14, 0, 3.21, 2.46, 3.21, s.steel, 1.17, 0, spin, 0, 'hull');
  s.part('piston', 0, y - 0.27, 0, 3.03, 0.73, 3.03, s.steel, 0.84);
  s.part('armillary', 0, y + 0.17, 0, 3.39, 0.18, 3.39, s.main, 1.41);
  s.ring(0, y + 0.24, 0, 1.61, s.hot, 1.8, half);
  s.part('nozzle', 0, y - 1.03, 0, 1.56, 1.12, 1.56, s.steel, 0.91, PI);
  s.ring(0, y - 1.57, 0, 0.71, s.hot, 3.1 * flame, half);
  s.shaft(0, y - 1.51, 0, 0, 0.05, 0, 4.91, s.main, flame * 2.71);
  s.halo(0, y - 1.63, 0, 5.32, s.main, 1.58 * flame);
  for (let i = 0; i < 8; i++) {
    const a = i * TAU / 8 - spin;
    const x = cos(a), z = sin(a);
    s.part('panel', x * 1.25, y + 1.24, z * 1.25, 0.79, 0.73, 0.26, s.dark, 0.68, -0.34, half - a);
    s.part('panel', x * 1.31, y + 1.27, z * 1.31, 0.57, 0.51, 0.22, s.fill, 1.41, -0.34, half - a, 0, 'lit');
    if (i % 2) {
      s.part('capsule', 1.54 * x, y - 0.22, 1.54 * z, 0.72, 1.63, 0.72, s.steel, 0.91, 0, -a, 0, 'hull');
      s.part('nozzle', x * 1.54, y - 1.19, z * 1.54, 0.52, 0.63, 0.52, s.steel, 0.89, PI);
      s.shaft(x * 1.54, y - 1.48, z * 1.54, x * 2.64, 0.07, z * 2.64, 1.14, s.fill, 1.38 * flame);
      continue;
    }
    const r = 3.01 - 1.09 * fold;
    const foot = y - 1.93 + 0.52 * fold;
    s.part('piston', x * r, foot, z * r, 0.75, 0.26, 0.75, s.steel, 0.91, PI);
    s.beam(1.39 * x, y + 0.021, 1.39 * z, r * x, foot, r * z, 0.18, s.steel, 1.22, true);
    for (const d of [-1, 1]) s.beam(1.23 * x - d * 0.68 * z, y - 0.52, 1.23 * z + d * 0.68 * x,
      r * x, foot + 0.08, r * z, 0.093, s.steel, 1.12, true);
    s.gem(r * x, foot + 0.19, r * z, 0.061, s.hot, 2.12);
  }
  const dust = flame * (1.14 - 0.8 * rise);
  for (let i = 0; i < 191; i++) {
    const p = wrap(t * (0.64 + hash(i)) + hash(i + 13));
    const r = 0.46 + p * 6.41;
    s.halo(r * cos(i), 0.16 + p * (1 - p) * 1.7 * hash(i + 951), r * sin(i),
      0.21 + 1.84 * p, s.steel, dust * 0.22 * (1 - p), 0.19 + p * 0.72);
  }
}

/** A slow low-gravity approach across the rim of a landing bay. */
export const lunarPort: Paint = (s, f, t) => {
  s.grade(-47, 89, 24, 112);
  const a = t * 0.24;
  s.view(13 * cos(a), 3.81 + 2.1 * cos(0.43 * t), 13 * sin(a), 0, 2.4, 0, 61 + f.kick * 3, 0.04 * cos(t * 0.57));
  s.sky(s.fill, 0.32, -0.17, -0.34, -0.19);
  stars(s, 632, t, 1.69);
  lander(s, t);
  const offset = 25.4 + 3.13 * sin(a);
  body(s, 0, 'ocean', -49 * cos(a) + offset * sin(a), 16.74, -49 * sin(a) - offset * cos(a), 16.6, s.fill, s.main, t);
  const regolith = s.surface(0, 68, 68, 'rockface');
  for (let j = 0; j < 68; j++) for (let i = 0; i < 68; i++) {
    const x = (i - 33.5) * 1.57, z = (j - 33.5) * 1.57;
    const r = Math.hypot(x, z);
    const rim = bell((r - 34) * 0.21);
    const y = -1.3 + (0.41 + 5.11 * rim) * hash(j * 68 + i);
    regolith.point(i, j, x, y, z, s.steel, 0.36 + 0.12 * rim);
    regolith.flow(i, j, x * 0.067, z * 0.067);
  }
  platform(s, 0, 4.73, s.main, t * 0.11);
  s.light(0, 0.07, 0, 3.1, 0.05, 0.41, s.hot, 1.1);
  for (const d of [-1, 1]) s.light(1.54 * d, 0.07, 0, 0.44, 0.05, 4.54, s.hot, 1.24);
  for (let i = 0; i < 24; i++) {
    const phi = TAU * i / 24;
    const x = cos(phi), z = sin(phi), r = 20 + hash(i) * 14;
    const radius = 1.55 + 3.61 * hash(i + 127);
    s.part('sphere', x * r, -1.13, z * r, radius * 2, radius * 1.6, radius * 2, s.steel, 0.74, 0, phi, 0, 'hull');
    s.part('drum', x * r, -0.52, z * r, radius * 2.11, 1.86, radius * 2.11, s.steel, 0.61, 0, phi, 0, 'city');
    s.ring(x * r, 0.39, z * r, radius * 1.04, s.side, 1.66, half);
    if (i % 2 === 0) {
      s.part('tube', x * r, radius * 0.81, z * r, 0.087, 3.07, 0.087, s.steel, 0.91);
      s.gem(x * r, radius * 0.81 + 1.55, z * r, 0.094, s.side, 2.68);
    }
    if (i % 4 === 0) {
      s.part('piston', x * 6, 0.86, z * 6, 0.53, 3.73, 0.53, s.steel, 0.84);
      s.gem(x * 6, 2.8, z * 6, 0.21, s.hot, 2.86);
      s.halo(x * 6, 2.85, z * 6, 4.93, s.side, 1.49 + 0.46 * sin(t * 2 + i), 2.85, true);
      s.shaft(x * 6, 2.81, z * 6, x * 9.46, 15, z * 9.46, 2.52, s.fill, 0.36 + f.high * 0.56);
    }
  }
  for (let i = 0; i < 196; i++) {
    const radius = 7.4 + hash(i + 411) * 32;
    s.part('rock', radius * cos(i), -1.12, radius * sin(i), 2.8, 0.18 + 1.9 * hash(i), 2.4, s.steel, 0.57, 0.08, i, 0, 'stone');
  }
};

/** Two stars pull luminous tidal tails out of one another. */
export const binary: Paint = (s, f, t) => {
  s.grade(153, -41, 25, 87);
  s.view(0.84 * sin(t * 0.61), 1.8 * cos(t * 0.31), 14.41, 0, 0, 0, 56 - s.hit * 3, sin(t * 0.32) * 0.22);
  s.sky(s.side, 0.28, -0.24, t * 0.031, 0.61);
  stars(s, 862, t, 1.6);
  for (let j = 0; j < 2; j++) {
    const c = j ? s.main : s.side;
    const a = j * PI + 0.82 * t;
    const x = 4.33 * cos(a), y = 2.78 * sin(a), z = 2.11 * sin(a);
    const r = (j ? 1.35 : 2.12) + 0.22 * f.bass;
    body(s, j, 'star', x, y, z, r, c, j ? s.fill : s.steel, j * 20 + 2.6 * t, 0.83);
    s.halo(x, y, z, 14, c, 0.74);
    // A living bridge of incandescent matter between the facing hemispheres.
    const spin = 2.27 * t + j * 1.33;
    for (let k = 0; k < 245; k++) {
      const u = wrap(t * 0.57 + hash(k * 13 + j));
      const q = 1 - 2 * u;
      const pinch = 0.53 + 0.38 * cos(u * TAU) + hash(k * 31) * 0.36;
      const phase = 12.3 * u + spin + hash(k * 41) * 2.61;
      const w = pinch * sin(phase) + 0.61 * sin(u * TAU);
      const xx = x * q - w * sin(a), yy = y * q + w * cos(a), zz = z * q + pinch * cos(phase);
      s.gem(xx, yy, zz, 0.017 + hash(k * 27) * 0.044, c, 1.17 + f.high);
      if (k % 6 === 0) s.halo(xx, yy, zz, 0.76, c, 0.22 + f.mid * 0.29);
    }
    for (let i = 0; i < 84; i++) {
      const a = TAU * i / 84;
      const l = r + 0.38 * hash(9 * i + j) + f.spectrum[i] * 0.43;
      s.shaft(x + r * cos(a), y + r * sin(a), z, x + l * cos(a), y + l * sin(a),
        z, 0.16 + 0.17 * hash(i), c, 0.79);
    }
    for (let k = 0; k < 8; k++) {
      const ribbon = s.surface(8 * j + k, 92, 3, true);
      for (let i = 0; i < 92; i++) {
        const u = i / 91;
        const p = a - u * (4.1 + k * 0.12);
        const distance = 4.33 + 5.6 * u + 0.31 * sin(21 * u + k + t * 3);
        const height = 2.8 + 4.1 * u + 0.38 * sin(16 * u + k - t * 3.7);
        const gain = (0.32 + 0.21 * sin(u * 32 - t * 5.2 + k)) * (1 - u) + 0.1 * f.mid;
        for (let q = 0; q < 3; q++) ribbon.point(i, q, (distance + q * 0.39) * cos(p), (height + q * 0.39) * sin(p), 2.16 * sin(p) + 0.54 * cos(k + p), c, gain);
      }
    }
  }
};
