import { sin, cos, abs, pow, wrap, hash, ease, type Paint } from './studio';
import { stars, sun } from './scenery';
import { body } from './worlds';

/** A serrated mountain pass. The snow line is picked out by the upper spectrum. */
export const ridgeline: Paint = (s, f, t) => {
  s.grade(103, -56, 24, 123);
  s.view(2.4 * sin(t * 0.92), 4.2 + 1.15 * cos(t * 0.85), 5, 0, 2.51, -18, 77 + s.hit * 6, 0.26 * sin(t));
  const run = 24 * t;
  const ridge = s.surface(0, 55, 76);
  for (let j = 0; j < 76; j++) {
    const z = 8 - j * 1.6 - wrap(run, 1.6), v = z - run;
    const path = 2.11 * sin(v * 0.15);
    let lastX = 0, lastY = 0;
    for (let i = 0; i < 55; i++) {
      const x = (i - 27) * 1.41;
      const u = abs(x - path);
      const e = ease((u - 1.7) / 23);
      const crag = 0.35 * sin(0.31 * v + 0.44 * x) + 0.22 * sin(0.57 * x - 0.17 * v) + 0.15 * sin(1.7 * x + 1.26 * v);
      const y = e * (10.1 + 14.5 * crag + f.spectrum[abs(i - 27)] * 3.31) + 0.34 * cos(0.19 * v + 1.13 * x);
      const high = ease((y - 6.7) / 4.6);
      ridge.point(i, j, x, y, z, s.mix(s.side, s.steel, high), 0.34 + 0.49 * high);
      if (i && Math.round(v / 1.6) % 4 === 0) s.beam(lastX, lastY + 0.06, z, x, y + 0.06, z, 0.043, high > 0.3 ? s.hot : s.main, 0.68 + high);
      lastX = x; lastY = y;
    }
    s.light(path, 0.53, z, 0.17, 0.09, 1.38, s.fill, 1.72);
  }
  sun(s, 7, 9, -74, 9.3, s.fill);
  s.halo(0, 8, -47, 92, s.side, 0.47, 38);
};

/** A moving field of mirrored ice slabs and deep blue fissures beneath an oversized moon. */
export const iceShelf: Paint = (s, f, t) => {
  s.grade(95, 132, 16, 95);
  s.view(3.74 * sin(t * 0.21), 3.61 + 0.65 * cos(t * 0.51), 9, 0, 1.3, -5, 62 + f.bass * 4, 0.036 * sin(t * 0.79));
  body(s, 0, 'moon', -13, 11, -53, 11.5, s.side, s.steel, t, 1.7);
  s.halo(-13, 10, -54, 73, s.side, 0.62);
  stars(s, 453, t);
  s.light(0, -1.21, -30, 105, 0.16, 101, s.fill, 0.33 + 0.2 * f.mid);
  const drift = t * 3.86;
  for (let i = 0; i < 18; i++) {
    const z = 13 - wrap(4 * i - drift, 72);
    for (let j = -7; j <= 7; j++) {
      const k = 16 * i + j;
      const x = j * 3.63;
      const r = hash(k);
      const y = -1.01 + 0.41 * sin(t * 1.25 + 3.1 * k) + 0.24 * f.spectrum[abs(k) % 101];
      s.part('panel', x, y, z, 3.58, 1.36, 3.94, s.steel, 0.17 + 0.072 * r, r * 0.09, 0, 0.13 * sin(k));
      if (abs(j) >= 3 && r > 0.42) {
        s.part('facet', x, y + 1.08, z, 4.7, r * 14 + s.hit, 4.4, s.side, 0.73, r * 0.4, k, sin(k) * 0.41);
        s.part('facet', x - 1.32, y + 0.64, z - 0.91, 2.67, 7.72 * r, 3.6, s.main, 0.84, r * -0.34, k, 0.27);
      }
    }
  }
  for (let i = 0; i < 319; i++) {
    const x = 44 * hash(i) - 22 + sin(i + t);
    const y = wrap(i * 2.32 - t * (0.77 + hash(i + 721)), 18);
    const z = 9 - wrap(i * 1.69 - drift, 49);
    s.gem(x, y, z, 0.018 + 0.032 * hash(i + 32), s.white, 0.72 + f.high);
  }
};

