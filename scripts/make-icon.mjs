// Packs the logo into build/icon.ico for the program, the installer and the taskbar.
// The logo (assets/logo.png) is a knob of the deck with a thicker light, so that it stays clear at the
// sizes of a taskbar.
// Usage: npm run icon
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_SIZE = 512;
const ICON_SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16];

function resize(png, size) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}"><image width="${size}" height="${size}" xlink:href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  return new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
}

/** Halves the picture as often as possible first: one big step would skip pixels and leave jagged edges. */
function shrink(png, size) {
  let current = png;
  for (let half = SOURCE_SIZE / 2; half >= size; half /= 2) current = resize(current, half);
  return resize(current, size);
}

/** An .ico file: a header, one 16-byte entry per picture, then the pictures as PNG. */
function packIco(pictures) {
  const header = Buffer.alloc(6 + 16 * pictures.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pictures.length, 4);
  let offset = header.length;
  pictures.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    // 0 stands for 256.
    header.writeUInt8(size % 256, entry);
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pictures.map(({ png }) => png)]);
}

const logo = await readFile(path.join(root, 'assets', 'logo.png'));
const pictures = ICON_SIZES.map((size) => ({ size, png: shrink(logo, size) }));
await writeFile(path.join(root, 'build', 'icon.ico'), packIco(pictures));
console.log('wrote build/icon.ico');
