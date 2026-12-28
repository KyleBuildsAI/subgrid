import { TAU, PI, half, sin, cos, abs, floor, max, min, wrap, bell, type Paint, type StudioScene } from './studio';
import { platform, dial } from './scenery';

/** A graticule with a live waveform running through a luminous ribbon.
 * A quiet, three-dimensional carrier keeps the screen alive with the deck paused. */
export const oscilloscope: Paint = (s, f, t) => {
  s.grade(101, -56, 19, 66);
  s.view(5.28 * sin(t * 0.68), 2.41 * sin(t * 0.57), 15.6, 0, 0, 0, 49 + 4 * f.bass, 0.081 * cos(t * 0.79));
  s.part('panel', 0, 0, -2.1, 21.2, 11.8, 1.72, s.steel, 0.46);
  s.part('panel', 0, 0, -1.57, 20.62, 11.16, 1.34, s.dark, 0.24);
  for (let i = -10; i <= 10; i++) {
    s.light(i, 0, -0.61, 0.021, 10.32, 0.035, s.side, i === 0 ? 0.63 : 0.17);
    if (abs(i) <= 5) s.light(0, i, -0.61, 20.14, 0.024, 0.021, s.side, i === 0 ? 0.63 : 0.17);
    s.light(i, 5.37, -0.86, 0.78, 0.09, 0.11, i > 6 ? s.fill : s.main, 0.22 + f.spectrum[5 * (i + 10)]);
  }
  const band = s.surface(0, 256, 5, true);
  let a = 0, b = 0;
  for (let i = 0; i <= 255; i++) {
    const u = i / 255, x = (u - 0.5) * 19.8;
    const p = 4.21 * t - 17 * u;
    const gate = sin(PI * u);
    const sample = (f.wave[max(0, i - 1)] + f.wave[min(255, i + 1)] + f.wave[i] * 2) * 0.25;
    const y = gate * (sample * 3.17 + sin(p) * (1.31 - 0.83 * f.level) + 0.68 * cos(3.02 * p));
    const z = 0.28 + gate * (cos(0.57 * p) + 1.16);
    const scan = bell((u - wrap(t * 0.61)) * 8.11);
    const c = s.mix(s.main, s.hot, scan);
    if (i) s.beam(x - 19.8 / 255, a, b, x, y, z, 0.083 + scan * 0.036, c, 1.87 + f.mid);
    for (let j = 0; j < 5; j++) band.point(i, j, x, y + (j - 2) * (0.41 + 0.43 * scan), z - 0.08, c, 0.56);
    if (i % 5 === 0) s.halo(x, y, z, 1.29 + f.high, c, 0.46 + scan);
    a = y;
    b = z;
  }
  s.halo(0, 0, 0.1, 29, s.side, 0.27, 14);
};

/** Machined deck, cue lamp, platter strobe and swinging arm. The spectrum spins
 * around the label while the stylus tracks the groove, slowly moving inward. */
export const platter: Paint = (s, f, t) => {
  s.grade(-58, 127, 21, 72);
  const a = 0.59 * sin(t * 0.56);
  s.view(12 * sin(a), 14 + 3.13 * sin(t * 0.78), 11 * cos(a), 0.81, 0, 0, 51 + 3.27 * s.hit, 0.27 * sin(t * 0.37));
  s.part('panel', 0.84, -1.21, 0, 21.73, 1.71, 16.4, s.steel, 0.59);
  s.part('panel', 0.84, -0.32, 0, 21.26, 0.24, 16.14, s.dark, 0.93);
  platform(s, 0.61, 7.17, s.main, 3.49 * t);
  s.part('coin', 0, 0.71, 0, 12.89, 0.17, 12.89, s.steel, 0.14);
  for (let i = 0; i < 27; i++) {
    s.ring(0, 0.806, 0, 2.31 + 0.15 * i, i % 6 ? s.steel : s.main, i % 6 ? 0.079 : 0.26, half);
  }
  for (let i = 0; i < 112; i++) {
    const u = i * TAU / 112 + 3.49 * t, h = 0.057 + 1.51 * f.spectrum[i];
    s.light(2.84 * cos(u), 0.83 + h * 0.5, 2.84 * sin(u), 0.87, h, 0.066, i % 5 ? s.fill : s.hot, 0.77, 0, -u);
  }
  s.part('coin', 0, 0.81, 0, 4.2, 0.11, 4.2, s.main, 0.61, 0, 0, 0, 'lit');
  s.part('drum', 0, 1.11, 0, 0.61, 0.52, 0.61, s.white, 1.66);
  for (let i = -1; i <= 1; i++) {
    const q = t * 3.49 + i * 0.24;
    s.box(1.31 * cos(q), 0.92, 1.31 * sin(q), 0.81 - 0.28 * i, 0.071, 0.23, s.dark, 0.71, 0, -q);
  }
  const x = 4.57 + 1.03 * cos(t * 0.39);
  s.part('drum', 9.2, 0.87, -4.61, 2.48, 2.13, 2.48, s.steel, 0.79);
  s.ring(9.2, 1.99, -4.61, 1.03, s.side, 1.41, half);
  s.beam(9.2, 2.1, -4.61, x + 1.24, 1.76, 0.37, 0.34, s.white, 1.48, true);
  s.beam(x + 1.24, 1.76, 0.37, x, 1.33, 1.2, 0.29, s.white, 1.48, true);
  s.part('panel', x, 1.21, 1.23, 0.66, 0.61, 1.51, s.side, 1.1, 0.09, -0.87);
  s.halo(x - 0.37, 1.19, 1.61, 2.81, s.main, 1.36 + f.snare, 2.81, true);
  for (let i = 0; i <= 22; i++) {
    const z = 6 - i * 0.34;
    s.light(9.67, -0.15, z, 1.73, 0.061, 0.19, i > 17 ? s.side : s.main, f.level * 22 >= i ? 0.83 : 0.11);
  }
  s.part('drum', -8.16, 0.08, 5.87, 2.03, 0.56, 2.03, s.steel, 1.17);
  s.ring(-8.16, 0.39, 5.87, 0.83, s.side, 2.13, half);
};

