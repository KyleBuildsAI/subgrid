// Contact sheets and adjacent-frame measurements from the same engine and presets that ship.
// npm run preset:shots -- --out .scratch/shots [--preset "Liquid Chrome"] [--from "Ice Tunnel"]
//   [--size 1920x1080] [--motion smooth] [--precision float16] [--mesh high] [--fps 60]
// --long follows the simulation to ten minutes. --smoke checks all motion/precision pairs without images.
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { flag, option, runLab } from './lab/run-lab.mjs';

const MOTIONS = ['smooth', 'native', 'classic'];
const PRECISIONS = ['float16', 'rgba8'];
const MESHES = ['high', 'classic', 'ultra'];
const TICKS = 60; // Hz. Classic presents only at simulation boundaries.
const BAR = 4 * 60 / 174; // Seconds in a bar of the lab signal.
const DROP = 32 * BAR; // First kick after twelve bars without the drums.
const KICK = 44.2; // Seconds, 62 ms after the kick, including the one-tick smooth latency.
const SECTIONS = [
  { start: 0, section: 'music' },
  { start: 20 * BAR, section: 'breakdown' },
  { start: DROP, section: 'music' },
  { start: 40 * BAR, section: 'silence' },
  { start: 46 * BAR, section: 'music' },
];

function choices(key, value, allowed, all) {
  if (value == null) return all ? allowed : [allowed[0]];
  if (!allowed.includes(value)) throw new Error(`--${key} needs one of ${allowed.join(', ')}.`);
  return [value];
}

/** The plan is built in whole frames so the engine runs every intervening tick, even in the long run. */
export function shotPlans(options) {
  const { smoke, long } = options;
  if (smoke && long) throw new Error('Choose either --smoke or --long.');
  const size = options.size ?? (smoke ? '640x360' : '1920x1080');
  if (!/^\d+x\d+$/i.test(size)) throw new Error('--size needs WIDTHxHEIGHT in pixels.');
  const [width, height] = size.toLowerCase().split('x').map(Number);
  if (Math.min(width, height) < 1 || Math.max(width, height) > 8192) throw new Error('Use between 1 and 8192 pixels per side.');
  const motions = choices('motion', options.motion, MOTIONS, smoke);
  const precisions = choices('precision', options.precision, PRECISIONS, smoke);
  const [mesh] = choices('mesh', options.mesh, MESHES, false);
  const rate = Number(options.fps ?? (smoke ? 240 : TICKS));
  if (![60, 120, 240].includes(rate)) throw new Error('--fps needs 60, 120 or 240.');
  const moments = smoke ? [0.25] : long ? [0.5, 2, 10, 30, KICK, 60, 300, 600] : [0.5, 1, 2, 5, 10, 30, KICK, 60];
  return motions.flatMap((motion) => {
    const fps = motion === 'classic' ? TICKS : rate;
    const sections = SECTIONS.map(({ start, section }) => ({ frame: Math.ceil(start * fps), section }));
    const shots = moments.map((seconds) => {
      const frame = Math.round(seconds * fps);
      const { section } = sections.findLast((item) => item.frame <= frame);
      return { frame, seconds, label: seconds === KICK ? 'kick +62 ms' : section };
    });
    const setup = { width, height, synchronousTicks: true, seed: 174, quality: { motion, mesh, maxHeight: 0, fxaa: false } };
    return precisions.map((precision) => ({
      setup: { ...setup, quality: { ...setup.quality, precision } },
      fps, sections, shots, images: !smoke, warmFrames: Math.round(2.5 * fps),
    }));
  });
}

// Sent to the page along with capture(). RGB means are bytes, shares and motion are fractions.
function measure(current, previous) {
  const litThreshold = 24; // Sum of bytes, same threshold as milkLab.pixelStats().
  const whiteThreshold = 245; // All three channels within ten codes of clipping.
  const pixels = current.length / 4;
  let lit = 0;
  let white = 0;
  let difference = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let i = 0; i < current.length; i += 4) {
    const r = current[i];
    const g = current[i + 1];
    const b = current[i + 2];
    red += r;
    green += g;
    blue += b;
    if (r + g + b > litThreshold) lit++;
    if (Math.min(r, g, b) >= whiteThreshold) white++;
    difference += Math.abs(r - previous[i]) + Math.abs(g - previous[i + 1]) + Math.abs(b - previous[i + 2]);
  }
  return { lit: lit / pixels, white: white / pixels, motion: difference / (pixels * 3 * 255), meanRgb: [red / pixels, green / pixels, blue / pixels] };
}

