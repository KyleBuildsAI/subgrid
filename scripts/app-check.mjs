// node scripts/app-check.mjs settings|ratings|dj|snap|shortcuts [--real-output]
// The sound is muted. With --real-output it goes to the speakers at volume 0, to test the real audio device.
// Requires dist/ from vite build and the WAVs from scripts/make-test-audio.mjs.
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstSong, secondSong } from './app-check/songs.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = fileURLToPath(new URL('./app-check/entry.mjs', import.meta.url));
const limitSeconds = 150;

async function run() {
  const part = process.argv[2];
  const realOutput = process.argv[3] === '--real-output';
  if (!['settings', 'ratings', 'dj', 'snap', 'shortcuts'].includes(part) || process.argv.length !== (realOutput ? 4 : 3)) {
    throw new Error('Usage: node scripts/app-check.mjs settings|ratings|dj|snap|shortcuts [--real-output]');
  }
  await access(path.join(root, 'dist', 'index.html'));
  // Requiring Electron under Node can start a download when the binary is missing.
  const installed = path.join(root, 'node_modules', 'electron');
  const binary = (await readFile(path.join(installed, 'path.txt'), 'utf8')).trim();
  const command = path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(installed, 'dist'), binary);
  await access(command);
  const parent = path.join(root, '.scratch', 'app-check', String(process.pid));
  await mkdir(parent, { recursive: true });
  // PIDs get reused. Never restore a previous run's queue or switches.
  const out = await mkdtemp(path.join(parent, part + '-'));
  const profile = path.join(out, 'profile');
  const songs = path.join(out, 'Songs');
  // Give the check entry the same application identity and version as a normal desktop launch.
  const { name, productName, version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await writeFile(path.join(out, 'package.json'), JSON.stringify({ name, productName, version, type: 'module', main: path.relative(out, entry) }));
  await mkdir(profile);
  if (realOutput) await writeFile(path.join(profile, 'state.json'), JSON.stringify({ version: 1, volume: 0 }));
  await mkdir(path.join(out, 'presets'));
  await mkdir(path.dirname(path.join(songs, secondSong)), { recursive: true });
  await copyFile(path.join(root, 'test-audio', 'demo-house-128.wav'), path.join(songs, firstSong));
  await copyFile(path.join(root, 'test-audio', 'demo-dubstep-140.wav'), path.join(songs, secondSong));
  process.stdout.write(`[${part}] Copied two WAVs to ${songs}\n`);

  // A restart needs a new process, but the same profile.
  for (const pass of part === 'settings' ? ['settings', 'restart'] : [part]) {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, SUBGRID_DEV_URL: '', TEMP: out, TMP: out, TMPDIR: out, SUBGRID_CHECK: pass, SUBGRID_CHECK_OUT: out, SUBGRID_CHECK_REAL_OUTPUT: realOutput ? '1' : '' };
    delete env.ELECTRON_RUN_AS_NODE;
    const args = [out, '--user-data-dir=' + profile, '--milk-presets=' + path.join(out, 'presets'),
      '--force-device-scale-factor=1', '--disable-background-networking', ...realOutput ? [] : ['--mute-audio']];
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      let finished = false;
      let step = 'launch';
      const guard = setTimeout(() => {
        if (!child.kill()) process.stderr.write('Could not stop Electron\n');
        reject(new Error(`${pass} exceeded the limit of ${limitSeconds} s during ${step}`));
      }, limitSeconds * 1000);
      child.on('message', (message) => {
        if (!message || typeof message !== 'object') return;
        if ('step' in message && typeof message.step === 'string') step = message.step;
        if ('line' in message && typeof message.line === 'string') process.stdout.write(`[${pass}] ${message.line}\n`);
        // The limit is for the check itself. A busy computer can take minutes to clear the process away.
        if ('finished' in message && message.finished === true) finished = true;
        else if (!('failed' in message)) return;
        clearTimeout(guard);
        if (finished) return;
        child.unref();
        child.channel?.unref();
        reject(new Error(`${pass} failed during ${step}`));
      });
      child.once('error', (error) => {
        clearTimeout(guard);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(guard);
        if (code === 0 && finished) resolve(undefined);
        else reject(new Error(`${pass} stopped during ${step} (exit ${signal ?? code})`));
      });
    });
  }
}

run().catch((error) => {
  process.stderr.write(`[app-check] FAIL ${error.message}\n`);
  process.exitCode = 1;
});
