import { option, runLab } from './lab/run-lab.mjs';

const out = option('out', '.scratch/stage-cost');
await runLab(import.meta.url, { page: 'stage-lab.html', out, width: 3840, height: 2160, limitSeconds: 50 }, async ({ evaluate, saveJson, messages }) => {
  const report = await evaluate('window.stageLab.cost()');
  console.log(report, await saveJson('report.json', { ...report, messages }));
});
