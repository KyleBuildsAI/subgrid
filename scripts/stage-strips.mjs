import { option, runLab } from './lab/run-lab.mjs';

const size = /^(\d+)[xX](\d+)$/.exec(option('size', '960x540'));
if (!size || !Number(size[1]) || !Number(size[2])) throw new Error('Use --size WIDTHxHEIGHT.');
const width = Number(size[1]);
const height = Number(size[2]);
const pair = option('pair');
const style = option('style');
const out = option('out', '.scratch/stage-strips');

await runLab(import.meta.url, { page: 'stage-lab.html', out, width, height, limitSeconds: 50 }, async ({ evaluate, save, saveJson, messages }) => {
  const plan = await evaluate(`window.stageLab.plan(${JSON.stringify(style)},${JSON.stringify(pair)})`);
  const report = { width, height, backend: plan.backend, hz: 240, strips: [], rapid: null, messages };
  for (const name of plan.pairs) {
    for (const effect of plan.styles) {
      const file = `${name}-${effect}.jpg`;
      try {
        const { jpeg, ...numbers } = await evaluate(`window.stageLab.strip(${JSON.stringify(name)},${JSON.stringify(effect)})`);
        await save(file, jpeg);
        report.strips.push({ file, ...numbers });
        await saveJson('report.json', report);
        console.log(file, numbers.ok ? 'PASS' : 'FAIL', numbers.endpoints, 'brightness misses', numbers.brightness.failures, 'jumps', numbers.jumps.failures);
      } catch (error) {
        throw new Error(`${file} ${error.message} ${messages.join('\n')}`, { cause: error });
      }
    }
  }
  report.rapid = await evaluate('window.stageLab.rapid()');
  report.ok = report.rapid.ok && report.strips.every((strip) => strip.ok) && messages.length === 0;
  console.log('Ten shows', report.rapid, await saveJson('report.json', report));
  if (!report.ok) throw new Error('Stage checks failed. See report.json.');
});
