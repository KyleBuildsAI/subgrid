import { TAU, PI, sin, cos, abs, sqrt, pow, max, wrap, hash, bell, ease, type Paint, type Tint, type StudioScene } from './studio';
import { sun } from './scenery';

/** Sail between two intertwined chains and their illuminated cross-links. */
export const helix: Paint = (s, f, t) => {
  s.grade(55, 91, 17, 67);
  const spin = t * 1.84;
  s.view(1.84 * sin(0.64 * t), 1.67 * cos(0.61 * t), 8.33, 0, 0, -5, 74 + 7 * s.hit, -0.61 * t);
  s.sky(s.side, 0.26, -0.19, t * 0.17);
  const length = 52 * 1.31;
  for (let i = 0; i < 52; i++) {
    const z = 11 - wrap(i * 1.31 - 13.9 * t, length);
    const a = i * TAU / 13 + spin, next = a + TAU / 13;
    const x = 4.65 * cos(a), y = 4.65 * sin(a);
    const signal = 0.47 + 0.67 * f.spectrum[i] + 0.26 * cos(1.73 * i + 3 * t);
    // Cross-links open into a passage well before the camera reaches a rung.
    const close = ease((4.8 - z) / 7.8);
    for (const d of [-1, 1]) {
      const c = d > 0 ? s.main : s.side;
      const u = x * d, v = y * d;
      const xx = d * 4.65 * cos(next), yy = d * 4.65 * sin(next);
      const size = 1.06 + 0.24 * f.bass;
      s.part('sphere', u, v, z, size, size, size, s.mix(c, s.steel, 0.28), 0.79, 0, a, t, 'nacre');
      s.halo(u, v, z, 2.52, c, 0.27 + 0.26 * signal);
      s.rod('spool', u, v, z, xx, yy, z - 1.31, 0.41, s.steel, 0.71, 'nacre');
      for (const j of [-1, 1]) {
        s.beam(1.061 * u, 1.061 * v, z + j * 0.184, 1.061 * xx, 1.061 * yy, z + j * 0.184 - 1.31,
          0.053, c, 0.78 + signal);
      }
      s.ring(u, v, z, size * 0.522, c, 1.27, 0, PI * 0.5, a);
      const innermost = 0.78 - close * 0.737;
      s.rod('tube', u, v, z, innermost * u, innermost * v, z, 0.099, s.steel, 0.61);
      for (let k = 0; k < 6; k++) {
        const b = innermost + (0.78 - innermost) * k / 6;
        const q = 0.18 + 0.31 * close;
        const pulse = bell((wrap(t * 2.13 + k / 12 + i / 3) - 0.5) * 6);
        s.part('bud', u * b, v * b, z, q, q * 1.28, q, s.mix(c, s.hot, pulse * 0.64), signal + pulse,
          0, spin + k, a - PI / 2, 'nacre');
      }
    }
  }
  s.halo(0, 0, -33, 53.8, s.fill, 0.34);
};