// This function runs entirely inside milk-lab.html. Only the JPEGs and measurements cross back.
async function capture({ preset, from, plan }, measurePair) {
  const lab = window.milkLab;
  const { setup, fps, sections, shots, images, warmFrames } = plan;
  const { width, height } = setup;
  const stepSeconds = 1 / fps;
  let stage = 'engine setup';
  const inspect = () => {
    const state = lab.stats();
    if (state.contextLost) throw new Error('WebGL context lost.');
    if (state.lastError) throw new Error(state.lastError);
    return state;
  };

  function canvas(w, h) {
    const element = document.createElement('canvas');
    element.width = w;
    element.height = h;
    const context = element.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not create a canvas for the pictures.');
    return context;
  }

  try {
    await lab.ready;
    lab.setAutoRun(false);
    await lab.recreate(setup);
    if (from) {
      stage = `${from.name} source load and warm-up`;
      await lab.loadPreset(from.body, 0);
      lab.step(warmFrames, stepSeconds);
      inspect();
    }
    stage = 'preset load at 0 s';
    await lab.loadPreset(preset.body, 0);

    // Keep the labels outside the picture. Portrait sheets get four columns.
    const columns = width >= height ? 2 : 4;
    const scale = Math.min(840 / width, 540 / height);
    const tileWidth = Math.max(1, Math.round(width * scale));
    const tileHeight = Math.max(1, Math.round(height * scale));
    const caption = 34; // Pixels below each tile.
    const heading = 42; // Pixels above the sheet.
    const sheet = images ? canvas(columns * tileWidth, heading + Math.ceil(shots.length / columns) * (tileHeight + caption)) : null;
    const single = images ? canvas(width, height) : null;
    const rgba = single?.createImageData(width, height);
    const previous = new Uint8Array(width * height * 4);
    const samples = [];
    const photos = [];
    let next = 0;
    let state;
    for (const [index, shot] of shots.entries()) {
      stage = `${shot.seconds} s (${shot.label})`;
      // t=0 is the first frame after the cut, including when a different preset supplied the feedback.
      while (next < shot.frame) {
        const { section } = sections.findLast((part) => part.frame <= next);
        const boundary = sections.find((part) => part.frame > next);
        const end = Math.min(boundary?.frame ?? shot.frame, shot.frame);
        lab.step(end - next, stepSeconds, { section, startSeconds: next * stepSeconds });
        next = end;
      }
      previous.set(lab.pixels());
      const { section } = sections.findLast((part) => part.frame <= next);
      lab.step(1, stepSeconds, { section, startSeconds: next * stepSeconds });
      next++;
      state = inspect();
      const current = lab.pixels();
      samples.push({ ...shot, ...measurePair(current, previous) });
      if (!images) continue;

      // readPixels starts at the lower left. Flip exactly once, before making either JPEG.
      const stride = width * 4;
      for (let row = 0; row < height; row++) {
        const offset = (height - row - 1) * stride;
        rgba.data.set(current.subarray(offset, offset + stride), row * stride);
      }
      single.putImageData(rgba, 0, 0);
      photos.push(single.canvas.toDataURL('image/jpeg', 0.97));
      const x = (index % columns) * tileWidth;
      const y = heading + Math.floor(index / columns) * (tileHeight + caption);
      sheet.imageSmoothingQuality = 'high';
      sheet.drawImage(single.canvas, x, y, tileWidth, tileHeight);
      sheet.font = '17px Consolas, monospace';
      sheet.fillStyle = '#c5d4da';
      sheet.fillText(`${shot.seconds} s   ${shot.label}`, x + 10, y + tileHeight + 22);
    }
    if (sheet) {
      sheet.font = 'bold 20px Arial, sans-serif';
      sheet.fillStyle = '#ffffff';
      const source = from ? `from ${from.name}` : 'from black';
      const title = `${preset.name}    ${width}x${height}    ${setup.quality.motion} / ${state.precision} / ${setup.quality.mesh}    ${fps} Hz    ${source}`;
      sheet.fillText(title, 10, 28, sheet.canvas.width - 20);
    }
    return { samples, photos, sheet: sheet?.canvas.toDataURL('image/jpeg', 0.95), precision: state.precision, flags: state.flags };
  } catch (error) {
    // executeJavaScript can otherwise lose the driver's shader log on a rejected promise.
    return { error: `${preset.name} at ${stage}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The exact program passed to runLab.evaluate, also exercised with a simulated lab in Vitest. */
export function pageCode(request) {
  return `(${capture.toString()})(${JSON.stringify(request)}, ${measure.toString()})`;
}

function loadPresets() {
  const folder = new URL('../assets/milk/', import.meta.url);
  return readdirSync(folder).filter((file) => file.endsWith('.milk')).sort().map((file) => {
    const name = file.slice(0, -5);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const json = new URL(`../src/milk/builtin/${slug}.json`, import.meta.url);
    return { name, slug, body: JSON.parse(readFileSync(json, 'utf8')) };
  });
}

function findPreset(presets, input) {
  const key = input.toLowerCase().replace(/^builtin:/, '').replace(/\.milk$/, '');
  const match = presets.find(({ name, slug }) => name.toLowerCase() === key || slug === key);
  if (!match) throw new Error(`Unknown preset "${input}". Choose from ${presets.map(({ name }) => name).join(', ')}.`);
  return match;
}

async function drive({ evaluate, save, saveJson, messages, out }, plans, presets, from) {
  const results = [];
  for (const plan of plans) {
    const { motion, precision, mesh } = plan.setup.quality;
    for (const preset of presets) {
      const start = performance.now();
      const firstMessage = messages.length;
      const title = `${preset.name} / ${motion} / ${precision} / ${mesh} / ${plan.fps} Hz`;
      const row = { name: preset.name, from: from?.name ?? null, ...plan.setup, fps: plan.fps };
      try {
        const result = await evaluate(pageCode({ preset, from, plan }));
        if (result.error) throw new Error(result.error);
        row.samples = result.samples;
        row.flags = result.flags;
        row.actualPrecision = result.precision;
        if (plan.images) {
          row.sheet = await save(`${preset.slug}-sheet.jpg`, result.sheet);
          for (const [index, sample] of row.samples.entries()) {
            sample.path = await save(`${preset.slug}-${sample.seconds}s.jpg`, result.photos[index]);
          }
        }
        if (result.precision !== precision) throw new Error(`Requested ${precision} but the engine used ${result.precision}.`);
      } catch (error) {
        row.error = error instanceof Error ? error.message : String(error);
      }
      row.messages = messages.slice(firstMessage);
      row.ms = Math.round(performance.now() - start);
      results.push(row);
      console.log(`[preset:shots] ${title}    ${row.ms} ms    ${row.messages.length} console messages`);
      if (row.error) console.error(`  FAILED ${row.error}`);
      for (const sample of row.samples ?? []) {
        const rgb = sample.meanRgb.map((byte) => byte.toFixed(1)).join(' ');
        console.log(`  ${sample.seconds}s ${sample.label}   lit ${sample.lit.toFixed(4)}   white ${sample.white.toFixed(5)}   motion ${sample.motion.toFixed(5)}   RGB ${rgb}`);
      }
    }
  }
  const failures = results.filter((row) => row.error);
  const file = await saveJson('report.json', { results, messages, failures: failures.length });
  console.log(`[preset:shots] ${results.length} runs, ${failures.length} errors, ${messages.length} console messages. ${file}`);
  if (failures.length) throw new Error(`Failed to capture ${failures.map((row) => row.name).join(', ')}. See ${out}.`);
}

function main() {
  const smoke = flag('smoke');
  const long = flag('long');
  const plans = shotPlans({ smoke, long, size: option('size'), motion: option('motion'), precision: option('precision'), mesh: option('mesh'), fps: option('fps') });
  const available = loadPresets();
  const presets = flag('preset') ? [findPreset(available, option('preset', ''))] : available;
  const from = flag('from') ? findPreset(available, option('from', '')) : null;
  const out = option('out', '.scratch/preset-shots');
  // Each non-smoke preset simulates one full minute. Long runs and high rates take proportionally longer.
  const secondsPerPreset = 15 * (plans[0].fps / TICKS) * (long ? 10 : 1);
  const limitSeconds = smoke ? 50 : 5 + secondsPerPreset * presets.length;
  return runLab(import.meta.url, { page: 'milk-lab.html', out, limitSeconds }, (lab) => drive(lab, plans, presets, from));
}

if (process.versions.electron || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  try {
    await main();
  } catch (error) {
    console.error(`[preset:shots] ${error.message}`);
    process.exitCode = 1;
  }
}
