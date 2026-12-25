// npm run stage:blocks: how long cueing each visual keeps the main thread busy at a time.
import { option, runLab } from './lab/run-lab.mjs';

await runLab(import.meta.url, { page: 'stage-lab.html', out: option('out', '.scratch/stage-blocks'), width: 3840, height: 2160, limitSeconds: 60 }, async ({ evaluate, saveJson }) => {
  const rows = await evaluate('window.stageLab.blocks()');
  console.table(rows.map(({ name, seconds, longest }) => ({ name, seconds: seconds.toFixed(2), 'longest blocks, ms': longest.join('  ') })));
  await saveJson('blocks.json', rows);
});
