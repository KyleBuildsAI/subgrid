// End-to-end check of the desktop app: plays a test track muted, walks every scene,
// stage mode, the output window and all native 3D scenes. Checks GPU recovery, the visual list,
// both frame caps, AUTO, LOCK, both decks and the actual pixels shown on each display.
// Usage: npm run smoke                       (built app in dist/ via Electron)
//        npm run smoke -- --desktop   (short native package check, also accepts --exe)
//        npm run smoke -- --exe "release\win-unpacked\SUBGRID.exe"
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const desktop = args.includes('--desktop');
const finder = args.includes('--finder');
const virtualDisplay = args.includes('--virtual-display');
const software = args.includes('--software');
const driverControl = software && desktop && virtualDisplay && process.platform === 'darwin';
const expectedUpdate = args.find(arg => arg.startsWith('--update='))?.slice('--update='.length);
const exeIndex = args.indexOf('--exe');
const exe = exeIndex >= 0 ? path.resolve(args[exeIndex + 1]) : null;
const track = path.join(root, 'test-audio', 'demo-dnb-174.wav');
const secondTrack = path.join(root, 'test-audio', 'demo-dubstep-140.wav');
/** Milliseconds to start and finish the windows. A little more than the app's own limit, which can name the step. */
const SHELL_LIMIT_MS = 410000;
/** Maximum measured distance from a musical landing, in milliseconds. */
const LANDING_MS = 50;
/** Seconds allowed for media-clock rounding on a paused seek. */
const SEEK_TOLERANCE = 0.02;

/** Check the scene readbacks and screenshots independently. */
const SCENE_SHOTS = [
  '8-operator-city',
  '9-operator-flight',
  '10-stage-city',
  '11-stage-flight',
  '12-output-city',
  '13-output-flight',
  '14-operator-finale',
  '15-output-finale',
];
/** A pixel counts as lit when its brightest channel is above this (of 255). The stage background is 4. */
const LIT_LEVEL = 24;
/** Least share of lit pixels in the engine's own picture, as the window measured it. */
const MIN_ENGINE_LIT = 0.05;
/** Least share of lit pixels in the stage area of a screenshot. The overlay alone (title bar, wordmark, corners) stays below it. */
const MIN_SHOT_LIT = 0.1;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const dLeft = Math.abs(estimate - left);
  const dUp = Math.abs(estimate - up);
  const dUpLeft = Math.abs(estimate - upLeft);
  if (dLeft <= dUp && dLeft <= dUpLeft) return left;
  return dUp <= dUpLeft ? up : upLeft;
}

/** Decodes an 8-bit RGB or RGBA PNG without interlacing, which is what Electron's capture writes. */
export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG file');
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  for (let offset = 8; offset + 8 <= buffer.length; ) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const colourType = body[9];
      if (body[8] !== 8 || (colourType !== 2 && colourType !== 6) || body[12] !== 0) {
        throw new Error(`unsupported PNG layout (depth ${body[8]}, colour type ${colourType}, interlace ${body[12]})`);
      }
      channels = colourType === 6 ? 4 : 3;
    } else if (type === 'IDAT') {
      data.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (!width || !height || data.length === 0) throw new Error('PNG without image data');

  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[out + x - channels] : 0;
      const up = y > 0 ? pixels[out + x - stride] : 0;
      const upLeft = x >= channels && y > 0 ? pixels[out + x - stride - channels] : 0;
      let value = raw[line + x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) value += paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      pixels[out + x] = value & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** Share of lit pixels inside a region given as fractions of the image. */
export function litShare(image, region) {
  const x0 = Math.max(0, Math.floor(region.x * image.width));
  const y0 = Math.max(0, Math.floor(region.y * image.height));
  const x1 = Math.min(image.width, Math.ceil((region.x + region.width) * image.width));
  const y1 = Math.min(image.height, Math.ceil((region.y + region.height) * image.height));
  let lit = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * image.width + x) * image.channels;
      if (image.pixels[i] > LIT_LEVEL || image.pixels[i + 1] > LIT_LEVEL || image.pixels[i + 2] > LIT_LEVEL) lit++;
      total++;
    }
  }
  return total > 0 ? lit / total : 0;
}

