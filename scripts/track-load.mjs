// node scripts/track-load.mjs [--build .scratch/load-before] [--mp3] [--restart]
// Use a built app and npm run test-audio. --mp3 needs ffmpeg. Measures fresh
// paths, the predicted next row and the same paths again. --restart checks the
// same files from a fresh process. No installed profile, library or speakers are
// used. Each run keeps raw samples and isolated fixtures under .scratch/track-load.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const here = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(here), '..');
const nextWaitMs = 2500;
const fixtures = ['house-128', 'dubstep-140', 'dnb-174'];
// After rows 3 and 7, the selected row skips over anything the loader predicted.
const baseRows = [2, 6, 4];

// Runs in the operator's own renderer. Keeping both timestamps on this clock
// excludes IPC, process startup, the folder dialog and benchmark logging.
async function measure(track, deck) {
  const $ = selector => document.querySelector(selector);
  const row = '.queue-list .track:nth-child(' + (track.index + 1) + ')';
  const rightSong = duration => Math.abs(duration - track.seconds) < 0.1;
  if ($(row + ' .track-title')?.textContent !== track.title) throw new Error('Missing ' + track.title);
  const b = '.dj-console .dj-deck[data-deck="b"]';
  const wave = '.dj-wave[data-deck="b"]';
  const duration = () => Number($(wave + ' .dj-wave-overview')?.getAttribute('aria-valuemax'));
  if (deck && rightSong(duration())) throw new Error('Ambiguous B duration');

  // Observe actual persistent reads and analysis submissions without forcing a
  // cache lookup or making the benchmark depend on cache internals at startup.
  const activity = { analysedInWorker: false };
  const get = IDBObjectStore.prototype.get;
  const post = Worker.prototype.postMessage;
  IDBObjectStore.prototype.get = function (key) {
    const request = get.call(this, key);
    if (this.name === 'tracks' && key === track.path) request.addEventListener('success', () => {
      activity.storedWaveform = !!request.result?.analysis?.wavePeak?.length;
      activity.storedGain = Number.isFinite(request.result?.level?.gain);
    });
    return request;
  };
  Worker.prototype.postMessage = function (message, ...args) {
    if (message?.mono && message?.sampleRate) activity.analysedInWorker = true;
    return post.call(this, message, ...args);
  };

  const play = HTMLMediaElement.prototype.play;
  let ready, analysed, source;
  if (!deck) {
    HTMLMediaElement.prototype.play = function () {
      this.addEventListener('playing', () => {
        if (!rightSong(this.duration) || !$(row + '.is-active')) return;
        ready ??= performance.now();
        source = this.currentSrc.startsWith('app://subgrid/audio/') ? 'stream' : new URL(this.currentSrc).protocol;
      }, { once: true });
      return play.call(this);
    };
  }
  const start = performance.now();
  try {
    if (deck) $(row + ' .track-load[data-deck="b"]').click();
    else $(row).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    do {
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      if (deck) {
        const panel = $(b);
        // The old deck can remain playable during a replacement. Check the new
        // assignment, title and worklet-reported duration as well as the button.
        if (!$(row + ' .track-load[data-deck="b"].is-on') || !rightSong(duration()) ||
            $(b + ' .dj-title strong')?.textContent !== track.title || panel.ariaBusy !== 'false' ||
            !$(b + '.is-loaded .play:enabled')) continue;
        ready ??= now;
        if ((!panel.dataset.analysis || panel.dataset.analysis === 'ready') &&
            $(wave + ' .dj-wave-grid:not([hidden])') && Number($(b + ' .bpm-value span').textContent) > 0) analysed ??= now;
      } else if ($(row + '.is-active') && $('.wave-label')?.textContent === '') {
        analysed ??= now;
      }
      if (ready && analysed) return { readyMs: ready - start, analysisMs: analysed - start, source, ...activity };
    } while (performance.now() - start < 30000);
    throw new Error('Timeout ' + JSON.stringify({ track, deck, ready, analysed, title: $(b + ' .dj-title strong')?.textContent,
      duration: duration(), label: $('.wave-label')?.textContent, error: $('.toast')?.textContent }));
  } finally {
    if (!deck) HTMLMediaElement.prototype.play = play;
    IDBObjectStore.prototype.get = get;
    Worker.prototype.postMessage = post;
  }
}

