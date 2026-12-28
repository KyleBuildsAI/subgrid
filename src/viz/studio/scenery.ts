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
  s.box(x, base + h * 0.5, z, w, h, w, s.steel, 0.105 + 0.14 * hash(i * 73.81));
  s.box(x, roof + w * 0.08, z, w * 0.71, w * 0.16, w * 0.68, s.dark, 0.59);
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
  s.part('coin', 0, y - 0.41, 0, 2.1 * r, 0.72, 2.1 * r, s.steel, 0.31);
  s.ring(0, y, 0, r, c, 1.55, half);
  s.ring(0, y, 0, r * 0.86, s.hot, 0.77, half);
  for (let i = 0; i < 64; i++) {
    const a = i * TAU / 64 + time;
    s.light(r * 0.94 * cos(a), y, r * 0.94 * sin(a), 0.08 * r, 0.048, 0.012 * r, i % 4 ? c : s.hot, 1.3, 0, -a);
  }
}
