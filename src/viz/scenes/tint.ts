import { SRGBColorSpace, type Color } from 'three/webgpu';
import { accent } from './reaction';

/** Hues in degrees between red and yellow turn to olive when they are dark, so these turn toward crimson. */
const WARM_END = 60;
const hsl = { h: 0, s: 0, l: 0 };

/** An accent that stays clean in the shadows: a neighbour of the main colour on its darker side. */
export function shadeAccent(out: Color, main: Color, degrees: number): Color {
  main.getHSL(hsl, SRGBColorSpace);
  return accent(out, main, hsl.h * 360 < WARM_END ? -degrees : degrees);
}

/** Linear luminance of the darker palettes. Brighter main colours are brought most of the way down to it. */
const REFERENCE = 0.3;
const PULL = 0.62;

/** Gain for a scene with large lit areas: green and cyan look twice as bright as violet and orange at the same level, and burn out. */
export function evenGain(main: Color): number {
  const luminance = 0.2126 * main.r + 0.7152 * main.g + 0.0722 * main.b;
  return Math.pow(Math.min(1, REFERENCE / Math.max(luminance, 0.001)), PULL);
}