/** A cracked volcanic bed. Displaced crust exposes an incandescent river and ejecta. */
export const lavaFlow: Paint = (s, f, t) => {
  s.grade(-70, -43, 16, 76);
  s.view(0.56 * cos(t), 5.52 + 1.43 * sin(t * 0.84), 6, 0, -0.57, -4, 68 + s.hit * 6, 0.27 * sin(0.78 * t));
  const travel = 15 * t;
  const coal = s.surface(0, 45, 62);
  const lava = s.surface(1, 62, 19, true);
  for (let j = 0; j < 62; j++) {
    const z = 11 - j * 1.19 - wrap(travel, 1.19);
    const v = z - travel;
    const center = 2.4 * sin(0.23 * v) + 0.71 * sin(0.62 * v);
    let prevX = 0, prevY = 0;
    for (let i = 0; i < 45; i++) {
      const x = (i - 22) * 0.94;
      const path = abs(x - center);
      const mound = pow(path * 0.077, 1.61);
      const y = -0.28 + mound * (3.4 + 1.62 * sin(v * 0.63 + x) + 0.92 * cos(x * 2 - v));
      const fault = ease(1.41 - path * 0.79);
      coal.point(i, j, x, y, z, s.mix(s.steel, s.side, 0.64), 0.15 + 0.88 * fault);
      if (i && Math.round(v / 1.19) % 2 === 0 && path < 7) s.beam(prevX, prevY + 0.03, z, x, y + 0.03, z, (0.031 + f.bass * 0.036) * (0.25 + fault), s.fill, 0.74 + fault);
      prevX = x; prevY = y;
    }
    const bright = 0.6 + 0.52 * sin(v * 2.31 - t * 3);
    for (let k = 0; k < 19; k++) {
      const u = (k - 9) / 9;
      const x = center + u * (2.29 + 0.49 * sin(v));
      const swirl = 0.5 + 0.5 * sin(u * 13 + 1.45 * v + 1.71 * sin(v * 0.62 + x * 3.51) - 1.4 * t);
      const y = -0.075 + 0.064 * sin(3.26 * x + 1.74 * v);
      lava.point(j, k, x, y, z, s.mix(s.side, s.fill, swirl), (0.43 + 1.67 * pow(swirl, 4) + 0.35 * f.bass) * (1 - u * u));
    }
    s.halo(center, 0.026, z, 6.81, s.side, 0.23 + 0.11 * bright);
    s.gem(center + sin(v), 0, z, 0.028 + 0.052 * bright, s.fill, 1.56);
  }
  for (let i = 0; i < 297; i++) {
    const z = 10 - wrap(hash(i) * 58 - travel, 58);
    const v = z - travel;
    const x = 2.4 * sin(0.23 * v) + 0.71 * sin(0.62 * v);
    const p = wrap(hash(i * 37) + t * (0.33 + hash(3 + i)));
    const h = 0.77 + 6.4 * hash(i + 371);
    const cx = x + (hash(i + 662) - 0.5) * p * 13.51;
    const y = 4 * p * (1 - p) * h;
    s.beam(cx, y, z, cx + 0.052, y + (2 * p - 1) * 0.36, z - 0.14, 0.04, i % 7 ? s.fill : s.main, 1.46);
  }
  s.halo(0, 0.21, -26, 42, s.side, 0.47);
};

