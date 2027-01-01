import { cos, half, hash, sin, TAU, type StudioScene, type Tint } from './studio';

/** Three depths of stars. Larger ones get a separate diffraction spike. */
export function stars(s: StudioScene, count: number, time: number, brightness = 1, depth = 36): void {
  for (let i = 0; i < count; i++) {
    const z = -(depth + 0.55 * depth * hash(53 + i));
    const x = (hash(701 + i) - 0.5) * depth * 4;
    const y = (hash(1701 + i) - 0.5) * depth * 2.44;
    const size = 0.011 + 0.029 * hash(5 + i);
    const gain = brightness * (1.35 + 0.68 * cos(2.4 * time + i));
    const c = i % 6 === 0 ? s.side : s.white;
    if (i % 37 === 0) s.halo(x, y, z, depth * 0.043, c, gain, depth * 0.043, true);
    else s.light(x, y, z, size, size, size, c, gain);
  }
}

export function sun(s: StudioScene, x: number, y: number, z: number, r: number, c: Tint, power = 1): void {
  s.halo(x, y, z, r * 8, c, power * 0.94);
  s.halo(x, y, z, r * 15, c, power * 0.14);
  s.sphere(x, y, z, r, c, power * 2.25, true);
  s.halo(x, y, z + r * 1.08, r * 4, s.white, power * 0.44);
}

/** Alternating aviation lights, vertical light wells, suspended spires and lit storeys.
 * Buildings are aligned to the world so the rig also works below roof height. */
export function tower(s: StudioScene, i: number, x: number, base: number, z: number,
  w: number, h: number, c: Tint, t: number, rows = 8): void {
  const roof = base + h;
  const bright = 0.39 + 1.3 * hash(i * 14.3);
  const style = hash(i * 73.81);
  const glass = s.mix(s.steel, c, 0.41);
  s.part('box', x, base + h * 0.5, z, w, h, w, glass, 0.135 + 0.19 * style, 0, 0, 0, 'city');
  const cap = w * (0.12 + 0.36 * style);
  s.part('box', x, roof + 0.5 * cap, z, w * 0.72, cap, w * 0.69, s.steel, 0.36, 0, 0, 0, 'hull');
  const side = x > 0 ? -1 : 1;
  const setback = 0.45 + 0.42 * hash(76.5 * i);
  s.part('box', x + side * 0.50 * w, base + h * setback * 0.5, z + 0.1 * w, w * 0.19,
    h * setback, w * 0.48, glass, 0.13 + 0.21 * style, 0, 0, 0, 'city');
  s.light(x + side * 0.50 * w, base + h * setback, z + 0.1 * w, w * 0.2, 0.064, w * 0.5, c, bright * 0.74);
  if (style > 0.52) {
    s.part('box', x + w * 0.17, roof + cap + 0.118 * w, z, 0.24 * w, w * 0.24, w * 0.32, s.steel, 0.28, 0, 0, 0, 'hull');
    for (const d of [-1, 1]) {
      s.box(x - w * 0.16, roof + cap + 0.13 * w, z + d * w * 0.15, w * 0.045, w * 0.27, w * 0.045, s.steel, 0.51);
      s.gem(x - w * 0.16, roof + cap + 0.28 * w, z + d * w * 0.15, 0.043, c, 1.8);
    }
  }
  s.light(x, roof - 0.09, z, w * 1.015, 0.084, w * 1.015, c, bright);
  const dx = i % 2 ? -1 : 1;
  s.light(x + w * dx * 0.485, base + h * 0.5, z + 0.502 * w, 0.066, h, 0.038, c, 0.52);
  if (i % 4 === 1) {
    s.box(x, roof + w * 0.53, z, 0.09, w * 0.99, 0.09, s.steel);
    s.halo(x, roof + w * 1.05, z, 1.6, s.fill, 0.88 + 0.61 * sin(t * 3.3 + i), 1.6, true);
    s.gem(x, roof + w * 1.05, z, 0.086, s.fill, 1.95);
  }
  const step = Math.min(0.62, h * 0.91 / rows);
  for (let j = 0; j < rows; j++) {
    const signal = hash(871 + 31 * i + j);
    if (signal < 0.28) continue;
    const level = roof - (j + 1) * step;
    const lamp = signal > 0.82 ? s.hot : c;
    s.light(x + (signal - 0.55) * w * 0.22, level, z + w * 0.502, w * (0.32 + signal * 0.48), 0.2 * step, 0.037, lamp, bright * signal);
    if (j % 2 === 0) s.light(x + (x > 0 ? -1 : 1) * w * 0.503, level, z, 0.032, step * 0.27, w * 0.88, lamp, signal);
  }
}

/** A radial bank of illuminated values in a local XY plane. */
export function dial(s: StudioScene, x: number, y: number, z: number, r: number,
  t: number, c: Tint, count = 60, power = 1, sweep = TAU): void {
  for (let i = 0; i < count; i++) {
    const a = t + i * sweep / count;
    const major = i % 5 === 0;
    s.light(x + r * cos(a), y + r * sin(a), z, r * (major ? 0.14 : 0.065),
      r * (major ? 0.022 : 0.009), r * 0.019, major ? s.hot : c, power, 0, 0, a);
  }
}

/** Layered horizontal ring with slits. */
export function platform(s: StudioScene, y: number, r: number, c: Tint, time: number): void {
  s.part('coin', 0, y - 0.41, 0, 2.1 * r, 0.72, 2.1 * r, s.steel, 0.41, 0, 0, 0, 'hull');
  s.part('armillary', 0, y - 0.33, 0, 2.17 * r, 0.64, 2.17 * r, s.steel, 0.83);
  for (let i = 0; i < 24; i++) {
    const a = i * TAU / 24;
    s.part('bolt', 1.039 * r * cos(a), y - 0.023, 1.039 * r * sin(a), 0.14, 0.093, 0.14, s.steel, 0.78);
  }
  s.ring(0, y, 0, r, c, 1.55, half);
  s.ring(0, y, 0, r * 0.86, s.hot, 0.77, half);
  for (let i = 0; i < 64; i++) {
    const a = i * TAU / 64 + time;
    s.light(r * 0.94 * cos(a), y, r * 0.94 * sin(a), 0.08 * r, 0.048, 0.012 * r, i % 4 ? c : s.hot, 1.3, 0, -a);
  }
}
