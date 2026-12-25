// npm run scene:shots -- --scene tunnel --palette ice --out .scratch/tunnel
import { option, runLab } from './lab/run-lab.mjs';

const SCENES = ['tunnel', 'lasers', 'swarm', 'chrome', 'city', 'singularity', 'shards', 'tempest', 'stacks', 'monolith', 'fractal', 'reactor'];
const PALETTES = ['acid', 'ice', 'magma', 'uv'];
const SCENE_SECONDS = 15; // Includes setup, checks, JPEG encoding and saving.
const requested = option('scene', 'all').toLowerCase();
const scenes = requested === 'all' ? SCENES : [requested];
const palette = option('palette', 'acid').toLowerCase();
const backend = option('backend', 'auto').toLowerCase();
const hz = Number(option('hz', '60'));
const size = option('size', '1920x1080').toLowerCase();
const [width, height] = size.split('x').map(Number);
if (!scenes.every((slug) => SCENES.includes(slug))) throw new Error('Choose --scene all, ' + SCENES.join(', '));
if (!PALETTES.includes(palette)) throw new Error('Choose --palette ' + PALETTES.join(', '));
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
  limitSeconds: Math.min(50, SCENE_SECONDS * scenes.length + 5),
  switches: backend === 'webgl' ? ['disable-features=WebGPU'] : [],
}, async ({ evaluate, save, saveJson, messages, out }) => {
  const failures = [];
  for (const scene of scenes) {
    const start = performance.now();
    const before = messages.length;
    const request = JSON.stringify({ scene, palette, width, height, hz, webgl: backend === 'webgl' });
    const result = await evaluate(`window.sceneLab.shoot(${request}).catch(error => ({ error: String(error) }))`);
    if (result.error) throw new Error(scene + ' ' + result.error);
    const { pictures, report } = result;
    for (const [name, image] of Object.entries(pictures)) {
      if (!image.startsWith('data:image/jpeg;base64,')) throw new Error(scene + ' ' + name + ' JPEG capture failed.');
      await save(scene + '-' + name + '.jpg', image);
    }
    report.seconds = (performance.now() - start) / 1000;
    report.messages = messages.slice(before);
    if (report.messages.length) report.failures.push(...report.messages);
    if (report.seconds > SCENE_SECONDS) report.failures.push('Exceeded the 15 second lab budget.');
    if (backend === 'webgpu' && report.backend !== 'WebGPU') report.failures.push('WebGPU was unavailable.');
    await saveJson(scene + '.json', report);
    console.log(scene, report.backend, palette, size, hz + ' Hz', report.ms4k.toFixed(3) + ' ms/frame at 4K', report.seconds.toFixed(2) + ' s total');
    console.table(report.samples.map(({ id, lit, white, mean, motion, rateError }) => ({
      moment: id, lit: lit.toFixed(4), white: white.toFixed(4), mean: mean.toFixed(4),
      motion: motion?.toFixed(6) ?? '', '60/240 error': rateError?.toFixed(6) ?? '',
    })));
    for (const failure of report.failures) failures.push(scene + ' ' + failure);
  }
  console.log('Scene shots saved in ' + out);
  if (failures.length) throw new Error(failures.join('\n'));
});
