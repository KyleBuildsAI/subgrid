// node scripts/dj-shots.mjs. The hidden lab writes to .scratch/dj-lab.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLab } from './lab/run-lab.mjs';

const WIDTH = 1600;
const HEIGHT = 864;

/** Run inside the page. Zoom the actual controls before capture so the vector art is painted at 2x. */
async function prepare(state, theme, detail, width, shade) {
  document.documentElement.dataset.capture = 'true';
  const lab = window.__djLab;
  const deadline = performance.now() + 2000;
  while (window.innerWidth !== width && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (window.innerWidth !== width) throw new Error('Unexpected viewport width ' + window.innerWidth);
  lab.stage.style.left = lab.stage.style.top = '0';
  lab.frame.style.zoom = String(detail ? 2 : width / 1600);
  lab.setTheme(theme);
  // Finish any live commands before staging this picture on the manual clock.
  lab.engine.update(Math.max(performance.now(), lab.engine.timeMs) + lab.engine.reportDelayMs);
  lab.example(state);
  lab.engine.update(lab.engine.timeMs + lab.engine.reportDelayMs);
  lab.draw(0);
  await document.fonts.ready;
  // Allow the play button's 160 ms light change to finish before stamping the picture.
  await new Promise((resolve) => setTimeout(resolve, 200));
  lab.draw(0);
  if (lab.engine.mixer.on !== (state !== 'empty')) throw new Error('Beat effect did not switch');
  if (lab.engine.decks.a.state.scratching !== (state === 'scratch')) throw new Error('Wrong scratch state');
  const consoleBox = lab.deck.el.getBoundingClientRect();
  const scale = detail ? 2 : width / 1600;
  if (Math.abs(consoleBox.width - 1568 * scale) > 1 || Math.abs(consoleBox.height - 400 * scale) > 1) {
    throw new Error('Unexpected console size ' + consoleBox.width + ' x ' + consoleBox.height);
  }
  const subject = detail ? lab.deck.el.querySelector(detail) : lab.frame;
  if (!subject) throw new Error('Missing detail ' + detail);
  const box = subject.getBoundingClientRect();
  const padding = detail ? 24 : 0;
  lab.stage.style.left = (padding - Math.floor(box.left)) + 'px';
  lab.stage.style.top = (padding - Math.floor(box.top)) + 'px';
  const rect = { x: 0, y: 0, width: Math.ceil(box.width) + padding * 2, height: Math.ceil(box.height) + padding * 2 };
  // Stamp the same paint as the final stage offset, just below the part we keep.
  const marker = document.getElementById('capture-marker') ?? document.createElement('div');
  marker.id = 'capture-marker';
  marker.style.cssText = `position:fixed;z-index:9999;left:0;top:${rect.height}px;width:4px;height:4px;background:rgb(255,${shade},255)`;
  document.body.append(marker);
  return rect;
}

// A hidden window can return its previous surface even after an animation frame.
// Inspect the copy we will save, so a separate probe cannot race the compositor.
export async function freshPicture(contents, name, rect, shade) {
  const area = { ...rect, height: rect.height + 4 };
  const deadline = performance.now() + 3500;
  do {
    const frame = await contents.capturePage(area, { stayHidden: true });
    const size = frame.getSize();
    if (!frame.isEmpty() && size.width === area.width && size.height === area.height) {
      const pixels = frame.toBitmap();
      const offset = ((rect.height + 2) * area.width + 2) * 4;
      // The outer channels are identical in both BGRA and RGBA order.
      if (pixels[offset] === 255 && pixels[offset + 1] === shade && pixels[offset + 2] === 255) return frame.crop(rect);
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  } while (performance.now() < deadline);
  throw new Error(name + ' did not repaint at ' + area.width + ' x ' + area.height);
}

/**
 * Advance by one 60 Hz tick per sample. Include both update calls and exclude the fake clock and painting.
 * A hidden window gets one animation frame a second, so a timer paces the samples.
 */
async function measure() {
  const lab = window.__djLab;
  const samples = [];
  const warmup = 30;
  const origin = lab.engine.timeMs;
  for (let index = 1; index <= warmup + 240; index++) {
    await new Promise((resolve) => setTimeout(resolve, 4));
    const now = index * 1000 / 60;
    lab.engine.update(origin + now);
    const start = performance.now();
    lab.draw(now);
    const elapsed = performance.now() - start;
    if (index > warmup) samples.push(elapsed);
  }
  const sorted = samples.slice().sort((left, right) => left - right);
  const percentile = (ratio) => sorted[Math.ceil(ratio * sorted.length) - 1];
  return {
    frames: sorted.length,
    meanMs: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99), maxMs: percentile(1),
    framesAtOrAbove2ms: sorted.filter((time) => time >= 2).length,
    samplesMs: samples,
  };
}

async function drive({ evaluate, save, saveJson, out }) {
  const { BrowserWindow } = createRequire(import.meta.url)('electron');
  const page = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith('/dj-lab.html'));
  if (!page) throw new Error('The hidden DJ lab did not open.');
  const shots = [];
  async function capture(name, state, theme = 'acid', detail = '', width = WIDTH) {
    const shade = (shots.length + 1) * 24;
    const args = [state, theme, detail, width, shade];
    const rect = await evaluate('(' + prepare.toString() + ')(...' + JSON.stringify(args) + ')');
    const image = await freshPicture(page.webContents, name, rect, shade);
    const size = image.getSize();
    if (image.isEmpty() || size.width !== rect.width || size.height !== rect.height) {
      throw new Error(name + ' capture was ' + size.width + ' x ' + size.height + ', expected ' + rect.width + ' x ' + rect.height);
    }
    await save(name + '.png', image.toDataURL());
    shots.push({ name, state, theme, ...size });
  }
  await capture('empty', 'empty');
  await capture('playing', 'playing');
  const update = await evaluate('(' + measure.toString() + ')()');
  await capture('scratch', 'scratch');
  for (const theme of ['ice', 'magma', 'uv']) await capture('playing-' + theme, 'playing', theme);
  await capture('wheel-2x', 'playing', 'acid', '.dj-deck[data-deck="a"] .dj-wheel');
  await capture('mixer-2x', 'playing', 'acid', '.dj-mixer');
  // Test the same viewport width that drives the app's deck zoom, including its fractional pixels.
  const size = { width: 1280, height: HEIGHT };
  page.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: size, viewSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, scale: 1 });
  await capture('playing-1280', 'playing', 'acid', '', size.width);
  await saveJson('measurements.json', { shots, update });
  process.stdout.write('[dj] ' + shots.length + ' pictures in ' + out + '. Update p95 ' + update.p95Ms.toFixed(3) + ' ms, max ' + update.maxMs.toFixed(3) + ' ms, ' + update.framesAtOrAbove2ms + ' frames at or above 2 ms.\n');
}

if (process.argv.slice(1).some((argument) => path.resolve(argument) === fileURLToPath(import.meta.url))) {
  await runLab(import.meta.url, { page: 'dj-lab.html', width: WIDTH, height: HEIGHT, limitSeconds: 40, switches: ['force-color-profile=srgb'] }, drive);
}