/** A narrow sandstone gorge at speed, built from strata that continue through the bends. */
export const canyon: Paint = (s, f, t) => {
  s.grade(-63, 112, 13, 90);
  const run = t * 32;
  const path = (u: number) => 4.68 * sin(0.129 * u) + 1.36 * sin(u * 0.21);
  const base = path(run);
  s.view(-0.8 * cos(t), 2 + 1.27 * sin(t * 1.9), 1, path(run + 10) - base, 1.71, -10, 84 + s.hit * 11, 0.36 * sin(run * 0.129 + 0.68));
  for (const side of [-1, 1]) {
    const wall = s.surface(side > 0 ? 1 : 0, 84, 23);
    for (let k = 0; k < 23; k++) {
      let xx = 0, yy = 0;
      for (let j = 0; j < 84; j++) {
        const z = 6.45 - j * 1.2 - wrap(run, 1.2);
        const v = run - z;
        const y = -2.54 + k * 1.06 + 0.94 * sin(v * 0.24 + k * 0.39) + 0.73 * cos(v * 0.135);
        const width = 5.43 + y * 0.24 + 0.47 * cos(k * 0.93 + v * 0.53) + 0.93 * sin(k * 0.34 + side * v * 0.33);
        const x = path(v) - base + side * width;
        wall.point(j, k, x, y, z, k % 2 ? s.side : s.steel, 0.52 + 0.32 * sin(k + v * 0.23));
        if (j && k % 4 === 2) s.beam(xx - side * 0.11, yy, z + 1.2, x - side * 0.11, y, z, 0.083,
          k < 9 ? s.main : s.fill, 1.42 + f.spectrum[k]);
        xx = x; yy = y;
      }
    }
  }
  s.box(0, -0.67, -46, 68, 0.4, 106, s.fill, 0.58);
  for (let i = 0; i < 237; i++) {
    const z = 3 - wrap(i * 1.97 - 1.24 * run, 70);
    s.light(path(run - z) - base + 6.57 * (hash(i) - 0.5), -0.41 + hash(i + 123) * 0.41, z, 0.043, 0.022, 0.93, s.hot, 1.54);
  }
  s.halo(0, 16, -32, 72, s.side, 0.75);
};

/** Long ocean swells. The crest is a spray of individual, short-lived sparks. */
export const tidal: Paint = (s, f, t) => {
  s.grade(83, 151, 18, 91);
  s.view(2.5 * sin(t * 0.38), 2.53 + 0.72 * cos(t * 0.74), 9.3, 0, 0, -6, 66 + 4 * s.hit, -0.1 + 0.057 * cos(t));
  const sea = s.surface(0, 82, 61);
  const height = (x: number, z: number) => {
    const p = 0.28 * x + 0.68 * z - t * 2.2 + 0.39 * sin(x * 0.67);
    const wave = 0.5 + 0.5 * cos(p);
    return (1.42 + 0.69 * f.bass) * wave ** 3 - 0.72 + 0.41 * cos(x * 0.31 - 0.46 * z + t * 1.8)
      + 0.17 * sin(x * 1.18 + z * 1.62 - 2.46 * t) + 0.06 * sin(x * 3.1 - z * 1.41 + t * 3.19);
  };
  for (let j = 0; j < 61; j++) {
    const z = 10 - j * 1.03;
    for (let i = 0; i < 82; i++) {
      const x = (i - 41) * 0.74;
      const y = height(x, z);
      const foam = ease((y - 0.49) * 1.67);
      sea.point(i, j, x + 0.28 * sin(1.72 * z + x - t), y, z, s.mix(s.fill, s.side, 0.39 + 0.61 * foam), 0.19 + 0.21 * foam + 0.042 * f.mid);
    }
  }
  for (let i = 0; i < 415; i++) {
    const x = (hash(i) - 0.5) * 32, z = 7.81 - 31 * hash(i + 831);
    const y = height(x, z);
    const p = wrap(t * 0.94 + i * 0.31);
    s.gem(x + 0.5 * p, y + 3.71 * p * (1 - p), z + p * 0.7, 0.037, s.hot, (1 - p) * ease((y - 0.21) * 2.3) * 2.9);
  }
  sun(s, 11, 6, -46, 6.82, s.main, 0.87);
  s.halo(-14, 2, -40, 97, s.fill, 0.51, 19);
  stars(s, 375, t);
};

