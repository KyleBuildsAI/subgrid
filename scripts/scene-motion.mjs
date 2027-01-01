// Capture actual successive render frames, with optional numbered JPEGs for a silent review reel.
import { readFileSync } from 'node:fs';
import { flag, option, runLab } from './lab/run-lab.mjs';

const catalogue = readFileSync(new URL('../src/viz/scene-info.ts', import.meta.url), 'utf8');
const slugs = [...catalogue.matchAll(/\{ slug: '([^']+)'/g)].map(m => m[1]);
const only = option('scene');
const first = only === null ? Number(option('from', '17')) : slugs.indexOf(only) + 1;
const last = only === null ? Number(option('to', String(slugs.length))) : first;
const backend = option('backend', 'auto');
const size = option('size', '1280x720');
const [width, height] = size.split('x').map(Number);
const seconds = Number(option('seconds', '2'));
const start = Number(option('start', '11'));
const dropAt = option('drop-at') === null ? undefined : Number(option('drop-at'));
const hz = Number(option('hz', '30'));
const capture = flag('frames'), captions = flag('captions');
const palettes = ['acid', 'ice', 'magma', 'uv'];
const choice = option('palette', 'acid');
if (choice !== 'cycle' && !palettes.includes(choice)) throw new Error('Invalid palette.');
if (![first, last].every(Number.isInteger) || first < 1 || last > slugs.length || first > last) throw new Error('Invalid scene range.');
if (!['auto', 'webgl', 'webgpu'].includes(backend) || !/^\d+x\d+$/.test(size) || width < 320 || height < 128 || width > 3840 || height > 2160)
  throw new Error('Use --backend auto|webgpu|webgl and --size WIDTHxHEIGHT');
if (!(start >= 0 && start < 600 && hz >= 10 && hz <= 120 && seconds * hz >= 4 && Number.isInteger(hz) &&
    seconds * hz <= 1200)) throw new Error('Check start, rate and frame count.');
if (dropAt !== undefined && (!(dropAt > 0 && dropAt < seconds) || option('start') || !Number.isInteger(hz * dropAt)))
  throw new Error('Use --drop-at on a frame inside the clip, without --start.');
if (captions && !capture) throw new Error('Captions require --frames.');
const webgl = backend === 'webgl';
const frames = Math.round(seconds * hz);
await runLab(import.meta.url, {
  page: 'scene-lab.html', width, height, out: option('out', '.scratch/scene-motion'),
  limitSeconds: 60 + (last + 1 - first) * (10 + frames / 4), switches: webgl ? ['disable-features=WebGPU'] : [],
}, async ({ evaluate, save, saveJson, out }) => {
  const failures = [];
  for (let n = first; n <= last; n++) {
    const scene = slugs[n - 1];
    const palette = choice === 'cycle' ? palettes[(n - 1) % palettes.length] : choice;
    const request = { scene, width, height, webgl, hz, start, seconds, capture, captions, palette, dropAt };
    let batch = await evaluate(`window.sceneLab.advance(${JSON.stringify(request)})`);
    let saved = 0;
    while (!batch.done) {
      for (const image of batch.value.pictures) {
        if (!image.startsWith('data:image/jpeg;base64,')) throw new Error('JPEG capture failed.');
        const index = (only === null ? (n - 1) * frames : 0) + saved++;
        await save(String(index).padStart(6, '0') + '.jpg', image);
      }
      batch = await evaluate('window.sceneLab.advance()');
    }
    const report = batch.value;
    if ((webgl && report.backend !== 'WebGL2') || (backend === 'webgpu' && report.backend !== 'WebGPU'))
      throw new Error('Wrong renderer for ' + scene);
    if (report.samples.length !== frames || saved !== (capture ? frames : 0)) throw new Error('Lost frames in ' + scene);
    await saveJson(scene + '.json', report);
    const peak = Math.max(...report.samples.map(r => r.delta));
    const dimmest = Math.min(...report.samples.map(r => r.lit));
    console.log(report.backend, n, scene, reports(report.samples.length, peak, dimmest), report.failures.length, 'problems');
    failures.push(...report.failures.map(problem => scene + ' ' + problem));
  }
  console.log((last + 1 - first) * frames, 'frames in', out);
  if (failures.length) throw new Error(failures.join(', '));
});

function reports(count, peak, dimmest) {
  return count + ' frames, peak change ' + peak.toFixed(4) + ', minimum lit ' + dimmest.toFixed(4) + ',';
}
