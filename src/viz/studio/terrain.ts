import { sin, cos, abs, pow, wrap, hash, ease, bell, TAU, type Paint, type StudioScene } from './studio';
import { stars, sun } from './scenery';
import { body } from './worlds';

// Samples in the moving grid remain fixed in mountain space. Reuse the base
// height and spectral gain until a row leaves the view. Only the incoming
// rows need new trigonometry, even if audio or the viewport changes meanwhile.
const RIDGE_ROWS = 152;
const RIDGE_COLS = 109;
const ridges = new WeakMap<StudioScene, { row: number; values: Float32Array }[]>();

function mountains(s: StudioScene) {
  let cache = ridges.get(s);
  if (!cache) {
    cache = Array.from({ length: RIDGE_ROWS }, () => ({
      row: NaN, values: new Float32Array(RIDGE_COLS * 2),
    }));
    ridges.set(s, cache);
  }
  return cache;
}

function mountainRow(row: number, cache: ReturnType<typeof mountains>, path: number) {
  const slot = cache[wrap(row, RIDGE_ROWS)];
  const data = slot.values;
  if (slot.row === row) return data;
  slot.row = row;
  const v = row * 0.8;
  for (let i = 0; i < RIDGE_COLS; i++) {
    const x = (i - 54) * 0.705;
    const e = ease((abs(x - path) - 1.7) / 23);
    const crag = 0.35 * sin(0.31 * v + 0.44 * x) + 0.22 * sin(0.57 * x - 0.17 * v) + 0.15 * sin(1.7 * x + 1.26 * v);
    data[2 * i] = e * (10.1 + 14.5 * crag) + 0.34 * cos(0.19 * v + 1.13 * x);
    data[2 * i + 1] = e * 3.31;
  }
  return data;
}

