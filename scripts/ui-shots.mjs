// node scripts/ui-shots.mjs. The lab has no audio, GPU stage or preset folder.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runLab } from './lab/run-lab.mjs';

// One deck at its design width, with room for the full menu.
const WIDTH = 1600;
const HEIGHT = 912;

/** Runs in the lab, after the real controls have mounted. */
export async function inspectExample(name) {
  const lab = window.__lab;
  document.documentElement.dataset.capture = 'true';
  lab.example(name);
  await document.fonts.ready;
  // The panel's opening movement lasts 110 ms. Wait for the resulting paint, too.
  await new Promise((resolve) => setTimeout(resolve, 150));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const r = lab.refs;
  const on = (el) => el.classList.contains('is-on');
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const pips = Array.from(r.nextPips.children);
  const label = r.stage.querySelector('.visual-name');
  const choice = (group) => r.visualsPanel.querySelector('[aria-label="' + group + '"] .is-on')?.textContent;
  return {
    name, place: r.presetIndex.textContent, current: r.presetName.textContent, next: r.nextName.textContent,
    dim: r.nextName.classList.contains('is-dim'), auto: on(r.autoButton), locked: on(r.lockButton),
    pace: r.paceButton.textContent, paceLit: on(r.paceButton), menuPace: choice('Pace'), mix: choice('Mix'),
    notchPx: r.nextWell.parentElement.getBoundingClientRect().width,
    pipPx: pips[0].getBoundingClientRect().width,
    lit: visible(r.nextPips) ? pips.filter(on).length : null,
    clipped: r.nextName.scrollWidth > r.nextName.clientWidth,
    dots: r.hud.el.querySelectorAll('.scene-dots i').length,
    scenes: lab.entries.filter((entry) => entry.family === 'scene').length,
    list: lab.panel.isOpen, menu: visible(r.visualsPanel),
    groups: [...lab.panel.el.querySelectorAll('.pp-row.is-head:not([hidden]) .pp-name')].map((row) => row.textContent),
    failure: lab.panel.el.querySelector('.pp-row.is-failed.is-highlight:not([hidden]) .pp-reason')?.textContent,
    label: visible(label) && Number(getComputedStyle(label).opacity) > 0 ? label.textContent : null,
  };
}

/** Catch missing states before judging the pictures. Dimensions are CSS pixels at 1x. */
export function checkExample(view) {
  const check = (passed, reason) => {
    if (!passed) throw new Error(view.name + ': ' + reason);
  };
  check(view.dots === view.scenes + 1, 'wrong LED count');
  check(view.paceLit === view.auto && view.pace === view.menuPace?.toUpperCase(), 'pace disagrees with the menu');
  if (view.name === 'stage') return check(view.label === view.current, 'missing manual label');
  check(view.notchPx > 0 && view.notchPx <= 420, 'notch width ' + view.notchPx);
  check(view.auto === (view.name !== 'off') && view.locked === (view.name === 'locked'), 'AUTO or LOCK');
  const expected = view.name === 'scene' ? 8 : view.name === 'warming' ? 1 : 5;
  check(view.lit === (view.auto && !view.locked ? expected : null), 'pip count ' + view.lit);
  if (view.lit !== null) check(view.pipPx === 5, 'pip width ' + view.pipPx);
  check(view.dim === ['empty', 'warming'].includes(view.name), 'unexpected cue brightness');
  check(view.menu === view.name.startsWith('menu-'), 'VISUALS menu visibility');
  check(view.list === (view.name === 'list' || view.name === 'failed'), 'visual list visibility');
  if (view.name === 'long') check(view.clipped, 'long name did not reach the ellipsis');
  if (view.name === 'list') check(view.groups[0] === '3D SCENES' && view.groups[1] === 'SUBGRID', 'missing scene or built-in group');
  if (view.name === 'failed') check(view.failure, 'missing failure reason');
}

async function drive({ evaluate, save, saveJson, out }) {
  // Unlike canvas labs this one needs the composited page, including native text and CSS.
  const { BrowserWindow } = createRequire(import.meta.url)('electron');
  const page = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/ui-lab.html'));
  if (!page) throw new Error('The hidden interface lab did not open.');
  const examples = await evaluate('window.__lab.examples');
  const results = [];
  for (const name of examples) {
    console.log('[ui] capturing ' + name);
    try {
      const view = await evaluate('/* ' + name + ' */ (' + inspectExample.toString() + ')(' + JSON.stringify(name) + ')');
      const picture = await page.webContents.capturePage(undefined, { stayHidden: true });
      if (picture.isEmpty()) throw new Error('empty screenshot');
      await save(name + '.png', picture.toDataURL());
      results.push(view);
      checkExample(view);
      console.log('[ui] ' + JSON.stringify(view));
    } catch (error) {
      throw new Error(name + ': ' + error.message, { cause: error });
    }
  }
  console.log('[ui] saved ' + results.length + ' pictures in ' + out);
  await saveJson('measurements.json', results);
}

if (process.argv.slice(1).some((argument) => path.resolve(argument) === fileURLToPath(import.meta.url))) {
  await runLab(import.meta.url, { page: 'ui-lab.html', width: WIDTH, height: HEIGHT, limitSeconds: 45 }, drive);
}