/** Spreading fans of hard coral. Each fork grows out of the tip of its parent. */
function branch(s: StudioScene, t: number, x: number, y: number, z: number, heading: number, tilt: number,
  size: number, level: number, seed: number, c: Tint, sway: number): void {
  const a = heading + sway * sin(t * 1.43 + seed) * 0.15;
  const u = x + size * sin(a) * cos(tilt), v = y + size * cos(a) * cos(tilt), w = z + size * sin(tilt);
  const width = size * (0.162 + 0.037 * level);
  s.rod('branch', x, y, z, u, v, w, width, s.mix(c, s.dark, 0.21 * level), 0.83, 'nacre');
  s.part('bud', u, v, w, width * 0.68, width * 0.81, width * 0.68, c, 0.59, tilt, 0, -a, 'nacre');
  if (level > 0) {
    for (const dir of [-1, 1]) {
      const n = seed * 2 + (dir < 0 ? 1 : 2);
      branch(s, t, u, v, w, a * 0.71 + dir * (0.34 + 0.72 * hash(n)), tilt * 0.74 + 0.74 * (hash(31 + n) - 0.5),
        size * (0.64 + 0.27 * hash(n * 6)), level - 1, n, c, sway);
    }
  } else {
    const wave = bell(1.7 * (1 + sin(2.42 * t - 0.92 * w + 0.84 * u)));
    const fx = u + 0.61 * (u - x), fy = v + 0.61 * (v - y), fz = w + 0.61 * (w - z);
    s.rod('polyp', u, v, w, fx, fy, fz, 0.44 * size, s.mix(c, s.steel, 0.36), 0.89 + 0.39 * wave, 'nacre');
    s.gem(fx, fy, fz, size * 0.074, s.hot, 0.73 + 1.24 * wave);
    s.halo(fx, fy, fz, 1.49 * size, c, 0.23 + 0.66 * wave);
  }
}

export const coral: Paint = (s, f, t) => {
  s.grade(69, -38, 10, 37);
  s.view(3.41 * sin(t * 0.37), -0.27 + 0.92 * cos(t * 0.47), 9.94, 0, -0.21, -1.31, 55 + f.bass * 3, 0.081 * sin(t * 0.56));
  s.sky(s.side, 0.42, -0.04, 0.02 * t);
  for (let i = 0; i < 15; i++) {
    const x = (i - 7) * 1.67;
    const z = 1.84 - 8.23 * hash(i);
    const c = i % 4 === 0 ? s.main : i % 4 === 1 ? s.fill : s.side;
    const h = 1.26 + 1.73 * hash(271 + i);
    s.part('basalt', x, -5.13, z, 5.72, 3.47, 5.47, s.steel, 0.41, 0.06, i, 0.12, 'stone');
    branch(s, t, x, -3.66, z, 0.68 * sin(i), 0.37 * cos(i), h, 4, i * 735, c, 0.24 + 0.58 * f.mid);
    for (let j = 0; j < 11; j++) {
      const xx = x + sin(14.6 * j) * 1.37, zz = z + cos(5 * j) * 1.4;
      const size = 0.74 + 1.33 * hash(i * 13 + j);
      const x1 = xx + 0.56 * sin(1.42 * t + xx * 0.87 + 0.36 * zz);
      s.rod('blade', xx, -3.92, zz, x1, -3.92 + size, zz + 0.43 * cos(j), 0.47, s.side, 0.64, 'leaf');
    }
  }
  // Layer silt, kelp and scalloped sponges in front of the reef.
  for (let k = 0; k < 72; k++) {
    const x = (hash(k + 3) - 0.5) * 28, z = 4.1 - 21 * hash(k + 97);
    const size = 0.41 + 1.72 * hash(421 + k);
    s.part('rock', x, -4.56, z, 3.27, size * 1.31, 2.31, s.steel, 0.47, 0.38, k, 0, 'ore');
    s.part('polyp', x, -3.97 + 0.22 * size, z, 0.76 * size, size, 0.76 * size, s.fill, 0.53, 0.33 * cos(k), k, -0.41 * sin(k), 'nacre');
  }
  s.halo(0, 6.53, -11.2, 47.3, s.side, 0.58);
  for (let i = 0; i < 23; i++) {
    const x = (i - 10) * 1.6;
    s.shaft(x, 12, -11, x - 5 + sin(t + i), -4, -7, 5.14, s.steel, 0.28 * hash(i));
  }
  for (let k = 0; k < 313; k++) {
    const x = 23 * (hash(k + 3) - 0.5) + sin(k + t), y = wrap(hash(k) * 16 + t * 1.17, 16) - 5.47;
    const z = 6.45 - 21 * hash(k + 46), r = 0.063 + 0.193 * hash(k + 44);
    s.halo(x, y, z, r, s.steel, 0.31 + 0.68 * hash(k));
  }
};