/** Checks every 3D screenshot of the report. Returns one line per problem. */
async function checkSceneShots(report, outDir, names = SCENE_SHOTS) {
  const problems = [];
  const shots = Array.isArray(report?.visuals?.shots) ? report.visuals.shots : [];
  for (const name of names) {
    const shot = shots.find((entry) => entry.name === name);
    if (!shot) {
      problems.push(`${name}: screenshot missing from the report`);
      continue;
    }
    let shotLit;
    try {
      shotLit = litShare(decodePng(await readFile(path.join(outDir, `${name}.png`))), shot.stage);
    } catch (error) {
      problems.push(`${name}: could not read the screenshot (${error.message})`);
      continue;
    }
    const engineLit = typeof shot.lit === 'number' ? shot.lit : null;
    console.log(`[smoke] ${name}: ${shot.scene} in the ${shot.window} window, lit ${(shotLit * 100).toFixed(1)} % of the stage, engine ${engineLit === null ? 'not measured' : `${(engineLit * 100).toFixed(1)} %`}`);
    if (engineLit === null) problems.push(`${name}: the window could not measure the engine's picture`);
    else if (engineLit < MIN_ENGINE_LIT) problems.push(`${name}: the engine's picture is black (${(engineLit * 100).toFixed(1)} % lit)`);
    if (shotLit < MIN_SHOT_LIT) problems.push(`${name}: the screenshot is black (${(shotLit * 100).toFixed(1)} % of the stage lit)`);
  }
  return problems;
}

/** Checks the on-screen controls, catalogue and transport. */
export function checkLibrary(report) {
  const library = report?.visuals;
  if (!library) return ['the report has no visuals section'];
  const problems = [];
  const expect = (ok, text) => {
    if (!ok) problems.push(text);
  };
  const overlays = report.overlays;
  expect(overlays?.stageTitle && overlays.stageClear === true, 'stage should show the song until INFO ON STAGE is turned off');
  expect(overlays?.outputClear === true && overlays.outputTitle, 'output should show only the picture until INFO IN OUTPUT is turned on');
  const { list, finale, broken, next, panel, caps, auto } = library;
  expect(finale?.shown === true && finale.outputShows === true, 'final scene missing in one or both windows');
  expect(broken?.failed === true && broken.message?.length, 'the simulated failure was not reported');
  expect(broken?.keptRunning === true, 'a rejected scene interrupted the active picture');
  expect(typeof next?.to === 'string' && next.to !== next.skipped && next.to !== next.from, `NEXT from ${next?.from} went to ${next?.to} instead of passing over ${next?.skipped}`);
  expect(next?.back === next?.from, `PREVIOUS went to ${next?.back} instead of back to ${next?.from}`);
  expect(list?.scenes === 100 && list?.total === list?.scenes, 'wrong total number of visuals');
  expect(panel?.open === true && panel?.rows === list?.total, `the visual list did not open with all visuals (open ${panel?.open}, ${panel?.rows} rows)`);
  expect(panel?.closed === true, 'the scene list did not close again');
  // A single stall can disappear in an average. A quarter second is visible even at 24 fps.
  const gap = Math.max(panel?.panelGapMs, panel?.fps?.open?.outputP95Ms);
  expect(Number.isFinite(gap) && gap > 0 && gap < 250, 'the first visual list opening stalled for ' + Math.round(gap) + ' ms');
  for (const value of [60, 120, 0]) {
    const cap = caps?.find((item) => item.requested === value);
    expect(cap && cap.main === value && cap.output === value, 'FPS cap not applied to both windows: ' + value);
    for (const rate of [cap?.mainFps, cap?.outputFps]) {
      expect(rate > 0 && (!value || rate <= value * 1.1), 'invalid rate ' + rate + ' at cap ' + value);
    }
  }
  for (const target of ['main', 'output']) {
    const keys = report.keys?.[target];
    expect(keys?.announced && keys.announced !== keys.from && keys.to === keys.announced && keys.output === keys.to, target + ' Right did not show NEXT in both windows');
    expect(keys?.from && keys.back === keys.from && keys.outputBack === keys.from, target + ' Left did not go back in both windows');
  }
  expect(Math.abs(report.keys?.jump - 5) <= SEEK_TOLERANCE, 'Shift+Right did not seek five seconds');
  for (const kind of ['phrase', 'drop', 'lockedPhrase', 'lockedDrop']) {
    const change = auto?.[kind];
    const locked = kind.startsWith('locked');
    expect(change?.id && change.id === change.output && (change.id === change.from) === locked, kind + ' did not agree in both windows');
    if (locked) continue;
    const landing = change?.landing;
    expect(landing?.id === change?.id && Math.abs(landing?.errorMs) <= LANDING_MS, kind + ' landing missed its mark');
    expect((landing?.style === 'slam') === (kind === 'drop'), 'wrong transition at the ' + kind);
  }
  return problems;
}