/** A serrated mountain pass. The snow line is picked out by the upper spectrum. */
export const ridgeline: Paint = (s, f, t) => {
  s.grade(103, -56, 24, 123);
  s.view(2.4 * sin(t * 0.92), 4.2 + 1.15 * cos(t * 0.85), 5, 0, 2.51, -18, 77 + s.hit * 6, 0.26 * sin(t));
  const run = 24 * t;
  s.sky(s.fill, 0.64, -0.13, 0.15);
  const cache = mountains(s);
  const ridge = s.surface(0, RIDGE_COLS, RIDGE_ROWS, 'alpine');
  let px = 0, pz = 0;
  for (let j = 0; j < RIDGE_ROWS; j++) {
    const row = 10 - j - Math.floor(run / 0.8);
    const v = row * 0.8, z = v + run;
    const path = 2.11 * sin(v * 0.15);
    const land = mountainRow(row, cache, path);
    let lastX = 0, lastY = 0;
    for (let i = 0; i < RIDGE_COLS; i++) {
      const x = (i - 54) * 0.705;
      const y = land[2 * i] + land[2 * i + 1] * f.spectrum[abs(i - 54)];
      const high = ease((y - 6.7) / 4.6);
      ridge.point(i, j, x, y, z, s.mix(s.side, s.steel, 0.36 + 0.64 * high), 0.46 + 0.58 * high);
      ridge.flow(i, j, x * 0.045, v * 0.045);
      if (i && row % 8 === 0 && high > 0.24)
        s.beam(lastX, lastY + 0.06, z, x, y + 0.06, z, 0.034, s.hot, 0.54 + high);
      lastX = x; lastY = y;
    }
    if (j) s.beam(px, 0.48, pz, path, 0.48, z, 0.099, s.fill, 1.91);
    px = path; pz = z;
    if (row % 5 === 0) {
      for (const d of [-1, 1]) {
        s.part('basalt', path + 2.51 * d, 0, z, 0.33, 1.84, 0.41, s.steel, 0.47, 0, 0, 0, 'stone');
        s.gem(path + 2.51 * d, 0.96, z, 0.113, s.hot, 2.12);
        s.halo(path + 2.51 * d, 0.96, z, 2.42, s.main, 0.66);
      }
    }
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
  s.sky(s.side, 0.53, -0.08, -0.11, 0.26);
  const drift = t * 3.86;
  const sea = s.surface(0, 64, 78, 'water');
  for (let j = 0; j < 78; j++) for (let i = 0; i < 64; i++) {
    const x = (i - 31.5) * 0.84, z = 12 - j;
    const y = -0.42 + 0.083 * sin(0.61 * x + 0.75 * z - t) + 0.069 * cos(2.13 * z + 0.97 * x + t * 0.8);
    const channel = x - 1.54 * cos((z - drift) * 0.41);
    const glint = bell((channel + 2.83) * 0.51) + 0.37 * bell(channel * 0.31);
    sea.point(i, j, x, y, z, s.mix(s.side, s.steel, 0.36 * glint), 0.24 + 0.47 * glint);
    sea.flow(i, j, x * 0.125, (z - drift * 0.46) * 0.16);
  }
  for (let i = 0; i < 18; i++) {
    const z = 13 - wrap(4 * i - drift, 72);
    const channel = 1.54 * cos((z - drift) * 0.41);
    for (let j = -6; j <= 6; j++) {
      const k = 16 * i + j, r = hash(k);
      const x = j * 3.81 + 1.1 * sin(0.72 * k) + channel;
      const depth = z + sin(3.77 * k);
      const y = -0.61 + 0.105 * sin(t * 1.25 + 3.1 * k) + 0.16 * f.spectrum[abs(k) % 101];
      const radius = j === 0 ? 0.33 + r * 1.21 : 2.47 + 1.42 * hash(k + 100);
      const tilt = 0.14 * sin(t + 0.63 * k);
      s.part('floe', x, y, depth, radius, 0.66 + 0.92 * r, 1.13 * radius,
        s.steel, 0.78 + 0.21 * r, tilt, k, tilt * 0.68, 'ice');
      if (abs(j) >= 3 && r > 0.27) {
        const h = 2.21 + r ** 2 * 10.4 + f.sub * 0.61;
        s.part('glacier', x, y + 0.31 * h, depth, 5.36, h, 6.96, s.steel, 0.98, 0.047, k, sin(k) * 0.12, 'ice');
        s.part('glacier', x - 1.82, y + 0.21 * h, depth + 1.5, 3.64, h * 0.79, 3.71,
          s.mix(s.side, s.steel, 0.46), 0.97, -0.12, k, 0.19, 'ice');
        s.halo(x, y + 0.46, depth + 2.8, 6.68, s.side, 0.53, 1.64);
      } else if (r > 0.21) {
        for (let u = 0; u < 3; u++) {
          const a = u * TAU / 3 + k;
          s.part('floe', x + radius * 0.63 * cos(a), y + 0.27, depth + radius * 0.72 * sin(a),
            0.41 + r * 0.74, 0.33, 0.43 + r * 0.52, s.side, 1.22, 0.14, a, tilt, 'ice');
        }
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
  s.sky(s.side, 0.37, 0.11, 0.27);
  const coal = s.surface(0, 45, 62, 'rockface');
  const lava = s.surface(1, 62, 19, 'molten');
  for (let j = 0; j < 62; j++) {
    const z = 11 - j * 1.19 + wrap(travel, 1.19);
    const v = z - travel;
    const center = 2.4 * sin(0.23 * v) + 0.71 * sin(0.62 * v);
    let prevX = 0, prevY = 0;
    for (let i = 0; i < 45; i++) {
      const x = (i - 22) * 0.94;
      const path = abs(x - center);
      const mound = pow(path * 0.077, 1.61);
      const y = -0.28 + mound * (3.4 + 1.62 * sin(v * 0.63 + x) + 0.92 * cos(x * 2 - v));
      const fault = ease(1.41 - path * 0.79);
      coal.point(i, j, x, y, z, s.mix(s.steel, s.side, 0.64), 0.38 + 0.94 * fault);
      coal.flow(i, j, x * 0.16, v * 0.11);
      if (i && Math.round(v / 1.19) % 2 === 0 && path < 7) s.beam(prevX, prevY + 0.03, z, x, y + 0.03, z, (0.031 + f.bass * 0.036) * (0.25 + fault), s.fill, 0.74 + fault);
      prevX = x; prevY = y;
    }
    const bright = 0.6 + 0.52 * sin(v * 2.31 - t * 3);
    for (let k = 0; k < 19; k++) {
      const u = (k - 9) / 9;
      const x = center + u * (2.29 + 0.49 * sin(v));
      const swirl = 0.5 + 0.5 * sin(u * 13 + 1.45 * v + 1.71 * sin(v * 0.62 + x * 3.51) - 1.4 * t);
      const y = -0.075 + 0.064 * sin(3.26 * x + 1.74 * v);
      lava.point(j, k, x, y, z, s.mix(s.side, s.fill, swirl), (0.58 + 1.19 * pow(swirl, 4) + 0.35 * f.bass) * (1 - 0.79 * u * u));
      lava.flow(j, k, u * 0.57 + sin(v * 0.48) * 0.16, v * 0.14 - t * 0.36);
    }
    s.halo(center, 0.026, z, 6.81, s.side, 0.23 + 0.11 * bright);
    s.gem(center + sin(v), 0, z, 0.028 + 0.052 * bright, s.fill, 1.56);
  }
  for (let i = 0; i < 117; i++) {
    const z = 10 - wrap(hash(i * 137) * 68 - travel, 68);
    const v = z - travel;
    const center = 2.4 * sin(0.23 * v) + 0.71 * sin(0.62 * v);
    const d = (i % 2 ? 1 : -1);
    const x = center + d * (1.83 + 4.24 * hash(91 + i));
    const h = 0.68 + hash(i + 981) * 2.19;
    s.part('basalt', x, -0.37, z, 1.23, h, 2.11, s.mix(s.steel, s.side, 0.67), 0.63,
      0.21, i, 0.15 * d, 'stone');
    s.halo(x - 0.54 * d, 0.037, z, 2.46, s.fill, 0.53, 0.82);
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
  s.sky(s.side, 0.79, -0.14, 0.22);
  for (const side of [-1, 1]) {
    const wall = s.surface(side > 0 ? 1 : 0, 84, 23, 'rockface');
    for (let k = 0; k < 23; k++) {
      let xx = 0, yy = 0;
      for (let j = 0; j < 84; j++) {
        const z = 6.45 - j * 1.2 + wrap(run, 1.2);
        const v = run - z;
        const y = -2.54 + k * 1.06 + 0.94 * sin(v * 0.24 + k * 0.39) + 0.73 * cos(v * 0.135);
        const width = 5.43 + y * 0.24 + 0.47 * cos(k * 0.93 + v * 0.53) + 0.93 * sin(k * 0.34 + side * v * 0.33);
        const x = path(v) - base + side * width;
        const vein = 0.52 + 0.18 * sin(k + v * 0.23);
        wall.point(j, k, x, y, z, s.mix(s.steel, s.side, vein), 0.54 + 0.42 * sin(k * 2 + v * 0.16));
        wall.flow(j, k, 0.036 * v, 0.085 * k + 0.041 * sin(0.27 * v));
        if (j && k % 4 === 2) s.beam(xx - side * 0.11, yy, z + 1.2, x - side * 0.11, y, z, 0.083,
          k < 9 ? s.main : s.fill, 1.42 + f.spectrum[k]);
        xx = x; yy = y;
      }
    }
  }
  const water = s.surface(2, 32, 84, 'water');
  for (let j = 0; j < 84; j++) {
    const z = 6.45 - j * 1.2 + wrap(run, 1.2);
    const v = run - z;
    const center = path(v) - base;
    for (let i = 0; i < 32; i++) {
      const x = (i - 15.5) * 0.48;
      const ripple = sin(x * 1.43 - v * 0.71);
      water.point(i, j, center + x, -0.49 + 0.09 * ripple + 0.05 * sin(x + v * 2),
        z, s.mix(s.fill, s.steel, 0.26), 0.49 + 0.16 * ripple);
      water.flow(i, j, (path(v) + x) * 0.14, -v * 0.105);
    }
  }
  for (let i = 0; i < 92; i++) {
    const z = 7 - wrap(hash(i) * 83 - run, 83), v = run - z;
    const side = i % 2 ? 1 : -1;
    const h = 1.38 + 4.8 * hash(i + 819);
    const x = path(v) - base + side * (5.12 + hash(10 * i));
    s.part('basalt', x, -0.66, z, 1.94, h, 2.68, s.mix(s.steel, s.side, 0.52), 0.94,
      0.07, i, -0.11 * side, 'stone');
  }
  for (let i = 0; i < 237; i++) {
    const z = 3 - wrap(i * 1.97 - 1.24 * run, 70);
    s.light(path(run - z) - base + 6.57 * (hash(i) - 0.5), -0.41 + hash(i + 123) * 0.41, z, 0.043, 0.022, 0.93, s.hot, 1.54);
  }
  s.halo(0, 16, -32, 72, s.side, 0.75);
};

// Split each Gerstner-style swell into its x and (z,time) phases. The
// addition formula leaves only five sin/cos pairs per row in the live loop.
let seaColumns: Float64Array | undefined;
function columnWaves() {
  if (seaColumns) return seaColumns;
  const data = new Float64Array(141 * 10);
  for (let i = 0; i < 141; i++) {
    const x = (i - 70) * 0.45;
    const phases = [0.28 * x + 0.39 * sin(x * 0.67), x * 0.31, x * 1.18, x * 3.1, x];
    for (let k = 0; k < 5; k++) {
      data[i * 10 + k * 2] = cos(phases[k]);
      data[i * 10 + k * 2 + 1] = sin(phases[k]);
    }
  }
  return seaColumns = data;
}

/** Long ocean swells. The crest is a spray of individual, short-lived sparks. */
export const tidal: Paint = (s, f, t) => {
  s.grade(83, 151, 18, 91);
  s.view(2.5 * sin(t * 0.38), 3.03 + 0.59 * cos(t * 0.74), 9.3, 0, 0, -6, 66 + 4 * s.hit, -0.1 + 0.057 * cos(t));
  s.sky(s.fill, 0.74, -0.13, 0.16 + t * 0.013);
  const sea = s.surface(0, 141, 107, 'water');
  const height = (x: number, z: number) => {
    const p = 0.28 * x + 0.68 * z - t * 2.2 + 0.39 * sin(x * 0.67);
    const wave = 0.5 + 0.5 * cos(p);
    return (1.42 + 0.69 * f.bass) * wave ** 3 - 0.72 + 0.41 * cos(x * 0.31 - 0.46 * z + t * 1.8)
      + 0.17 * sin(x * 1.18 + z * 1.62 - 2.46 * t) + 0.06 * sin(x * 3.1 - z * 1.41 + t * 3.19);
  };
  const h = columnWaves();
  for (let j = 0; j < 107; j++) {
    const z = 10 - j * 0.58;
    const a = 0.68 * z - t * 2.2, b = -0.46 * z + t * 1.8;
    const c = z * 1.62 - 2.46 * t, d = -z * 1.41 + t * 3.19, e = z * 1.72 - t;
    const ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b);
    const cc = cos(c), sc = sin(c), cd = cos(d), sd = sin(d), ce = cos(e), se = sin(e);
    for (let i = 0; i < 141; i++) {
      const x = (i - 70) * 0.45, n = i * 10;
      const wave = 0.5 + 0.5 * (h[n] * ca - h[n + 1] * sa);
      const y = (1.42 + 0.69 * f.bass) * wave * wave * wave - 0.72
        + 0.41 * (h[n + 2] * cb - h[n + 3] * sb) + 0.17 * (h[n + 4] * sc + h[n + 5] * cc)
        + 0.06 * (h[n + 6] * sd + h[n + 7] * cd);
      const foam = ease((y - 0.49) * 1.67);
      const glint = bell((x - 0.19 * (9.4 - z)) * 0.61);
      const hue = s.mix(s.side, s.steel, 0.74 * foam);
      hue.lerp(s.main, 0.47 * glint);
      sea.point(i, j, x + 0.28 * (h[n + 8] * se + h[n + 9] * ce), y, z, hue, 0.32 + 0.59 * foam + 0.21 * glint + 0.042 * f.mid);
      sea.flow(i, j, x * 0.09 + y * 0.019, z * 0.098 - t * 0.18);
    }
  }
  for (let i = 0; i < 931; i++) {
    const x = (hash(i) - 0.5) * 32, z = 7.81 - 31 * hash(i + 831);
    const y = height(x, z);
    const p = wrap(t * 0.94 + i * 0.31);
    s.gem(x + 0.5 * p, y + 3.71 * p * (1 - p), z + p * 0.7, 0.023 + hash(i) * 0.028, s.steel, (1 - p) * ease((y - 0.21) * 2.3) * 2.13);
  }
  sun(s, 11, 6, -46, 6.82, s.main, 0.87);
  s.halo(-14, 2, -40, 97, s.fill, 0.51, 19);
  stars(s, 375, t);
};

/** The horizon mirrors a low sun. Long, sharp shadows race past like sundial hands. */
export const saltFlats: Paint = (s, f, t) => {
  s.grade(-58, 93, 21, 132);
  s.view(0, 1.11 + 0.42 * cos(t * 0.71), 4, 0, 0.66, -18, 69 + 8 * s.hit, 0.045 * sin(t * 0.85));
  s.sky(s.side, 0.54, -0.06, 0.11);
  const run = t * 28.2;
  const sunX = 10 * sin(t * 0.17);
  sun(s, sunX, 12.68, -81, 12.64, s.side, 0.87);
  sun(s, sunX, -12.68, -81, 12.64, s.side, 0.46);
  const film = s.surface(0, 65, 88, 'salt');
  for (let j = 0; j < 88; j++) for (let i = 0; i < 65; i++) {
    const x = (i - 32) * 2.64;
    const z = 8 - j * 1.62 + wrap(run, 1.62);
    const tint = bell((x - sunX * (4 - z) / 85) * 0.27);
    film.point(i, j, x, 0, z, s.mix(s.steel, s.side, tint), 0.48 + 0.34 * tint);
    film.flow(i, j, x * 0.071, (z - run) * 0.092);
  }
  for (let i = 0; i < 114; i++) {
    const z = 7 - wrap(i * 1.12 - run, 127.68);
    const fleck = hash(911 + i);
    s.light((fleck - 0.5) * 26, 0.016, z, fleck * 2.73, 0.014, 0.056, s.side, 0.41 + 0.41 * hash(i + 71));
    if (i % 2) continue;
    const d = (i % 4 ? 1 : -1);
    const x = d * (4.38 + 25 * hash(i + 511));
    const h = 0.81 + 16.56 * hash(i) + 0.72 * f.bass;
    const tilt = sin(i + 0.36 * t) * 0.26;
    for (const sign of [-1, 1]) {
      const power = sign > 0 ? 1 : 0.35;
      const flip = sign > 0 ? 0 : TAU * 0.5;
      s.part('basalt', x, sign * h * 0.46, z, 2.37, h, 1.67, s.steel, 0.97 * power,
        flip, 0, tilt * sign, 'stone');
      s.part('crystal', x - d * 0.91, sign * h * 0.29, z + 0.43, 0.84, 0.64 * h,
        0.96, s.fill, 0.93 * power, flip, 0, -0.29 * d * sign, 'silkMetal');
      s.light(x - 0.71, sign * h * 0.48, z + 0.78, 0.06, h, 0.052, s.main, 1.34 * power, 0, 0, tilt * sign);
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
  s.sky(s.side, 0.32, 0.38, t * 0.014, -0.3);
  stars(s, 1184, t, 1.76, 47);
  for (let k = 0; k < 5; k++) {
    const curtain = s.surface(k, 161, 7, true);
    const reflection = s.surface(k + 5, 161, 7, true);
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
        const brightness = v * (1 - 0.74 * u) * (0.72 + f.level);
        curtain.point(i, j, x + u * 3.51, y + h * u * u, z - u * 1.13, color, brightness);
        const shim = 0.38 * sin(x * 7 + 67 * u - t * 2.36);
        reflection.point(i, j, x + u * 3.51 + shim, -2.4 - y - h * u * u, z - u * 1.13,
          color, brightness * (0.19 + 0.28 * shim));
      }
      s.shaft(x, y, z, x + 2, y + 0.36 * h, z - 0.6, 0.17, k % 2 ? s.side : s.main, 0.49 * v);
    }
  }
  // A low inlet leaves a clear path through the centre for the reflected curtain.
  const bay = s.surface(10, 53, 35, 'salt');
  for (let j = 0; j < 35; j++) for (let i = 0; i < 53; i++) {
    const x = (i - 26) * 1.3, z = 11 - j * 1.23;
    bay.point(i, j, x, -1.2, z, s.side, 0.14);
    bay.flow(i, j, x * 0.057, z * 0.23 - 0.067 * t);
  }
  const shore = s.surface(11, 113, 31, 'alpine');
  const mirror = s.surface(12, 113, 31, 'rockface');
  for (let j = 0; j < 31; j++) for (let i = 0; i < 113; i++) {
    const x = (i - 56) * 0.74, z = -5.6 - j;
    const peak = 0.57 + abs(x) * 0.24 + 2.63 * sin(x * 0.27 + j * 0.17) ** 2;
    const height = peak * (0.76 + 0.42 * hash(j * 113 + i)) * sin(j * TAU / 60) * ease(j * 0.26);
    const warp = 0.18 * sin(j + x * 0.52 - t * 1.64);
    shore.point(i, j, x, -1.201 + height, z, s.steel, 0.32 + 0.16 * height);
    shore.flow(i, j, x * 0.091, z * 0.081);
    mirror.point(i, j, x + warp, -1.2 - height, z, s.steel, 0.082 + 0.28 * warp);
    mirror.flow(i, j, x * 0.091, z * 0.081);
  }
  s.halo(0, -0.63, -24, 58, s.side, 0.38, 8);
};