/** Overlapping whorls unfurl at the golden angle. A raised central vein catches the light. */
export const bloom: Paint = (s, f, t) => {
  s.grade(42, -39, 22, 62);
  // Look into the corolla. The old side camera left most petals edge-on.
  s.view(3.76 * sin(t * 0.41), 2.61 + 2.84 * cos(t * 0.43), 13.86, 0, 0, 0.38,
    52 + 3 * s.hit, -0.22 * t + 0.081 * sin(t));
  s.sky(s.side, 0.21, -0.31);
  for (let i = 0; i < 38; i++) {
    const petal = s.surface(i, 23, 11, 'petal');
    const a = i * 2.39996323 + 0.068 * sin(i + t);
    const l = 1.68 + 4.3 * sqrt(i / 38);
    const tilt = 0.62 + 0.38 * cos(1.28 * t + i / 14) + 0.29 * f.bass;
    const colour = i < 12 ? s.fill : i < 23 ? s.main : s.side;
    for (let j = 0; j < 23; j++) {
      const p = j / 22;
      const radius = 0.38 + p * l * (1.02 - 0.174 * tilt);
      const width = l * (0.015 + 0.221 * pow(sin(p * PI), 0.63));
      const angle = a + p * (0.26 + 0.14 * tilt), ca = cos(angle), sa = sin(angle);
      const arch = (1 - p) * 0.46 + sin(PI * p) * 0.58 + tilt * p * p * 2.97 - i * 0.073;
      const c = s.mix(colour, s.steel, p * p * 0.46);
      for (let k = 0; k < 11; k++) {
        const u = (k - 5) / 5;
        const x = ca * radius - sa * u * width;
        const y = sa * radius + ca * u * width;
        const z = arch + width * (u * u * 0.42 + u * 0.28 + 0.12 * abs(u)) + 0.074 * u * u * sin(29 * p + i);
        petal.point(j, k, x, y, z, c, 0.53 + 0.33 * p + 0.34 * f.spectrum[i]);
      }
    }
    const tip = petal.at(22, 5);
    s.halo(tip.x, tip.y, tip.z, 2.11, colour, 0.58 * bell(4 * (wrap(0.61 * t + i * 0.382) - 0.5)));
  }
  for (let i = 0; i < 124; i++) {
    const r = 0.067 * sqrt(i), a = 2.39996323 * i;
    s.part('bud', cos(a) * r, sin(a) * r, 1.03 - r * r * 0.7, 0.166, 0.39, 0.166,
      s.hot, 0.54 + 0.61 * hash(i), PI * 0.5 - 0.31 * r, 0, a - PI * 0.5, 'nacre');
  }
  for (let j = 0; j < 26; j++) {
    const a = TAU * j / 26 + 0.31 * t;
    const radius = 0.96 + 0.27 * sin(3 * a + t);
    const x = radius * cos(a), y = radius * sin(a);
    const z = 1.76 + 0.33 * cos(j * 2.31 + t);
    s.rod('branch', 0.45 * x, 0.45 * y, 0.47, x, y, z, 0.066, s.main, 0.95, 'nacre');
    s.part('bud', x, y, z, 0.143, 0.32, 0.141, s.fill, 1.14 + f.high, 0.25, 0, a, 'nacre');
    s.halo(x, y, z + 0.11, 0.89, s.hot, 0.22 + 0.38 * f.high);
  }
  for (let i = 0; i < 116; i++) {
    const u = wrap(i / 116 + t * 0.36);
    const a = i * 2.39996 + u * 0.63;
    const r = 1 + 7.3 * u;
    s.halo(cos(a) * r, sin(a) * r, 1.73 + u * sin(i) * 5, 0.26, s.steel, 0.51 * (1 - u));
  }
  s.halo(0, 0, -4.4, 19, s.side, 0.31);
};