async function drive(win, tracks, restart) {
  const read = source => win.webContents.executeJavaScript(source);
  async function until(description, source) {
    const end = performance.now() + 60000;
    let retried = false;
    while (!await read(source)) {
      if (!retried && description === 'warm-up track' && performance.now() > end - 45000) {
        retried = true;
        console.warn('Retrying warm-up via queue');
        await read("document.querySelector('.queue-list .track')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
      }
      if (performance.now() > end) {
        const status = await read("['.track.is-active .track-title','.wave-label','.toast'].map(s => document.querySelector(s)?.textContent)");
        throw new Error('Timeout ' + description + ' ' + JSON.stringify(status));
      }
      await wait(50);
    }
  }
  await until('warm-up track', "document.querySelector('.track.is-active .track-title')?.textContent === " +
    JSON.stringify(tracks[0].title) + " && document.querySelector('.wave-label')?.textContent === ''");
  await wait(nextWaitMs);
  for (const deck of [false, true]) {
    if (deck) {
      await read("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
      await until('DJ deck A', "!!document.querySelector('.dj-console .dj-deck[data-deck=a].is-loaded')");
      await wait(nextWaitMs);
    }
    const run = async (index, scenario) => {
      const track = tracks[index + (deck ? 8 : 0)];
      const times = await read('(' + measure.toString() + ')(' + JSON.stringify(track) + ',' + deck + ')');
      process.send({ row: { mode: deck ? 'dj' : 'regular', scenario, track: track.name, ...times } });
      if (scenario !== 'first') await wait(250);
    };
    if (!restart) for (const row of baseRows) {
      await run(row, 'first');
      await wait(nextWaitMs);
      await run(row + 1, 'next');
    }
    for (const row of baseRows) await run(row, restart ? 'restart' : 'repeat');
  }
}

async function desktop() {
  const { app, screen } = await import('electron');
  const { out, build, tracks, restart } = JSON.parse(process.env.SUBGRID_LOAD_BENCH);
  for (const key of ['appData', 'crashDumps', 'userData', 'sessionData']) {
    app.setPath(key, key === 'userData' || key === 'sessionData' ? path.join(out, 'profile') : out);
  }
  app.setAppLogsPath(out);
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  const done = error => process.send({ finished: true, error: error && (error.stack || String(error)) }, () => app.exit(error ? 1 : 0));
  app.once('browser-window-created', (_event, win) => {
    const edge = Math.max(...screen.getAllDisplays().map(({ bounds }) => bounds.x + bounds.width));
    win.setPosition(edge + 100, 0);
    win.setSkipTaskbar(true);
    win.webContents.setAudioMuted(true);
    win.show = () => win.showInactive();
    win.webContents.on('render-process-gone', (_event, info) => done(new Error(info.reason)));
    win.once('ready-to-show', () => drive(win, tracks, restart).then(() => {
      assert(!win.isFocused() && win.getBounds().x >= edge && win.webContents.isAudioMuted());
      done();
    }).catch(done));
  });
  await import(pathToFileURL(path.join(build, 'electron', 'main.mjs')).href);
}

async function benchmark() {
  const args = process.argv.slice(2);
  const build = args.includes('--build') ? path.resolve(args[args.indexOf('--build') + 1]) : root;
  const mp3 = args.includes('--mp3');
  await access(path.join(build, 'dist', 'index.html'));
  const installed = path.join(root, 'node_modules', 'electron');
  const exe = path.join(installed, 'dist', (await readFile(path.join(installed, 'path.txt'), 'utf8')).trim());
  await access(exe);
  const parent = path.join(root, '.scratch', 'track-load');
  await mkdir(parent, { recursive: true });
  const out = await mkdtemp(path.join(parent, mp3 ? 'mp3-' : 'wav-'));
  process.stdout.write('Build ' + build + '\nResults ' + out + '\n');
  const profile = path.join(out, 'profile');
  const presets = path.join(out, 'presets');
  await mkdir(profile);
  await mkdir(presets);
  const { name, productName, version } = JSON.parse(await readFile(path.join(build, 'package.json'), 'utf8'));
  await writeFile(path.join(out, 'package.json'), JSON.stringify({ name, productName, version, type: 'module', main: path.relative(out, here) }));
  const songs = [];
  for (const name of fixtures) {
    const wav = path.join(root, 'test-audio', 'demo-' + name + '.wav');
    const seconds = ((await stat(wav)).size - 44) / (44100 * 4);
    const file = mp3 ? path.join(out, name + '.mp3') : wav;
    if (mp3) execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-stream_loop', '2', '-i', wav, '-map_metadata', '-1', '-b:a', '256k', file], { windowsHide: true });
    songs.push({ name, file, seconds: seconds * (mp3 ? 3 : 1) });
  }
  const tracks = [];
  // Distinct paths defeat accidental app cache hits. Adjacent loads always have
  // different durations. Each category gets the same three pieces of audio.
  const order = [1, 0, 0, 2, 2, 1, 1, 0];
  for (const i of [...order, ...order]) {
    const { name, seconds, file } = songs[i];
    const index = tracks.length;
    const title = 'Bench' + index + '-' + name;
    const target = path.join(out, title + path.extname(file));
    await copyFile(file, target);
    tracks.push({ index, title, name, seconds, path: target });
  }
  const rows = [];
  for (const restart of args.includes('--restart') ? [false, true] : [false]) {
    await writeFile(path.join(profile, 'state.json'), JSON.stringify({ version: 1, queue: tracks.map(t => t.path), current: 0, show: { auto: false } }));
    const env = { ...process.env, SUBGRID_DEV_URL: '', TEMP: out, TMP: out, TMPDIR: out,
      SUBGRID_LOAD_BENCH: JSON.stringify({ build, out, tracks, restart }) };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(exe, [out, '--user-data-dir=' + profile, '--milk-presets=' + presets, '--mute-audio',
      '--force-device-scale-factor=1', '--disable-background-networking'], { env, cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const exited = new Promise(resolve => child.once('exit', resolve));
    try {
      await new Promise((resolve, reject) => {
        const guard = setTimeout(() => {
          child.kill();
          reject(new Error('Track load benchmark timed out'));
        }, 240000);
        child.on('message', message => {
          if (message.row) {
            rows.push(message.row);
            process.stdout.write(JSON.stringify(message.row) + '\n');
          }
          if (message.finished) {
            clearTimeout(guard);
            if (message.error) reject(new Error(message.error));
            else resolve();
          }
        });
        child.on('error', error => { clearTimeout(guard); reject(error); });
        child.on('exit', code => {
          clearTimeout(guard);
          reject(new Error('Benchmark exited before reporting results, code ' + code));
        });
      });
      await writeFile(path.join(out, 'timings.json'), JSON.stringify({ build, tracks, nextWaitMs, rows }, null, 2));
      if (!restart && args.includes('--restart')) {
        // Preserve the primary results first. Only reopen a profile after a clean exit.
        const code = await Promise.race([exited, wait(60000, 'timeout', { ref: false })]);
        if (code === 'timeout') throw new Error('Electron did not exit in 60s. Primary timings saved, restart skipped.');
        if (code !== 0) throw new Error('Cannot restart after Electron exit code ' + code);
      }
    } finally {
      child.channel?.unref();
      child.unref();
    }
  }
  for (const mode of ['regular', 'dj']) for (const scenario of ['first', 'next', 'repeat', 'restart']) {
    const subset = rows.filter(r => r.mode === mode && r.scenario === scenario);
    if (!subset.length && scenario === 'restart' && !args.includes('--restart')) continue;
    assert.equal(subset.length, 3);
    const median = key => subset.map(r => r[key]).sort((a, b) => a - b)[1].toFixed(1);
    console.log(mode, scenario, 'median ms, playable', median('readyMs'), 'analysed', median('analysisMs'));
  }
}

if (process.versions.electron) await desktop();
else await benchmark();
