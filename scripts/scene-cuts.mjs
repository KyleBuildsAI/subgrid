// node scripts/scene-cuts.mjs --scene daybreak --backend webgpu
import { readFileSync } from 'node:fs';
import { flag, option, runLab } from './lab/run-lab.mjs';

const catalogue = readFileSync(new URL('../src/viz/scene-info.ts', import.meta.url), 'utf8');
const slugs = [...catalogue.matchAll(/\{ slug: '([^']+)'/g)].map(m => m[1]);
const scene = option('scene'), control = option('control', 'singularity');
const backend = option('backend', 'webgpu');
const webgl = backend === 'webgl';
const cycles = Number(option('cycles', '20'));
const afterMixer = flag('after-mixer');
if (!slugs.includes(scene) || !slugs.includes(control) || scene === control) throw Error('Choose two distinct scenes.');
if (!['webgl', 'webgpu'].includes(backend)) throw Error('Choose webgl or webgpu.');
if (!Number.isInteger(cycles) || cycles < 1 || cycles > 30) throw Error('Choose 1 to 30 cycles.');

await runLab(import.meta.url, {
  page: 'stage-lab.html', width: 1920, height: 1080, out: option('out') ?? undefined,
  limitSeconds: 180, switches: webgl ? ['disable-features=WebGPU'] : [],
}, async ({ evaluate, profile, saveJson, messages }) => {
  const command = `stageLab.alternate(${slugs.indexOf(scene)}, ${slugs.indexOf(control)}, ${webgl}, ${cycles}, ${afterMixer})`;
  const sample = flag('profile') ? await profile(command) : null;
  if (sample) await saveJson('profile.json', sample.functions);
  const report = sample ? sample.value : await evaluate(command);
  report.messages = messages;
  await saveJson(scene + '.json', report);
  console.log(JSON.stringify(report));
  if (report.afterMixer !== afterMixer || report.id !== 'scene:' + scene || report.control !== 'scene:' + control ||
    report.backend !== (webgl ? 'WebGL2' : 'WebGPU') || report.first.blackFrames || !report.first.moving ||
    !report.cuts.ok || !report.blends.ok || report.first.readyMs >= 3000 || report.first.gapMs > report.limitMs ||
    report.first.synchronousMs > report.limitMs) throw Error('Stage checks failed.');
});