/** Fixed offsets give the network several scales. Pulses travel along the same
 * bent path as the axon, so they cannot take a shortcut through empty space. */
export const synapse: Paint = (s, f, t) => {
  s.grade(62, 99, 13, 48);
  const a = 0.62 * t;
  s.view(11.7 * sin(a), 3.2 * cos(a), 11.7 * cos(a), 0, 0, 0, 68 + 6 * s.hit, 0.22 * t);
  s.sky(s.fill, 0.31, 0.31, t * 0.19);
  const nodes: [number, number, number][] = [];
  for (let i = 0; i < 71; i++) {
    const p = i * 2.39996323 + 0.14 * sin(t * 0.89 + i);
    const y = (i - 35) / 35;
    const r = (3.41 + 3.62 * hash(i)) * sqrt(max(0, 1 - y * y));
    const pt: [number, number, number] = [r * cos(p), 6.45 * y, r * sin(p)];
    nodes.push(pt);
    const c = i % 3 ? s.side : s.main;
    const v = f.spectrum[i] + bell(6 * (wrap(t * 1.58 + 0.09 * i) - 0.5));
    const size = 0.267 + 0.29 * v;
    s.part('bud', ...pt, size, size * 1.32, size, s.mix(s.steel, c, 0.67), 1.19 + v, p, t * 0.95, i, 'nacre');
    s.halo(...pt, 2.48, c, 0.23 + v * 0.39);
    for (let j = 0; j < 4; j++) {
      const angle = i + j * 2.39996 + 0.37 * t;
      s.rod('quill', ...pt, pt[0] + size * 1.71 * cos(angle), pt[1] + size * 1.26 * sin(angle),
        pt[2] + size * cos(1.15 * j + p), size * 0.47, c, 0.81 + v * 0.31, 'nacre');
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i];
    for (const gap of [5, 8, 13, 21]) {
      const q = nodes[(i + gap) % nodes.length];
      const u = wrap(t * (1.15 + hash(i)) + i * 1.62 + gap * 0.41);
      const c = gap < 13 ? s.side : s.fill;
      const bend = t * 1.18 + i + 0.7 * gap;
      const bx = 0.53 * sin(bend), by = 0.61 * cos(bend), bz = 0.63 * sin(bend + gap);
      let x = p[0], y = p[1], z = p[2];
      for (let k = 1; k <= 7; k++) {
        const w = k / 7, curve = w * (1 - w) * 4;
        const xx = p[0] + w * (q[0] - p[0]) + bx * curve;
        const yy = p[1] + w * (q[1] - p[1]) + by * curve;
        const zz = p[2] + w * (q[2] - p[2]) + bz * curve;
        s.beam(x, y, z, xx, yy, zz, 0.074 - 0.057 * curve, c, 0.33 + f.high * 0.21);
        if (k - 1 <= u * 7 && u * 7 < k) {
          const l = u * 7 + 1 - k;
          const X = x + l * (xx - x), Y = y + l * (yy - y), Z = z + l * (zz - z);
          s.gem(X, Y, Z, 0.043, s.hot, 2.41);
          s.halo(X, Y, Z, 0.61, s.main, 0.47);
        }
        x = xx; y = yy; z = zz;
      }
    }
  }
};

