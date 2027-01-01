// npm run scene:shots -- --scene tunnel --palette ice --out .scratch/tunnel
import { option, runLab } from './lab/run-lab.mjs';

import { readFileSync } from 'node:fs';

const catalogue = readFileSync(new URL('../src/viz/scene-info.ts', import.meta.url), 'utf8');
const SCENES = [...catalogue.matchAll(/\{ slug: '([^']+)'/g)].map((match) => match[1]);
const PALETTES = ['acid', 'ice', 'magma', 'uv'];
const SCENE_SECONDS = 15; // Includes setup, checks, JPEG encoding and saving.
const requested = option('scene', 'all').toLowerCase();
const first = Number(option('from', '1'));
const last = Number(option('to', String(SCENES.length)));
if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last > SCENES.length || first > last) throw new Error('Invalid scene range.');
const scenes = requested === 'all' ? SCENES.slice(first - 1, last) : [requested];
// Run a control in the same process, renderer and palette as the candidate.
const reference = option('reference')?.toLowerCase();
const rounds = Number(option('reference-rounds', '1'));
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 16) throw Error('Use 1 to 16 reference rounds.');
if (reference) {
  if (scenes.length !== 1 || scenes.includes(reference)) throw new Error('Choose one scene and a different reference.');
  scenes.push(reference);
}
const requestedPalette = option('palette', 'acid').toLowerCase();
const palettes = requestedPalette === 'all' ? PALETTES : [requestedPalette];
const backend = option('backend', 'auto').toLowerCase();
const hz = Number(option('hz', '60'));
const size = option('size', '1920x1080').toLowerCase();
const [width, height] = size.split('x').map(Number);
if (!scenes.every((slug) => SCENES.includes(slug))) throw new Error('Choose --scene all, ' + SCENES.join(', '));
if (!palettes.every((id) => PALETTES.includes(id))) throw new Error('Choose --palette all, ' + PALETTES.join(', '));
if (!['auto', 'webgpu', 'webgl'].includes(backend)) throw new Error('Choose --backend auto, webgpu or webgl.');
if (!Number.isFinite(hz) || hz < 10 || hz > 480) throw new Error('Choose --hz between 10 and 480.');
if (!/^\d+x\d+$/.test(size) || width < 160 || height < 90 || width > 3840 || height > 2160 || height > width * 2) {
  throw new Error('Use --size WIDTHxHEIGHT, up to 3840x2160.');
}

await runLab(import.meta.url, {
  page: 'scene-lab.html',
  out: option('out') ?? undefined,
  width,
  height,
  limitSeconds: SCENE_SECONDS * scenes.length * palettes.length + 20 + (reference ? 10 * rounds * palettes.length : 0),
  switches: backend === 'webgl' ? ['disable-features=WebGPU'] : [],
}, async ({ evaluate, save, saveJson, messages, out }) => {
  const failures = [];
  for (const palette of palettes) for (const scene of scenes) {
    const key = palettes.length > 1 ? scene + '-' + palette : scene;
    const start = performance.now();
    const before = messages.length;
    const request = JSON.stringify({ scene, palette, width, height, hz, webgl: backend === 'webgl' });
    const result = await evaluate(`window.sceneLab.shoot(${request}).catch(error => ({ error: String(error) }))`);
    if (result.error) throw new Error(key + ' ' + result.error);
    const { pictures, report } = result;
    for (const [name, image] of Object.entries(pictures)) {
      if (!image.startsWith('data:image/jpeg;base64,')) throw new Error(key + ' ' + name + ' JPEG capture failed.');
      await save(key + '-' + name + '.jpg', image);
    }
    report.seconds = (performance.now() - start) / 1000;
    report.messages = messages.slice(before);
    if (report.messages.length) report.failures.push(...report.messages);
    if (report.seconds > SCENE_SECONDS) report.failures.push('Exceeded the 15 second lab budget.');
    if (backend === 'webgpu' && report.backend !== 'WebGPU') report.failures.push('WebGPU was unavailable.');
    await saveJson(key + '.json', report);
    console.log(scene, report.backend, palette, size, hz + ' Hz', report.ms4k.toFixed(3) + ' ms/frame at 4K', report.seconds.toFixed(2) + ' s total');
    console.table(report.samples.map(({ id, lit, white, mean, motion, rateError }) => ({
      moment: id, lit: lit.toFixed(4), white: white.toFixed(4), mean: mean.toFixed(4),
      motion: motion?.toFixed(6) ?? '', '60/240 error': rateError?.toFixed(6) ?? '',
    })));
    for (const failure of report.failures) failures.push(key + ' ' + failure);
  }
  if (reference) for (const palette of palettes) {
    const request = JSON.stringify({ scene: scenes[0], palette, width, height, hz, webgl: backend === 'webgl' });
    const before = messages.length;
    const result = await evaluate(`window.sceneLab.compare(${request}, ${JSON.stringify(reference)}, ${rounds})`);
    result.messages = messages.slice(before);
    failures.push(...result.messages);
    await saveJson('paired-' + palette + '.json', result);
    console.log(palette, result.framesPerScene, 'paired 4K frames each, ms/frame',
      scenes[0], result.candidate.mean.toFixed(3), reference, result.control.mean.toFixed(3));
  }
  console.log('Scene shots saved in ' + out);
  if (failures.length) throw new Error(failures.join('\n'));
});
