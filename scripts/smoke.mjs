// End-to-end check of the desktop app: plays a test track muted, walks every scene,
// stage mode, the output window and MilkDrop in all three, then the preset folder
// (tests/fixtures/milk), the visual list, the VISUALS menu and AUTO with LOCK. It captures
// screenshots and the full console log. A MilkDrop screenshot that is black fails the run.
// Usage: npm run smoke                       (built app in dist/ via Electron)
//        npm run smoke -- --exe "release\win-unpacked\SUBGRID.exe"
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const exeIndex = args.indexOf('--exe');
const exe = exeIndex >= 0 ? path.resolve(args[exeIndex + 1]) : null;
const track = path.join(root, 'test-audio', 'demo-dnb-174.wav');
const secondTrack = path.join(root, 'test-audio', 'demo-dubstep-140.wav');
/** Preset folder of the run: four presets, one of them broken on purpose. The owner's own folder is never read here. */
const presetFolder = path.join(root, 'tests', 'fixtures', 'milk');
const FOLDER_PRESETS = 4;
const BUILTIN_PRESETS = readdirSync(path.join(root, 'assets', 'milk')).filter((file) => file.endsWith('.milk')).length;
/** Milliseconds to start and finish the windows. A little more than the app's own limit, which can name the step. */
const SHELL_LIMIT_MS = 180000;
/** Maximum measured distance from a musical landing, in milliseconds. */
const LANDING_MS = 50;
/** Seconds allowed for media-clock rounding on a paused seek. */
const SEEK_TOLERANCE = 0.02;

/** The MilkDrop screenshots the app has to deliver. */
const MILK_SHOTS = [
  '8-operator-milkdrop-ice-tunnel',
  '9-operator-milkdrop-magma-corona',
  '10-stage-milkdrop-ice-tunnel',
  '11-stage-milkdrop-magma-corona',
  '12-output-milkdrop-ice-tunnel',
  '13-output-milkdrop-magma-corona',
  '14-operator-milkdrop-folder-preset',
  '15-output-milkdrop-folder-preset',
];
/** Rate MilkDrop simulates at; classic motion draws exactly that many frames a second. */
const TICK_RATE = 60;
/** Most frames per second classic motion may draw, however fast the display is. */
const CLASSIC_FPS_MAX = 66;
/** Least share of the tick rate classic motion has to reach, or of the loop's own rate when a loaded machine runs the loop below the tick rate. */
const CLASSIC_FPS_SHARE = 0.75;
/**
 * In smooth motion the engine draws every frame of the loop: its count over the last second and the loop's rate may differ by this share.
 * The two are not taken over exactly the same second, so on a machine in use, where the rate swings, they differ by more than on a quiet one.
 */
const SMOOTH_FPS_TOLERANCE = 0.25;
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

/** Checks every MilkDrop screenshot of the report. Returns one line per problem. */
async function checkMilkShots(report, outDir) {
  const problems = [];
  const shots = Array.isArray(report?.milk?.shots) ? report.milk.shots : [];
  for (const name of MILK_SHOTS) {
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
    console.log(`[smoke] ${name}: ${shot.preset} in the ${shot.window} window, lit ${(shotLit * 100).toFixed(1)} % of the stage, engine ${engineLit === null ? 'not measured' : `${(engineLit * 100).toFixed(1)} %`}`);
    if (engineLit === null) problems.push(`${name}: the window could not measure the engine's picture`);
    else if (engineLit < MIN_ENGINE_LIT) problems.push(`${name}: the engine's picture is black (${(engineLit * 100).toFixed(1)} % lit)`);
    if (shotLit < MIN_SHOT_LIT) problems.push(`${name}: the screenshot is black (${(shotLit * 100).toFixed(1)} % of the stage lit)`);
  }
  return problems;
}