/** A banking murmuration. The paired wings follow the tangent of each flight path. */
export const flock: Paint = (s, f, t) => {
  s.grade(-38, 29, 25, 109);
  s.view(3 * sin(t * 0.49), 1.56 * cos(t), 13.6, 0, 0, -4, 66 + 5 * s.hit, -0.18 * cos(t * 0.71));
  s.sky(s.fill, 0.71, -0.11, t * 0.034);
  sun(s, -17, 7, -64, 10.7, s.side, 0.75);
  s.halo(0, -4, -44, 97, s.fill, 0.44, 28);
  for (let i = 0; i < 493; i++) {
    const r = 6.13 + 5.06 * hash(i) + 0.62 * s.hit;
    const speed = 0.87 + 0.22 * hash(i + 9);
    const a = TAU * hash(i + 511) + t * speed, ca = cos(a), sa = sin(a);
    const phase = 2 * a + 0.76 * t;
    const x = r * ca, y = 3.16 * sin(phase) + 3.1 * (hash(i + 247) - 0.5);
    const z = -2.81 + r * sa;
    const span = 0.32 + 0.26 * hash(i * 32);
    const c = i % 5 === 0 ? s.hot : i % 3 ? s.main : s.fill;
    const rise = 3.16 * (2 * speed + 0.76) * cos(phase);
    const pace = sqrt(r * r * speed * speed + rise * rise);
    const cy = r * speed / pace, sy = rise / pace;
    const fx = -sa * cy, fz = ca * cy;
    // Roll in towards the centre and articulate the wings about the body's
    // longitudinal axis. No inverse angles, even at the top of a dive.
    const bank = 0.41 + 0.21 * sin(phase);
    const cb = cos(bank), sb = sin(bank);
    const size = span * 0.91;
    s.directed('swift', x, y, z, size, size, size, ca * cb + sa * sy * sb, cy * sb, sa * cb - ca * sy * sb,
      fx, sy, fz, s.steel, 0.69, 'nacre');
    const flap = 0.78 * sin(t * (11.94 + 4 * hash(i)) + i);
    for (const d of [-1, 1]) {
      const chord = bank + d * flap;
      const u = cos(chord), v = sin(chord);
      s.directed(d > 0 ? 'swiftRight' : 'swiftLeft', x, y, z, span, span, span, ca * u + sa * sy * v,
        cy * v, sa * u - ca * sy * v, fx, sy, fz, c, 0.67 + 0.35 * f.mid, 'leaf');
    }
  }
  for (let i = 0; i < 63; i++) {
    const x = i * 1.89 - 58.36;
    const z = -21 - 26 * hash(i);
    const h = 14.2 + 16.42 * hash(i + 54);
    s.part('glacier', x, -18.6, z, 10, h, 9, s.dark, 0.59, 0, i, 0, 'stone');
    if (i % 6 === 0) s.halo(x, -9, z + 6, 31, s.side, 0.16, 5.3);
  }
};

/** A ray gliding above the rippled seabed. The travelling wave starts at the
 * shoulders and takes almost half a cycle to reach the tapered wingtips. */
