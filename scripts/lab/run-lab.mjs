// Runs a dev-only page of the project (scene-lab.html and its siblings) in a hidden Electron window
// and lets a script drive it: pictures and numbers without a window on the screen, without a port
// and without touching the state of the installed app.
//
// A script calls runLab(import.meta.url, options, drive) and is started with plain node. The page is
// built with Vite into .scratch/, then the script starts itself once more inside Electron, where
// `drive` runs. Everything that is written goes to .scratch/ or to the folder the script names.
//
// `--limit <seconds>` on the command line of any lab script overrides its time limit, for a computer
// that is busy with something else.
//
// SUBGRID_LAB_NO_SANDBOX=1 starts Chromium without its inner sandbox. That is only for running
// inside another sandbox, where Chromium cannot set up its own; the page is always our own.
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Keep a rebuild's generated bundles and disposable profiles apart from other lab sessions.
const SCRATCH = path.join(ROOT, '.scratch', process.env.SUBGRID_LAB_REBUILD === '1' ? 'rebuild' : '');
const PROFILES = path.join(SCRATCH, 'lab-user-data');
const SCHEME = 'lab';
/** A lab that hangs must not outlive the person waiting for it. */
const DEFAULT_LIMIT_SECONDS = 60;
/** What Electron itself says about a page without a content security policy; it is not the page's message. */
const ELECTRON_NOTICE = 'Electron Security Warning';

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

/** The value after `--name` on the command line, or `fallback`. */
export function option(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}

export function flag(name) {
  return process.argv.includes(`--${name}`);
}

/**
 * @typedef {object} Lab
 * @property {(code: string) => Promise<any>} evaluate Runs code in the page and resolves with its result (a promise is awaited).
 * @property {(code: string) => Promise<{ value: any, functions: { name: string, ms: number }[] }>} profile Like evaluate, and adds where the time on the main thread went: milliseconds by function, its own time only, longest first.
 * @property {(file: string, dataUrl: string) => Promise<string>} save Writes a data URL to `file` in the output folder and resolves with its path.
 * @property {(file: string, value: unknown) => Promise<string>} saveJson
 * @property {string} out The output folder.
 * @property {string[]} messages Console warnings and errors of the page so far.
 */

/**
 * @param {string} scriptUrl import.meta.url of the calling script.
 * @param {{ page: string, out?: string, width?: number, height?: number, limitSeconds?: number, switches?: string[] }} options
 *   `page` is an HTML file in the project root, `out` a folder (default .scratch/<page name>),
 *   `width` and `height` the size of the hidden window in CSS pixels at a device pixel ratio of 1,
 *   `switches` further Chromium switches such as 'disable-features=WebGPU'.
 * @param {(lab: Lab) => Promise<void>} drive Runs inside Electron once the page has loaded.
 */