/** Checks what the app reported about the preset folder, the preset list, the VISUALS menu and AUTO. Returns one line per problem. */
export function checkLibrary(report) {
  const library = report?.milk?.library;
  if (!library) return ['the report has no preset library section'];
  const problems = [];
  const expect = (ok, text) => {
    if (!ok) problems.push(text);
  };
  const overlays = report.overlays;
  expect(overlays?.stageTitle && overlays.stageClear === true, 'stage should show the song until INFO ON STAGE is turned off');
  expect(overlays?.outputClear === true && overlays.outputTitle, 'output should show only the picture until INFO IN OUTPUT is turned on');
  const { list, preset, broken, next, panel, motion, auto } = library;
  expect(list?.builtin === BUILTIN_PRESETS && list?.folder === FOLDER_PRESETS, `the list has ${list?.builtin} built-in and ${list?.folder} folder presets, expected ${BUILTIN_PRESETS} and ${FOLDER_PRESETS}`);
  expect(preset?.shown === true, `the folder preset ${preset?.name} did not come into the picture`);
  expect(preset?.outputShows === true, `the output window did not show the folder preset ${preset?.name}`);
  expect(broken?.failed === true && typeof broken?.message === 'string' && broken.message.length > 0, `the broken preset ${broken?.name} was not marked as failed with a reason`);
  expect(broken?.keptRunning === true, 'the running preset did not keep running when the broken one was picked');
  expect(typeof next?.to === 'string' && next.to !== next.skipped && next.to !== next.from, `NEXT from ${next?.from} went to ${next?.to} instead of passing over ${next?.skipped}`);
  expect(next?.back === next?.from, `PREVIOUS went to ${next?.back} instead of back to ${next?.from}`);
  expect(list?.scenes > 0 && list?.total === list?.scenes + BUILTIN_PRESETS + FOLDER_PRESETS, 'wrong total number of visuals');
  expect(panel?.open === true && panel?.rows === list?.total, `the visual list did not open with all visuals (open ${panel?.open}, ${panel?.rows} rows)`);
  expect(panel?.closed === true, 'the preset list did not close again');
  const classic = motion?.classic;
  const smooth = motion?.smooth;
  const classicFloor = CLASSIC_FPS_SHARE * Math.min(TICK_RATE, classic?.loopFps ?? TICK_RATE);
  expect(classic?.motion === 'classic' && classic.engineFps >= classicFloor && classic.engineFps <= CLASSIC_FPS_MAX, `classic motion drew ${classic?.engineFps} frames per second while the loop ran at ${classic?.loopFps} (mode ${classic?.motion})`);
  expect(classic?.outputMotion === 'classic', `the output window ran ${classic?.outputMotion} while the operator ran classic motion`);
  expect(smooth?.motion === 'smooth' && Math.abs(smooth.engineFps - smooth.loopFps) <= smooth.loopFps * SMOOTH_FPS_TOLERANCE, `smooth motion drew ${smooth?.engineFps} frames per second while the loop ran at ${smooth?.loopFps} (mode ${smooth?.motion})`);
  expect(smooth?.outputMotion === 'smooth', `the output window ran ${smooth?.outputMotion} while the operator ran smooth motion`);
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

async function runSmoke() {
  if (!existsSync(track) || !existsSync(secondTrack)) throw new Error('Missing test audio. Run: npm run test-audio');
  if (!exe && !existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('Missing dist/. Run: npm run build');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(root, '.scratch', 'smoke-out', `${exe ? 'exe' : 'electron'}-${stamp}`);
  await mkdir(outDir, { recursive: true });
  const command = exe ?? (await import('electron')).default;
  const args = [...(exe ? [] : ['.']), `--smoke-test=${outDir}`, `--milk-presets=${presetFolder}`, track, secondTrack];
  console.log(`[smoke] ${path.basename(command)} -> ${outDir}`);
  let step = 'starting Electron';
  const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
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
  const problems = (log ?? []).filter((entry) => entry.level === 'error' || entry.level === 'warning' || /^(scene|preset) to preset/.test(entry.step));
  console.log('[smoke] report:', JSON.stringify(report, null, 2));
  console.log(`[smoke] console: ${log?.length ?? 0} messages, ${problems.length} unexpected`);
  for (const entry of log ?? []) console.log(`  [${entry.window}, ${entry.step ?? step}] ${entry.level}: ${entry.message}`);
  const milkProblems = report && !report.error ? await checkMilkShots(report, outDir) : [];
  for (const problem of milkProblems) console.error(`[smoke] MilkDrop: ${problem}`);
  const libraryProblems = report && !report.error ? checkLibrary(report) : [];
  for (const problem of libraryProblems) console.error(`[smoke] visuals: ${problem}`);
  const dj = report?.dj;
  const djOk = dj?.advancedA > 0 && dj.advancedB > 0 && dj.peak > 0 && Number.isFinite(dj.phaseMs) && dj.phaseMs < 5
    && existsSync(path.join(outDir, '17-dj-deck.png'));
  if (!djOk) console.error('[smoke] Missing or failed DJ playback, beat sync or screenshot');
  const ok = djOk && code === 0 && log && report && !report.error && problems.length === 0 && milkProblems.length === 0 && libraryProblems.length === 0;
  console.log(ok ? '[smoke] PASS' : `[smoke] FAIL (${report?.error ?? step}, exit code ${code})`);
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runSmoke().catch((error) => {
    console.error('[smoke] ' + error.message);
    return 1;
  });
}