// Check the packaged list independently of the runtime filter. The 100 native
// slots still determine scene numbers and the positions sent to the other screen.
const RELEASE_SCENES = [
  'magnetic', 'orbit', 'grid', 'pulse', 'tunnel', 'lasers', 'swarm', 'chrome',
  'city', 'singularity', 'shards', 'tempest', 'stacks', 'monolith', 'fractal', 'reactor',
  'mainstage', 'searchlight', 'daybreak', 'oscilloscope', 'platter', 'bassline',
  'vu-wall', 'twins', 'waterfall', 'drumline', 'black-ice',
];

export function checkDesktop(report, verified = false) {
  const problems = [];
  if (!report?.desktop || report.error) problems.push('native package check did not finish');
  if (!(report?.duration > 0 && report.bpm > 0 && report.drops?.length)) problems.push('missing audio or beat grid');
  if (!report?.sandboxed) problems.push('renderer sandbox unavailable');
  if (expectedUpdate && report?.manualUpdate !== (expectedUpdate === 'manual')) problems.push('wrong updater mode');
  if (report?.scenes !== 100) problems.push('unexpected scene count');
  if (verified && (!Array.isArray(report?.selectable) || report.selectable.length !== RELEASE_SCENES.length ||
      RELEASE_SCENES.some((slug, i) => report.selectable[i] !== 'scene:' + slug))) {
    problems.push('incorrect selectable scenes in package');
  }
  const [main, output] = report?.visuals?.shots ?? [];
  if (!main?.scene || main.window !== 'main' || output?.window !== 'output' || main.scene !== output.scene) {
    problems.push('operator and output must display the same scene');
  }
  return problems;
}

/** Compare hosted Mac driver traces with a separate sandboxed WebGL control.
 * Only the exact Chromium diagnostic at line zero may match, up to the same
 * number of occurrences per window. Preserve every message in the report. */