export async function runLab(scriptUrl, options, drive) {
  const name = path.basename(options.page, '.html');
  const settings = { name, dist: path.join(SCRATCH, 'lab', name), ...options, limitSeconds: Number(option('limit', options.limitSeconds ?? DEFAULT_LIMIT_SECONDS)) };
  settings.out = path.resolve(options.out ?? path.join(SCRATCH, name));
  if (!process.versions.electron) {
    process.exitCode = await startInElectron(fileURLToPath(scriptUrl), settings);
    return;
  }
  // Not awaited: Electron is only ready once the script that started it has run to its end, and the
  // script waits for this function.
  driveInElectron(settings, drive).catch((error) => {
    console.error(`[lab] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

/**
 * Every run has a profile folder of its own, because a run before it can still be on its way out and
 * two instances in one folder block each other. What finished runs left behind goes away here.
 */
async function removeOldProfiles() {
  await mkdir(PROFILES, { recursive: true });
  for (const folder of await readdir(PROFILES)) {
    try {
      await rm(path.join(PROFILES, folder), { recursive: true, force: true });
    } catch (error) {
      // Still open in a run that is leaving. The next run gets it.
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  }
}

async function startInElectron(script, settings) {
  await removeOldProfiles();
  const { build } = await import('vite');
  await build({
    root: ROOT,
    logLevel: 'warn',
    cacheDir: path.join(SCRATCH, 'vite'),
    build: { outDir: settings.dist, emptyOutDir: true, minify: false, reportCompressedSize: false, rolldownOptions: { input: path.join(ROOT, settings.page) } },
  });
  const { default: electron } = await import('electron');
  const sandbox = process.env.SUBGRID_LAB_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu-sandbox'] : [];
  const child = spawn(electron, [...sandbox, script, ...process.argv.slice(2)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, cwd: ROOT });
  child.stdout.pipe(process.stdout);
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  // The window quits by itself; this is for the case that it cannot even start.
  const guard = setTimeout(() => {
    console.error(`[lab] stopped after ${settings.limitSeconds + 10} seconds`);
    child.kill();
  }, (settings.limitSeconds + 10) * 1000);
  // The script is done when it says so. On a busy computer Electron can take half a minute to leave
  // after that; nobody has to wait for it.
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('message', (message) => resolve(message.exitCode));
    child.once('exit', (exitCode) => resolve(exitCode ?? 1));
  });
  clearTimeout(guard);
  if (child.connected) child.disconnect();
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
  return code;
}

/** Tells the waiting script the result, then leaves. */
function leave(app, exitCode) {
  if (!process.send) {
    app.exit(exitCode);
    return;
  }
  process.send({ exitCode }, () => app.exit(exitCode));
}

/** Own time by function from a CPU profile, in milliseconds. */
function ownTimes({ nodes, samples, timeDeltas }) {
  const names = new Map(nodes.map(({ id, callFrame }) => [id, `${callFrame.functionName || '(anonymous)'} ${path.basename(callFrame.url)}:${callFrame.lineNumber + 1}`]));
  const totals = new Map();
  samples.forEach((id, index) => totals.set(names.get(id), (totals.get(names.get(id)) ?? 0) + timeDeltas[index] / 1000));
  return [...totals].map(([name, ms]) => ({ name, ms: Math.round(ms * 10) / 10 })).filter(({ name, ms }) => ms >= 0.5 && !name.startsWith('(idle)')).sort((a, b) => b.ms - a.ms);
}

async function driveInElectron(settings, drive) {
  // Synchronous, because schemes and switches have to be set before Electron is ready.
  const { app, BrowserWindow, protocol } = createRequire(import.meta.url)('electron');
  app.setPath('userData', path.join(PROFILES, `${settings.name}-${process.pid}`));
  app.commandLine.appendSwitch('force_high_performance_gpu');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  // Chromium runs the page of a window nobody sees at the lowest priority. While another program uses
  // every core, such a page never gets to run at all.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  for (const entry of settings.switches ?? []) {
    const [key, value] = entry.split('=');
    app.commandLine.appendSwitch(key, value);
  }
  // A secure origin: WebGPU does not exist on file:// pages.
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  const messages = [];
  let step = 'starting Electron';
  let stepStarted = performance.now();
  const enter = (name) => {
    step = name;
    stepStarted = performance.now();
  };
  const guard = setTimeout(() => {
    const seconds = ((performance.now() - stepStarted) / 1000).toFixed(1);
    console.error(`[lab] stopped after ${settings.limitSeconds} seconds, ${seconds} of them in: ${step}`);
    for (const message of messages) console.error(`[lab] ${message.slice(0, 1000)}`);
    leave(app, 3);
  }, settings.limitSeconds * 1000);

  await app.whenReady();
  protocol.handle(SCHEME, async (request) => {
    const file = path.join(settings.dist, path.normalize(decodeURIComponent(new URL(request.url).pathname)));
    if (!file.startsWith(settings.dist + path.sep)) return new Response('Not found', { status: 404 });
    try {
      return new Response(await readFile(file), { headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' } });
    } catch (error) {
      if (error.code === 'ENOENT') return new Response('Not found', { status: 404 });
      throw error;
    }
  });

  let exitCode = 0;
  try {
    await mkdir(settings.out, { recursive: true });
    const size = { width: settings.width ?? 1920, height: settings.height ?? 1080 };
    const window = new BrowserWindow({ show: false, ...size, useContentSize: true, frame: false, webPreferences: { backgroundThrottling: false } });
    window.webContents.on('console-message', (event) => {
      if (event.message.includes(ELECTRON_NOTICE)) return;
      if (event.level === 'warning' || event.level === 'error') messages.push(`${event.level}: ${event.message}`);
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      console.error(`[lab] the page crashed: ${details.reason}`);
      leave(app, 4);
    });
    enter('loading the page');
    await window.loadURL(`${SCHEME}://page/${settings.page}`);
    // Windows cuts a window down to what the taskbar leaves of the screen. The page gets its full size.
    if (window.getContentSize()[1] !== size.height || window.getContentSize()[0] !== size.width) {
      window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: size, viewSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, scale: 1 });
    }
    const target = (file) => path.join(settings.out, file);
    const evaluate = (code) => {
      enter(code.slice(0, 200));
      return window.webContents.executeJavaScript(code);
    };
    await drive({
      evaluate,
      profile: async (code) => {
        const inspector = window.webContents.debugger;
        inspector.attach();
        try {
          await inspector.sendCommand('Profiler.enable');
          await inspector.sendCommand('Profiler.setSamplingInterval', { interval: 200 });
          await inspector.sendCommand('Profiler.start');
          const value = await evaluate(code);
          const { profile } = await inspector.sendCommand('Profiler.stop');
          return { value, functions: ownTimes(profile) };
        } finally {
          inspector.detach();
        }
      },
      save: async (file, dataUrl) => {
        await writeFile(target(file), Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
        return target(file);
      },
      saveJson: async (file, value) => {
        await writeFile(target(file), `${JSON.stringify(value, null, 2)}\n`);
        return target(file);
      },
      out: settings.out,
      messages,
    });
    if (messages.length > 0) {
      console.error(`[lab] ${messages.length} console messages, the first: ${messages[0].slice(0, 400)}`);
      exitCode = 1;
    }
  } catch (error) {
    console.error(`[lab] ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  }
  clearTimeout(guard);
  leave(app, exitCode);
}
