import * as THREE from 'three/webgpu';

/** A small, repeatable material map. Red is local exposure, green is the polish,
 * blue is emitted light and alpha is a warm window or a cool workshop lamp.
 * Make mips once. Subpixel window mullions should fade away instead of sparkling. */
type Pattern = 'hull' | 'city' | 'board';
const atlas = new Map<Pattern, THREE.DataTexture>();
function noise(n: number): number {
  let v = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
}

export function relief(kind: Pattern): THREE.DataTexture {
  const cached = atlas.get(kind);
  if (cached) return cached;
  const size = 256;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const offset = (x + y * size) * 4;
    const grit = noise(offset);
    const row = y >> 5;
    const u = (x + ((row & 1) << 5)) % 64, v = y % 32;
    const bay = Math.floor((x + ((row & 1) << 5)) / 64) % 4 + row * 4;
    let value = 0.64, specular = 0.38, lamp = 0, warmth = 0;
    if (kind === 'hull') {
      const distance = Math.min(u, v, 64 - u, 32 - v, (u < 10 && v < 10 ? u + v - 7 : 32));
      value = 0.71 + noise(bay * 811) * 0.21 + (grit - 0.5) * 0.053;
      specular = 0.35 + 0.35 * noise(bay + 94) + noise(y) * 0.11;
      if (distance < 1) { value = 0.12; specular = 0.06; }
      else if (distance === 1) { value = 0.46; specular = 0.95; }
      else if (distance === 2 && v < 12) value = 1;
      const bolt = (Math.abs(u - 32) - 26) ** 2 + (Math.abs(v - 16) - 11) ** 2;
      if (bolt <= 2) { value = bolt === 0 ? 0.62 : 0.14; specular = 0.95; }
      if (bay % 5 === 1 && u > 22 && u < 48 && v > 9 && v < 24) {
        value = u % 4 === 1 ? 0.56 : 0.14;
        specular = u % 4 === 1 ? 0.8 : 0.2;
      }
      if (bay % 6 === 2 && v > 5 && v < 9 && u > 10 && u < 24 && u % 5 !== 0) {
        lamp = 0.9;
        warmth = 0.25;
      }
    } else if (kind === 'city') {
      const lane = x >> 4, storey = y >> 3;
      const n = noise(lane * 283 + storey * 397);
      const block = noise((lane >> 2) * 43 + storey * 2623 + 81);
      const a = x % 16, b = y % 8;
      const mullion = a === 0 || a === 8 || b === 0 || b > 6;
      value = mullion ? 0.17 : 0.48 + n * 0.38;
      specular = mullion ? 0.12 : 0.78 + 0.22 * grit;
      warmth = block > 0.63 ? 1 : 0.03;
      if (!mullion && n * 0.42 + block * 0.58 > 0.52) {
        const blind = n < 0.43 && b > 2;
        lamp = (blind ? 0.08 : b === 6 ? 1 : 0.53) * (0.32 + n * 0.68);
        if ((a + storey) % 5 === 0 && b < 5) lamp *= 0.34;
      }
    } else {
      const d = Math.min(u, 64 - u, v, 32 - v);
      const bend = Math.min(8, Math.max(0, u - 12));
      const pad = (u - 46) ** 2 + (v - 16) ** 2;
      const wire = (v + bend) % 5 === 0 && d > 2 && u < 47;
      value = wire ? 0.94 : 0.26 + 0.13 * grit;
      specular = wire ? 1 : 0.14;
      if (pad < 28) { value = pad < 8 ? 0.08 : 1; specular = 0.96; }
      if (u > 52 && u < 60 && v % 8 < 6) {
        warmth = 0.84; lamp = v % 8 === 1 ? 0.56 : 0.09;
      }
    }
    pixels[offset] = Math.round(255 * value);
    pixels[offset + 1] = Math.round(255 * specular);
    pixels[offset + 2] = Math.round(255 * lamp);
    pixels[offset + 3] = Math.round(255 * warmth);
  }
  const map = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  map.name = kind;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  atlas.set(kind, map);
  return map;
}