/** A fast flight along the frets of an electric bass.
 * Bass, low mids and kick excite the strings. */
export const bassline: Paint = (s, f, t) => {
  s.grade(-53, 124, 12, 73);
  s.view(2.81 * sin(t * 1.7), 3.11 + 1.26 * cos(t * 1.19), 7.61, 0, 0.41, -6.51, 83 + 4 * s.hit, 0.28 * sin(t * 1.23));
  s.box(0, -2.4, -27, 15.6, 0.81, 82, s.steel, 0.18);
  for (let i = 0; i < 24; i++) {
    const z = 11 - wrap(i * 3.27 - t * 25, 78.48);
    s.box(0, -1.82, z, 15.61, 0.28, 0.43, s.steel, 1.15);
    s.light(0, -1.65, z, 15.52, 0.041, 0.071, i % 4 ? s.main : s.side, 1.29);
    for (const sign of [-1, 1]) {
      const h = 0.61 + 7.12 * f.spectrum[(i * 5) % 104];
      s.part('drum', sign * 8.71, h * 0.5 - 2.06, z, 1.43, h, 1.43, s.steel, 0.69);
      s.ring(sign * 8.71, h - 1.97, z, 0.62, s.fill, 2.47, half);
      s.halo(sign * 8.71, h - 1.92, z, 3.43, s.fill, 0.87);
    }
  }
  for (let j = 0; j < 4; j++) {
    const x = (j - 1.5) * 3.73, c = j % 2 ? s.side : s.main;
    const gain = 0.45 + f.spectrum[11 + 9 * j] + 0.51 * s.hit;
    let y = 0;
    for (let i = 1; i <= 139; i++) {
      const z = 10 - i * 0.51;
      const phase = z * (0.31 + j * 0.068) + t * 8.19;
      const amp = 0.81 + 0.51 * cos(z * 0.17 + 2.13 * t);
      const h = (sin(phase) + 0.26 * sin(2.6 * phase)) * gain * amp + 0.81;
      const w = 0.23 - 0.046 * j;
      s.beam(x, y, z + 0.51, x, h, z, w, c, 1.03 + f.lowMid * 0.81);
      if (i % 2 === 0) s.halo(x, h, z, 1.46, c, 0.42);
      y = h;
    }
  }
  s.halo(0, 3, -56, 71, s.fill, 0.93, 44);
};

/** An instrument wall of analogue meters. Each needle monitors a separate band.
 * The redlines and bulbs sit behind the needle. */