/** The horizon mirrors a low sun. Long, sharp shadows race past like sundial hands. */
export const saltFlats: Paint = (s, f, t) => {
  s.grade(-58, 93, 21, 132);
  s.view(0, 1.11 + 0.42 * cos(t * 0.71), 4, 0, 0.66, -18, 69 + 8 * s.hit, 0.045 * sin(t * 0.85));
  const run = t * 28.2;
  const sunX = 10 * sin(t * 0.17);
  sun(s, sunX, 3.12, -81, 19, s.side, 0.82);
  sun(s, sunX, -3.12, -81, 19, s.side, 0.58);
  for (let i = 0; i < 114; i++) {
    const z = 7 - wrap(i * 1.12 - run, 127.68);
    s.light(0, 0, z, 176, 0.014, 0.051 + 0.12 * hash(i), s.main, 0.29 + 0.46 * hash(i + 71));
    if (i % 2) continue;
    const d = (i % 4 ? 1 : -1);
    const x = d * (4.38 + 25 * hash(i + 511));
    const h = 0.81 + 16.56 * hash(i) + 0.72 * f.bass;
    const tilt = sin(i + 0.36 * t) * 0.26;
    for (const sign of [-1, 1]) {
      const power = sign > 0 ? 1 : 0.35;
      s.box(x, sign * h * 0.48, z, 1.69, h, 0.95, s.steel, 0.31 * power, 0, 0, tilt * sign);
      s.light(x - 0.71, sign * h * 0.48, z + 0.51, 0.08, h, 0.052, s.fill, 1.7 * power, 0, 0, tilt * sign);
    }
    s.beam(x, 0, z, x + d * h * 0.71, 0, z + h * 2.21, 0.09, s.side, 0.51);
  }
  stars(s, 482, t);
  s.halo(0, 0, -67, 155, s.fill, 0.42, 10);
};

/** Ribbons of atmospheric light over a changing mountain silhouette. Each ray has
 * distinct altitude, local brightness and tilt along the magnetic field. */
export const aurora: Paint = (s, f, t) => {
  s.grade(92, 165, 29, 99);
  s.view(2.37 * sin(t * 0.23), 1.32, 9.6, 0, 4.36, -18, 57 + 3 * s.hit, 0.055 * sin(0.31 * t));
  stars(s, 897, t, 1.42, 47);
  for (let k = 0; k < 5; k++) {
    const curtain = s.surface(k, 161, 7, true);
    for (let i = 0; i < 161; i++) {
      const x = (i - 80) * 0.58;
      const a = x * 0.23 + t * 0.66 + 0.91 * k;
      const z = -9 - k * 6.6 + 4.3 * cos(a * 0.65) + 2.5 * cos(1.41 * a);
      const y = 2 + k * 0.46 + 2.07 * sin(0.74 * a) + sin(2.32 * a);
      const h = 8.3 + 4.36 * cos(a * 1.32) + 3.6 * f.spectrum[i % 116];
      const v = 0.21 + 0.33 * hash(i * 0.34 + k * 17);
      for (let j = 0; j < 7; j++) {
        const u = j / 6;
        const color = j > 4 ? s.fill : k % 2 ? s.side : s.main;
        curtain.point(i, j, x + u * 3.51, y + h * u * u, z - u * 1.13, color, v * (1 - 0.74 * u) * (0.81 + f.level));
      }
      s.beam(x, y, z, x + 2, y + 0.36 * h, z - 0.6, 0.024, k % 2 ? s.side : s.main, 0.47 * v);
    }
  }
  for (let i = 0; i < 112; i++) {
    const x = (i - 56) * 0.74;
    const h = 3.9 + 7.17 * hash(i) + 0.35 * abs(x);
    s.part('rock', x, -5.32, -9.4 - hash(i + 21) * 12, 4.33, h, 4.53, s.steel, 0.19, 0, i);
  }
  s.halo(0, -0.63, -24, 58, s.side, 0.38, 8);
};
