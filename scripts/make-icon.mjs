// Renders the app icon (build/icon.svg -> build/icon.png, 512 px) for electron-builder.
// Usage: npm run icon
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(root, 'build');
const ACID = '#9dff1e';
const INK = '#071000';
const C = 256;

const polar = (r, deg) => {
  const a = (deg * Math.PI) / 180;
  return [C + r * Math.sin(a), C - r * Math.cos(a)];
};
const arc = (r, from, to) => {
  const [x0, y0] = polar(r, from);
  const [x1, y1] = polar(r, to);
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
};
const [nx, ny] = polar(112, 48);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="${ACID}" stop-opacity="0.45"/>
      <stop offset="0.7" stop-color="${ACID}" stop-opacity="0.08"/>
      <stop offset="1" stop-color="${ACID}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="12" y="12" width="488" height="488" rx="112" fill="#060805"/>
  <rect x="12" y="12" width="488" height="488" rx="112" fill="none" stroke="${ACID}" stroke-opacity="0.3" stroke-width="6"/>
  <circle cx="${C}" cy="${C}" r="226" fill="url(#glow)"/>
  <path d="${arc(186, -135, 135)}" fill="none" stroke="#23271e" stroke-width="22" stroke-linecap="round"/>
  <path d="${arc(186, -135, 70)}" fill="none" stroke="${ACID}" stroke-width="22" stroke-linecap="round"/>
  <circle cx="${C}" cy="${C}" r="140" fill="${ACID}"/>
  <line x1="${C}" y1="${C}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${INK}" stroke-width="24" stroke-linecap="round"/>
  <circle cx="${C}" cy="${C}" r="17" fill="${INK}"/>
</svg>`;

await mkdir(buildDir, { recursive: true });
await writeFile(path.join(buildDir, 'icon.svg'), svg);
const png = new Resvg(svg, { fitTo: { mode: 'width', value: 512 } }).render().asPng();
await writeFile(path.join(buildDir, 'icon.png'), png);
console.log('wrote build/icon.svg and build/icon.png');