export const vuWall: Paint = (s, f, t) => {
  s.grade(-66, 129, 19, 64);
  s.view(4.82 * sin(t * 1.39), 2.13 * cos(t * 1.7), 14.98, 0, 0, 0, 51 + 3.84 * f.kick, 0.12 * sin(t * 1.13));
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 5; i++) {
      const x = (i - 2) * 4.81, y = (j - 1) * 3.73, z = x * x * 0.024;
      const level = min(1, 1.24 * f.spectrum[(5 * j + i) * 8 + 4] + 0.21 * f.level);
      const c = j === 1 ? s.main : s.fill;
      s.part('panel', x, y, z, 4.63, 3.49, 1.31, s.steel, 0.41);
      s.part('panel', x, y, z + 0.44, 4.31, 3.16, 0.81, s.dark, 0.38);
      s.halo(x, y, z + 0.87, 5.4, c, 0.14 + 0.21 * level, 3.62);
      for (let k = 0; k <= 24; k++) {
        const p = half + 0.89 - k * 1.78 / 24, major = k % 4 === 0;
        const dx = cos(p), dy = sin(p);
        const tint = k >= 19 ? s.side : c;
        const lit = level * 24 >= k;
        s.light(x + dx * 2.1, y - 1.13 + dy * 2.1, z + 0.91, major ? 0.38 : 0.18, 0.054, 0.051, tint, lit ? 1.31 : 0.42, 0, 0, p);
        s.light(x + dx * 2.43, y - 1.13 + dy * 2.43, z + 0.93, 0.19, 0.14, 0.068, tint, lit ? 0.83 : 0.06, 0, 0, p);
      }
      const a = half + 0.89 - 1.78 * level;
      s.beam(x, y - 1.13, z + 1, x + cos(a) * 2.21, y - 1.13 + sin(a) * 2.21, z + 1, 0.056, s.hot, 1.93);
      s.part('drum', x, y - 1.13, z + 1.05, 0.57, 0.21, 0.57, s.steel, 0.86, half);
      s.ring(x, y - 1.13, z + 1.18, 0.19, s.side, 1.61);
    }
  }
};

/** Bass cabinets with flexible, concentric speaker cones. The two stacks use
 * separate frequency bands. The centres move towards the listener on transients. */
export const twins: Paint = (s, f, t) => {
  s.grade(-49, 109, 19, 62);
  s.view(6.8 * sin(t * 0.77), 1.49 * cos(t * 1.11), 15.73 - s.hit, 0, 0, 0.31, 53 + 5.6 * s.hit, 0.11 * sin(t * 0.82));
  for (let j = 0; j < 2; j++) {
    const x = j ? 5.12 : -5.12, c = j ? s.main : s.fill;
    s.part('panel', x, 0, -1.02, 9.91, 12.29, 3.41, s.steel, 0.34);
    s.part('panel', x, 0, -0.71, 9.34, 11.67, 3.24, s.dark, 0.54);
    const y = -1.37;
    const slam = (j ? f.sub : f.bass) * 0.57 + f.kick * 0.62;
    const cone = s.surface(j, 81, 18);
    for (let k = 0; k <= 17; k++) {
      const u = k / 17, r = 0.91 + u * 3.12;
      const depth = 0.92 + u * 0.36 + 1.24 * slam * (1 - u) + sin(PI * k * 0.67) * 0.09;
      for (let i = 0; i <= 80; i++) {
        const a = i * TAU / 80;
        cone.point(i, k, x + r * cos(a), y + r * sin(a), depth, c, 0.27 + 0.41 * u + 0.31 * slam);
      }
    }
    s.sphere(x, y, 0.91 + 1.24 * slam, 1.09, s.steel, 0.89);
    s.ring(x, y, 1.19 + 1.24 * slam, 1.11, c, 1.87);
    s.ring(x, y, 1.34, 3.93, s.steel, 0.56, 0, 0, 0, true);
    s.ring(x, y, 1.37, 4.28, c, 0.79 + 1.21 * slam);
    dial(s, x, y, 1.76, 3.57, j * PI + t * (j ? 0.51 : -0.51), c, 80, 0.78 + slam);
    for (const d of [-1, 1]) {
      const xx = x + 2.32 * d;
      s.sphere(xx, 4.08, 1.12, 1.13, s.steel, 0.81);
      s.ring(xx, 4.08, 1.22, 1.37, s.side, 0.63 + 1.61 * f.high);
      s.halo(xx, 4.08, 2.31, 3.54, c, 0.53 + f.snare);
    }
  }
};

const traces = new WeakMap<StudioScene, {
  tick: number;
  at: number;
  last: Float32Array;
  bands: Float32Array;
}>();

/** Keep the last two seconds of real spectrum at a fixed 20 samples per second,
 * independent of the refresh rate. Reset the history after an absence. */