export const manta: Paint = (s, f, t) => {
  s.grade(68, 102, 13, 53);
  const phase = t * 1.88;
  s.view(4.96 * sin(0.27 * t), 7.8 + 2.36 * cos(0.46 * t), 8.96, 0, -0.49, -0.91,
    55 + f.mid * 3, 0.12 * cos(t));
  s.sky(s.fill, 0.26, 0.41);
  const ray = s.surface(0, 113, 33, 'mantle');
  ray.joinRows = true;
  const heave = 0.32 * cos(phase);
  let x = 0, lift = 0;
  for (let i = 0; i <= 56; i++) {
    const a = i / 56;
    // Integrate the angle along the wing. Every section keeps the same
    // span as it bends, including an audio-driven stroke on the downbeat.
    if (i) {
      const angle = (0.84 + 0.32 * f.sub) * sin(phase - a * 2.98) * ease((a - 0.12) / 0.44);
      x += 0.125 * cos(angle);
      lift += 0.125 * sin(angle);
    }
    const forward = 2.57 - 4.03 * a ** 1.71;
    const chord = 0.036 + 5.48 * (1 - a) ** 1.17;
    const centre = bell(a * 4.7);
    const thick = 0.036 + 0.154 * (1 - a) + 0.427 * centre;
    for (let j = 0; j <= 32; j++) {
      const v = TAU * j / 32, u = (1 - cos(v)) / 2;
      const z = forward - u * chord;
      const roll = sin(phase - a * 2.9 - 1.91 * u) * a * (1 - a) * 1.16 * (u - 0.5);
      const y = heave + lift + 0.32 * sin(u * PI) * (1 - a) + roll + thick * sin(v);
      const c = s.mix(s.steel, s.side, 0.62 + 0.28 * a);
      const power = (0.73 + 0.31 * f.mid) * (1 + centre * 0.29);
      ray.point(56 + i, j, x, y, z, c, power);
      if (i) ray.point(56 - i, j, -x, y, z, c, power);
    }
  }
  s.part('dorsal', 0, heave + 0.89, -1.91, 0.93, 0.91, 1.52, s.side, 0.58, 0, 0, 0, 'nacre');
  s.part('fin', 0, heave - 0.053, 2.34, 1.92, 0.91, 0.69, s.dark, 0.34, 0, 0, 0, 'nacre');
  for (const d of [-1, 1]) {
    s.part('fin', d * 0.862, heave + 0.016, 2.68, 1.39, 0.88, 1.64, s.steel, 0.71, -0.076, -0.16 * d,
      -0.37 * d + 0.12 * sin(phase), 'nacre');
    s.part('bud', d * 1.19, heave + 0.191, 2.01, 0.37, 0.63, 0.34, s.side, 0.69, PI / 2, 0, 0, 'nacre');
    s.part('sphere', d * 1.26, heave + 0.276, 2.11, 0.27, 0.247, 0.31, s.dark, 0.63, 0, 0, 0, 'lens');
    s.sphere(d * 1.292, heave + 0.358, 2.21, 0.047, s.hot, 1.59, true);
    for (let j = 0; j < 5; j++) {
      const z = 1.52 - 0.241 * j;
      s.rod('branch', d * 0.4, heave - 0.29, z, d * 1.04, heave - 0.22, z - 0.24, 0.086, s.dark);
    }
  }
  let px = 0, py = heave;
  for (let j = 1; j <= 52; j++) {
    const p = j / 52;
    const xx = 1.36 * p * sin(phase - 5 * p);
    const yy = heave + 0.82 * p * cos(phase - 5 * p);
    s.rod('tube', px, py, -2.37 - (j - 1) * 0.13, xx, yy, -2.37 - j * 0.13,
      0.24 - p * 0.222, s.side, 0.86, 'nacre');
    px = xx; py = yy;
  }
  const floor = s.surface(1, 69, 73, 'shoal');
  for (let i = 0; i < 69; i++) {
    const xx = i * 0.69 - 23.46;
    const warp = sin(xx * 0.39);
    for (let j = 0; j < 73; j++) {
      const z = 14 - j * 0.71, v = z - 5.6 * t;
      const shadow = bell(xx * 0.237) * bell((z + 0.69) * 0.51);
      const ridge = 0.22 * sin(v * 0.73 + warp) + 0.084 * cos(v * 2.47 + warp * 4);
      floor.point(i, j, xx, -4.51 + ridge, z, s.fill, (0.37 + 0.16 * warp) * (1 - 0.92 * shadow));
      floor.flow(i, j, 0.12 * xx + 0.021 * t, 0.13 * v);
    }
  }
  for (let k = 0; k < 338; k++) {
    s.halo((hash(k) - 0.5) * 28, -2.31 + 6 * hash(k + 51), 9 - wrap(41 * hash(k + 111) - t * 5.6, 41),
      0.067 + hash(k + 92) * 0.083, s.steel, 0.68);
  }
  for (let i = 0; i < 14; i++) {
    const u = (i - 7) * 2.26;
    s.shaft(u - 8, 12, -14, u + 0.71 * sin(t * 0.64 + i), -4.6, -8.6, 3.8, s.side, 0.092 + 0.14 * hash(i));
  }
  s.halo(0, 6, -15, 31, s.side, 0.49);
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