export function consoleProblems(log, baseline = false) {
  const bad = log.filter(entry => entry.level === 'error' || entry.level === 'warning');
  if (!baseline) return bad;
  const trace = entry => entry.level === 'warning' && entry.line === 0
    && /^\[\.WebGL-0x[\da-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels( \(this message will no longer repeat\))?$/.test(entry.message);
  const count = Math.min(4, bad.filter(entry => entry.window === 'control' && trace(entry)).length);
  const budget = new Map([['control', count], ['main', count], ['output', count]]);
  return bad.filter(entry => {
    const left = budget.get(entry.window);
    if (!left || !trace(entry)) return true;
    budget.set(entry.window, left - 1);
    return false;
  });
}

async function runSmoke() {
  if (!existsSync(track) || !existsSync(secondTrack)) throw new Error('Missing test audio. Run: npm run test-audio');
  if (!exe && !existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('Missing dist/. Run: npm run build');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(root, '.scratch', 'smoke-out', `${exe ? 'exe' : 'electron'}-${stamp}`);
  await mkdir(outDir, { recursive: true });
  let command = exe ?? (await import('electron')).default;
  const args = [...(exe ? [] : ['.']), `--smoke-test=${outDir}`];
  if (desktop) args.push('--smoke-desktop');
  if (desktop && virtualDisplay) args.push('--smoke-display');
  // Hosted runners have no physical GPU. Keep this driver choice outside the shipped app.
  if (software) {
    if (!desktop) throw new Error('Software rendering is for the isolated desktop fixture only.');
    args.push('--use-gl=angle', '--smoke-webgl', '--enable-unsafe-swiftshader');
    if (process.platform === 'darwin') {
      if (driverControl) args.push('--smoke-driver-control');
      args.push('--use-angle=swiftshader', '--force-device-scale-factor=0.5');
    } else {
      args.push('--use-angle=swiftshader', '--force-device-scale-factor=0.6');
    }
  }
  // Linux launchers can pass file: URLs and paths together. Exercise both in one request.
  if (finder) {
    if (!desktop || !exe || process.platform !== 'darwin') throw new Error('Finder requires a desktop check of a Mac bundle.');
    const bundle = path.resolve(exe, '../../..');
    command = '/usr/bin/open';
    args.unshift('-W', '-n', '-a', bundle, track, secondTrack, '--args', '--smoke-finder');
  } else {
    args.push(track, desktop && process.platform === 'linux' ? pathToFileURL(secondTrack).href : secondTrack);
  }
  console.log(`[smoke] ${path.basename(command)} -> ${outDir}`);
  let step = 'starting Electron';
  // Finder and the self-extracting Windows launcher start a second process.
  // They cannot forward Node's IPC handle. Use the on-disk report and wait for exit.
  const wrapper = finder || (process.platform === 'win32' && exe && /-portable\.exe$/i.test(exe));
  const stdio = wrapper ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', 'ipc'];
  const child = spawn(command, args, { cwd: root, stdio, windowsHide: true });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  const guard = setTimeout(() => {
    console.error('[smoke] timeout waiting for ' + step);
    child.kill();
  }, SHELL_LIMIT_MS);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (status) => resolve(status ?? 1));
    child.on('message', (message) => {
      if (message.step) {
        step = message.step;
        console.log('[smoke] waiting for ' + step);
      }
      if (message.finished) resolve(0);
    });
  }).finally(() => {
    clearTimeout(guard);
    if (child.connected) child.disconnect();
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  });

  const readJson = async (name) => {
    try {
      return JSON.parse(await readFile(path.join(outDir, name), 'utf8'));
    } catch (error) {
      console.error(`[smoke] ${step}: could not read ${name}: ${error.message}`);
      return null;
    }
  };
  const report = await readJson('report.json');
  const log = await readJson('console.json');
  const problems = consoleProblems(log ?? [], driverControl);
  if (driverControl) {
    const warnings = (log ?? []).filter(e => e.level === 'warning');
    console.log('[smoke] Mac software driver warnings', { total: warnings.length, control: warnings.filter(e => e.window === 'control').length });
  }
  console.log('[smoke] report:', JSON.stringify(report, null, 2));
  console.log(`[smoke] console: ${log?.length ?? 0} messages, ${problems.length} unexpected`);
  for (const entry of log ?? []) console.log(`  [${entry.window}, ${entry.step ?? step}] ${entry.level}: ${entry.message}`);
  const sceneProblems = report && !report.error
    ? await checkSceneShots(report, outDir, desktop ? ['desktop-operator', 'desktop-output'] : SCENE_SHOTS)
    : [];
  for (const problem of sceneProblems) console.error(`[smoke] 3D: ${problem}`);
  const libraryProblems = desktop ? checkDesktop(report, Boolean(exe)) : report && !report.error ? checkLibrary(report) : [];
  const panel = report?.visuals?.panel;
  if (panel?.fps?.open) {
    console.log('[smoke] First scene list opening, longest main frame ' + Math.round(panel.panelGapMs) +
      ' ms, audience ' + panel.fps.open.output.toFixed(1) + ' fps, p95 ' + panel.fps.open.outputP95Ms.toFixed(1) + ' ms');
  }
  for (const problem of libraryProblems) console.error(`[smoke] visuals: ${problem}`);
  const dj = report?.dj;
  const djOk = dj?.advancedA > 0 && dj.advancedB > 0 && dj.peak > 0 && Number.isFinite(dj.phaseMs) && dj.phaseMs < 5
    && existsSync(path.join(outDir, '17-dj-deck.png'));
  if (!djOk) console.error('[smoke] Missing or failed DJ playback, beat sync or screenshot');
  const ok = djOk && code === 0 && log && report && !report.error && problems.length === 0 && sceneProblems.length === 0 && libraryProblems.length === 0;
  console.log(ok ? '[smoke] PASS' : `[smoke] FAIL (${report?.error ?? step}, exit code ${code})`);
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runSmoke().catch((error) => {
    console.error('[smoke] ' + error.message);
    return 1;
  });
}
