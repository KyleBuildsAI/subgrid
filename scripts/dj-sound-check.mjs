import { flag, runLab } from './lab/run-lab.mjs';

if (flag('unit')) {
  const { startVitest } = await import('vitest/node');
  const files = ['tests/dj-mixer.test.ts', 'tests/dj-effects.test.ts', 'tests/dj-smart-mix.test.ts', 'tests/dj-loudness.test.ts'];
  const suite = await startVitest('test', files, { config: false, include: files, watch: false, cache: false, pool: 'threads' });
  await suite.close();
} else {
  const live = flag('live');
  const checks = ['load', 'playback', 'sync', 'keyLock', 'loop', 'eq', 'blend', 'echoTail', 'autoGain', 'effects', 'crossfader', 'handoff', 'scratch', 'slowWheel'];
  if (live) checks.push('cpu', 'dispose');

  await runLab(import.meta.url, {
    page: 'dj-sound-lab.html', limitSeconds: live ? 60 : 39, switches: ['autoplay-policy=no-user-gesture-required'],
  }, async ({ evaluate }) => {
    let failed = 0;
    for (const name of checks) {
      const started = performance.now();
      try {
        const { pass, skip, measurements } = await evaluate(`window.__sound.${name}()`);
        if (!pass && !skip) failed++;
        const status = skip ? 'SKIP computer busy' : pass ? 'PASS' : 'FAIL';
        process.stdout.write(`${status} ${name} ${measurements}\n`);
      } catch (error) {
        failed++;
        const reason = String(error).replace(/\s+/g, ' ');
        process.stdout.write(`FAIL ${name} after ${Math.round(performance.now() - started)} ms: ${reason}\n`);
      }
    }
    if (failed) throw new Error(`${failed} DJ sound checks failed`);
  });
}