export const waterfall: Paint = (s, f, t) => {
  s.grade(94, -57, 12, 64);
  s.view(8.62 * sin(t * 0.81), 6.61 + 3.12 * cos(t * 1.18), 16, 0, 0.51, -6, 58 + 4 * f.kick, 0.13 * sin(t * 0.76));
  let state = traces.get(s);
  const tick = floor(t * 20 + 1e-7);
  if (!state) {
    state = { tick, at: -1, last: new Float32Array(128), bands: new Float32Array(41 * 128) };
    traces.set(s, state);
  }
  // Interpolate onto the fixed clock. Always copying the latest frame picks a
  // later point in a transient on a 60 Hz screen than on a 240 Hz screen.
  if (t < state.at || t - state.at > 0.15 || t === 0) {
    for (let k = 0; k <= 40; k++) state.bands.set(f.spectrum, k * 128);
  } else {
    for (let k = state.tick + 1; k <= tick; k++) {
      const u = min(1, (k / 20 - state.at) / (t - state.at));
      const base = wrap(k, 41) * 128;
      for (let i = 0; i < 128; i++) state.bands[base + i] = state.last[i] * (1 - u) + f.spectrum[i] * u;
    }
  }
  state.last.set(f.spectrum);
  state.at = t;
  state.tick = tick;
  const field = s.surface(0, 65, 40);
  const blend = max(0, t * 20 - tick);
  for (let j = 0; j < 40; j++) {
    const a = wrap(tick - j - 1, 41) * 128;
    const b = wrap(tick - j, 41) * 128;
    const age = j / 40;
    const z = 6.19 - age * 38.46;
    const power = (1 - age) * 0.86 + 0.41;
    let y = -2.76;
    for (let i = 0; i < 65; i++) {
      const x = (i - 32) * 0.41;
      const band = min(127, i * 2);
      const v = j === 0 ? f.spectrum[band] : state.bands[a + band] * (1 - blend) + state.bands[b + band] * blend;
      const h = -2.76 + v * 8.76 + 0.68 * sin(x * 0.81 + z * 0.59 + t * 2.17);
      const c = s.mix(s.side, s.main, min(1, v * 1.71));
      field.point(i, j, x, h, z, c, 0.21 + 0.35 * v);
      if (i && !(j % 2)) s.beam(x - 0.41, y + 0.049, z, x, h + 0.049, z, 0.037, v > 0.78 ? s.fill : c, power);
      if (j === 0) s.light(x, (h - 4.03) * 0.5, z + 0.11, 0.23, h + 4.03, 0.19, c, 0.43 + 0.76 * v);
      y = h;
    }
  }
  s.halo(0, 0, -36, 59, s.side, 0.62, 21);
};

/** Chrome marching drums. Hinged beaters swing to the skin. The travelling
 * wave on each head starts where the mallet meets it. */
export const drumline: Paint = (s, f, t) => {
  s.grade(-61, 145, 22, 82);
  s.view(6.66 * sin(t * 0.91), 10.21 + 3.13 * cos(t * 1.32), 12.84, 0, -0.56, 0, 56 + 5 * s.hit, 0.16 * cos(t * 0.51));
  for (let i = 0; i < 9; i++) {
    const big = i < 3;
    const x = big ? (i - 1) * 6.35 : (i - 5.5) * 4.23;
    const y = big ? -0.87 : 1.11, z = big ? 2.36 : -3.11 + 0.041 * x * x;
    const r = big ? 3.01 : 1.87;
    const strike = (big ? f.kick : i % 2 ? f.snare : f.high) * 0.76 + 0.24 * f.spectrum[i * 13];
    const c = big ? s.main : i % 2 ? s.side : s.fill;
    s.part('drum', x, y - 2.11, z, 2 * r, 4.21, 2 * r, s.steel, 0.53);
    s.part('coin', x, y, z, 1.96 * r, 0.084, 1.96 * r, c, 0.27 + 0.27 * strike);
    s.ring(x, y + 0.041, z, r, c, 1.24 + strike, half);
    s.ring(x, y - 3.71, z, r, c, 1.02, half);
    const ripple = min(1, (big ? s.reaction.kickAge : s.reaction.snareAge) * 3.96);
    s.ring(x, y + 0.19, z, (0.13 + 0.84 * ripple) * r, s.hot, 2.61 * (1 - ripple), half);
    for (let j = 0; j < 12; j++) {
      const a = TAU * j / 12;
      s.box(x + r * cos(a), y - 1.84, z + r * sin(a), 0.19, 4.12, 0.19, s.white, 0.74);
    }
    const arm = 1.21 * r, base = z - arm;
    const angle = (1.02 - strike) * (0.87 + 0.27 * sin(8.11 * t + i));
    const yy = y + 0.38 + arm * sin(angle), zz = base + arm * cos(angle);
    s.beam(x, y + 0.38, base, x, yy, zz, 0.21, s.steel, 1.09, true);
    s.sphere(x, yy, zz, 0.38, s.hot, 1.37, true);
    s.halo(x, y + 0.23, z, r * 2.61, c, 1.17 * strike);
  }
};
