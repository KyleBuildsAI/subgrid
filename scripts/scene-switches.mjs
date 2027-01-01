// Exercise the visible stage in a single long-lived renderer with no catalogue warm-up.
import { readFileSync } from 'node:fs';
import { option, runLab } from './lab/run-lab.mjs';

const catalogue = readFileSync(new URL('../src/viz/scene-info.ts', import.meta.url), 'utf8');
const slugs = [...catalogue.matchAll(/\{ slug: '([^']+)'/g)].map(m => m[1]);
const backend = option('backend', 'auto');
const size = option('size', '1280x720');
const [width, height] = size.split('x').map(Number);
const first = Number(option('from', '1'));
const last = Number(option('to', String(slugs.length)));
if (!['auto', 'webgl', 'webgpu'].includes(backend) || !/^\d+x\d+$/.test(size) || width < 320 || height < 128 || width > 3840 || height > 2160)
  throw new Error('Use --backend auto|webgpu|webgl and --size WIDTHxHEIGHT');
if (![first, last].every(Number.isInteger) || first < 1 || last > slugs.length || last < first) throw new Error('Invalid range.');
const ids = Array.from({ length: last - first + 1 }, (_, i) => i + first - 1);
const webgl = backend === 'webgl';
await runLab(import.meta.url, {
  page: 'stage-lab.html', width, height, out: option('out') ?? undefined,
  limitSeconds: 60 + ids.length * 5, switches: webgl ? ['disable-features=WebGPU'] : [],
}, async ({ evaluate, save, saveJson, out }) => {
  const rows = [];
  const problems = [];
  for (const pass of ['cold', 'interrupt']) {
    for (const i of pass === 'cold' ? ids : ids.slice().reverse()) {
      const slug = slugs[i];
      const { shot, report } = await evaluate(`stageLab.visit(${i}, ${webgl}, ${pass === 'interrupt'})`);
      if (report.id !== 'scene:' + slug || (webgl && report.backend !== 'WebGL2') || (backend === 'webgpu' && report.backend !== 'WebGPU'))
        throw new Error(slug + ' wrong scene or renderer');
      const { minimum, motion, changed, loadMs } = report;
      if (!(minimum > 0.005 && motion > 0.0001 && changed > 0.0001 && loadMs < 3000)) {
        const fault = { pass, slug, minimum, motion, changed, loadMs };
        problems.push(fault);
        console.error('Switch failed', JSON.stringify(fault));
      }
      rows.push({ pass, ...report });
      await save(slug + '-' + pass + '.jpg', shot);
      if (rows.length % 10 === 0) {
        await saveJson('switches.json', { rows, problems });
        console.log(report.backend, size, pass, slug, rows.length, 'checked,', problems.length, 'problems');
      }
    }
  }
  await saveJson('switches.json', { rows, problems });
  console.log('Inspected', rows.length, 'scene changes. Longest load', Math.max(...rows.map(r => r.loadMs)).toFixed(2), 'ms.', out);
  if (problems.length) throw new Error(JSON.stringify(problems));
});
