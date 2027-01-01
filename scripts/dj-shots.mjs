// node scripts/dj-shots.mjs. The hidden lab writes to .scratch/dj-lab.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { option, runLab } from './lab/run-lab.mjs';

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
  lab.draw(lab.engine.timeMs);
  await document.fonts.ready;
  // Allow the play button's 160 ms light change to finish before stamping the picture.
  await new Promise((resolve) => setTimeout(resolve, 200));
  lab.draw(lab.engine.timeMs);
  if (state === 'waiting' || state === 'mixing') {
    if (lab.assistant.status.phase !== state) throw new Error('Unexpected mix phase');
    if (state === 'mixing' && Math.abs(lab.assistant.status.progress - 0.5) > 0.01) throw new Error('Mix missed the middle');
  }
  const busy = lab.deck.el.querySelector(".dj-deck[data-deck='b']").getAttribute('aria-busy');
  if ((busy === 'true') !== (state === 'loading')) throw new Error('Wrong loading state');
  const warning = lab.deck.el.querySelector('.dj-warning');
  if (!!warning.offsetWidth !== (state === 'end-dark')) throw new Error('Wrong corner warning phase');
  if (getComputedStyle(lab.deck.el.querySelector('.dj-light-pipe')).opacity === '0' && state === 'end-dark')
    throw new Error('The ring went dark during the warning');
  if (lab.waves.el.querySelector('.is-dark')) throw new Error('The waveform blinked');
  const colour = lab.deck.el.querySelector('.dj-color select');
  if (!colour.offsetWidth || colour.options.length !== 6) throw new Error('Missing mixer Color FX');
  if (!!lab.deck.settingsPanel.offsetWidth !== (state === 'settings')) throw new Error('Wrong settings state');
  if (!!lab.deck.el.querySelector('.dj-level .round').offsetWidth !== ['phones', 'settings'].includes(state)) throw new Error('Wrong cue state');
  if (lab.engine.decks.a.state.scratching !== (state === 'scratch')) throw new Error('Wrong scratch state');
  const consoleBox = lab.deck.el.getBoundingClientRect();
  const scale = detail ? 2 : width / 1600;
  if (Math.abs(consoleBox.width - 1568 * scale) > 1 || Math.abs(consoleBox.height - 400 * scale) > 1) {
    throw new Error('Unexpected console size ' + consoleBox.width + ' x ' + consoleBox.height);
  }
  const cross = lab.deck.el.querySelector('.dj-cross .dj-fader-slot').getBoundingClientRect();
  if (Math.abs(cross.left + cross.width / 2 - consoleBox.left - consoleBox.width / 2) > 1) throw new Error('Crossfader is off centre');
  const channels = lab.deck.el.querySelectorAll('.dj-channel');
  if (channels.length !== 2 || lab.deck.el.querySelectorAll('.dj-color-amount').length !== 2)
    throw new Error('Missing per-channel COLOR controls');
  for (const channel of channels) {
    const dials = [...channel.querySelectorAll('.dj-eq .knob')];
    if (dials.length !== 5 || !dials[4].classList.contains('dj-color-amount') ||
        dials[4].getAttribute('aria-label') !== 'Deck ' + channel.dataset.channel.toUpperCase() + ' color')
      throw new Error('COLOR must be the last knob on its own channel');
    let edge = channel.getBoundingClientRect().top;
    for (const dial of dials) {
      const button = dial.querySelector('.knob-dial').getBoundingClientRect();
      const label = dial.querySelector('.knob-label').getBoundingClientRect();
      if (button.top < edge - 1 || label.top < button.bottom - 1 || label.bottom > channel.getBoundingClientRect().bottom + 1)
        throw new Error('Overlapping mixer controls at ' + dial.getAttribute('aria-label'));
      edge = label.bottom;
    }
  }
  for (const deck of lab.deck.el.querySelectorAll('.dj-deck')) {
    const wheel = deck.querySelector('.dj-wheel').getBoundingClientRect();
    if (Math.abs(wheel.width - 272 * scale) > 1 || Math.abs(wheel.height - 272 * scale) > 1) throw new Error('Wrong wheel size');
    for (const part of deck.querySelectorAll('.dj-beats > *')) {
      const box = part.getBoundingClientRect();
      const distance = Math.hypot(Math.max(0, Math.abs(wheel.x + wheel.width / 2 - box.x - box.width / 2) - box.width / 2),
        wheel.y + wheel.height / 2 - box.bottom);
      if (distance < wheel.width / 2) throw new Error('Corner control overlaps the wheel');
    }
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
    const shade = (shots.length + 1) * 14;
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
  for (const state of ['waiting', 'mixing', 'loading', 'end-lit', 'end-dark', 'phones', 'settings']) await capture(state, state);
  for (const theme of ['ice', 'magma', 'uv']) await capture('playing-' + theme, 'playing', theme);
  await capture('warning-2x', 'end-dark', 'acid', '.dj-deck[data-deck="a"] .dj-wheel');
  await capture('steady-2x', 'end-lit', 'acid', '.dj-deck[data-deck="a"] .dj-wheel');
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
  await runLab(import.meta.url, { page: 'dj-lab.html', out: option('out') ?? undefined, width: WIDTH, height: HEIGHT, limitSeconds: 65, switches: ['force-color-profile=srgb'] }, drive);
}
