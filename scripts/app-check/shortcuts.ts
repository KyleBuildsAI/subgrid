import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { BrowserWindow } from 'electron';
import { NATIVE_SCENES } from '../../src/viz/scene-info.ts';
import { type Driver, normalClock, secondRow, until } from './driver.ts';
import { secondTitle } from './songs.ts';

const name = '.preset-name';
const deckA = '.dj-console [data-deck="a"].dj-deck';
const deckB = '.dj-console [data-deck="b"].dj-deck';
const timeA = deckA + ' .dj-clock span:first-child';
const timeB = deckB + ' .dj-clock span:first-child';

function arrow(win: BrowserWindow, keyCode: 'Right' | 'Left', shift = false) {
  const modifiers: Electron.InputEvent['modifiers'] = shift ? ['shift'] : [];
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

// Use the paused transport for exact deltas, unaffected by the render or audio clock.
async function arrows(driver: Driver, source = driver.win) {
  const time = await driver.time(normalClock);
  const before = await driver.text(name);
  assert(before);
  arrow(source, 'Right');
  const next = await until('next visual', () => driver.text(name), (shown) => !!shown && shown !== before, 8000);
  assert.equal(await driver.time(normalClock), time);
  arrow(source, 'Left');
  await until('previous visual', () => driver.text(name), (shown) => shown === before, 8000);
  assert.equal(await driver.time(normalClock), time);
  for (const [key, expected] of [['Right', time + 5], ['Left', time]] as const) {
    arrow(source, key, true);
    await until('seek to ' + expected, () => driver.time(normalClock), (actual) => Math.abs(actual - expected) < 0.001);
    assert.equal(await driver.text(name), before);
  }
  return before + ' to ' + next + ' and back, ' + time + ' to ' + (time + 5) + ' s and back';
}

async function edit(driver: Driver) {
  const time = await driver.time(normalClock);
  const before = await driver.text(name);
  driver.key('p');
  await driver.visible('.pp-input');
  driver.key('i');
  driver.key('c');
  const selection = () => driver.read(() => {
    const input = document.querySelector<HTMLInputElement>('.pp-input')!;
    return [input.value, input.selectionStart, input.selectionEnd].join(',');
  });
  await until('typed search', selection, (value) => value === 'ic,2,2');
  for (const [key, shift, expected] of [
    ['Left', false, 'ic,1,1'], ['Right', false, 'ic,2,2'],
    ['Left', true, 'ic,1,2'], ['Right', true, 'ic,2,2'],
  ] as const) {
    arrow(driver.win, key, shift);
    await until('search selection ' + expected, selection, (value) => value === expected);
    assert.equal(await driver.time(normalClock), time);
    assert.equal(await driver.text(name), before);
  }
  driver.key('Escape');
  await driver.visible('.pp-input', false);
  await driver.click('.topbar button', '^COLOR$');
  const slider = 'input[aria-label="Visual sync offset"]';
  await driver.visible(slider);
  await driver.click(slider);
  const offset = () => driver.read((selector) => document.querySelector<HTMLInputElement>(selector)!.valueAsNumber, slider);
  const start = await until('focused slider at midpoint', offset, (v) => v > 0 && v < 400);
  for (const shift of [false, true]) {
    for (const [key, target] of [['Right', start + 5], ['Left', start]] as const) {
      arrow(driver.win, key, shift);
      await until('sync ' + target + ' ms', offset, (v) => v === target);
      assert.equal(await driver.time(normalClock), time);
      assert.equal(await driver.text(name), before);
    }
  }
  await driver.click('button[title="Back to 0 ms"]');
  await driver.click('.queue-head');
  return 'search caret and selection, sync slider +/-5 ms, picture and song position unchanged';
}

async function filters(driver: Driver) {
  await until('first song analysis', () => driver.text('.sections .bpm-value'), (text) => Number.parseFloat(text) > 0, 30000);
  const button = '[aria-label="Mix"] button';
  const selected = button + '[aria-pressed="true"]';
  assert.equal(await driver.attribute('button[title^="Change visuals with the music"]', 'aria-pressed'), 'true');
  await driver.click('.topbar button', '^VISUALS$');
  await driver.visible(selected);
  assert.equal(await driver.text(selected), 'All');
  const result: string[] = [];
  for (const mode of ['Fast', 'Calm', 'All']) {
    await driver.click(button, '^' + mode + '$');
    await until(mode, () => driver.text(selected), (text) => text === mode);
    const cue = await until('warm ' + mode, () => driver.text('.next-name:not(.is-dim)'), (text) => {
      const scene = NATIVE_SCENES.find((entry) => entry.name === text);
      return !!scene && (mode === 'All' || (mode === 'Fast' ? scene.energy >= 0.78 : scene.energy <= 0.45));
    }, 12000);
    result.push(mode + ' ' + cue);
  }
  await driver.click('.topbar button', '^VISUALS$');
  return 'AUTO on, All by default, ready cues ' + result.join(', ');
}

async function catalogue(driver: Driver) {
  const time = await driver.time(normalClock);
  const scenes = NATIVE_SCENES.length;
  driver.key('p');
  await driver.visible('.pp-input');
  assert.equal(Number(await driver.text('.pp-totals b')), scenes);
  for (const [filter, count] of [
    ['Fast', NATIVE_SCENES.filter(scene => scene.energy >= 0.78).length],
    ['Calm', NATIVE_SCENES.filter(scene => scene.energy <= 0.45).length],
    ['All', scenes],
  ] as const) {
    await driver.click('.pp-chip', '^' + filter);
    await until(filter + ' results', () => driver.text('.pp-count'), text => Number.parseInt(text) === count);
  }
  await driver.capture('scenes');
  // Every individual digit is a valid result, but must not filter out the longer number.
  await driver.click('.pp-input');
  for (const digit of String(scenes)) driver.key(digit);
  const expected = NATIVE_SCENES[scenes - 1].name;
  await until('last result', () => driver.text('.pp-count'), text => Number.parseInt(text) === 1);
  driver.key('Enter');
  await driver.visible('.pp-input', false);
  await until('last scene', () => driver.text(name), text => text === expected, 12000);
  assert.equal(await driver.time(normalClock), time);
  driver.key('1');
  await until('first scene', () => driver.text(name), text => text === NATIVE_SCENES[0].name, 12000);
  return 'Fast, Calm and All, selected ' + scenes + ' ' + expected + ', back to scene 1, transport unchanged';
}

async function cleanOutput(driver: Driver) {
  const button = 'button[title^="Open a clean visuals"]';
  await driver.click(button);
  await until('linked clean output', () => driver.attribute(button, 'class'), (text) => !!text?.includes('is-on'), 12000);
  const output = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('view=output'));
  assert(output && !output.isFocused());
  const debuggerApi = output.webContents.debugger;
  debuggerApi.attach();
  await debuggerApi.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  try {
    // The MessagePort can arrive before Electron can route real keyboard events.
    await until('visible output with emulated input focus', async () => output.isVisible()
      && await output.webContents.executeJavaScript('document.hasFocus()'), Boolean);
    const keys = await arrows(driver, output);
    const [width, height] = driver.win.getSize();
    const initial = output.webContents.getZoomFactor();
    driver.win.setSize(1024, 640);
    try {
      await until('scaled laptop mixer', async () => driver.win.webContents.getZoomFactor(), value => value < 1);
      await pause(200);
      assert.equal(output.webContents.getZoomFactor(), initial, 'Resizing the mixer must leave the projector unchanged');
    } finally {
      driver.win.setSize(width, height);
    }
    return keys + ', independent display scales';
  } finally {
    debuggerApi.detach();
    output.close();
    await until('output disconnected', () => driver.attribute(button, 'class'), (text) => !!text && !text.includes('is-on'));
  }
}

async function djKeys(driver: Driver) {
  driver.key('d');
  await driver.visible(deckA + '.is-loaded');
  await driver.visible(deckA + ' .play:not(.is-playing)');
  const moves: string[] = [];
  const row = await driver.box(secondRow);
  driver.mouse('mouseMove', row);
  const load = secondRow + ' .track-load[data-deck="b"]';
  await driver.visible(load);
  await driver.click(load);
  await driver.visible(deckB + '.is-loaded[aria-busy="false"]');
  for (const [deck, clock, other] of [[deckA, timeA, timeB], [deckB, timeB, timeA]]) {
    const side = deck === deckA ? -1 : 1;
    const fader = '.dj-console [aria-label="Crossfader"]';
    const box = await driver.box(fader);
    const end = { x: box.x + side * (box.width / 2 - 1), y: box.y };
    driver.mouse('mouseMove', box);
    driver.mouse('mouseDown', box);
    driver.mouse('mouseMove', end, true);
    driver.mouse('mouseUp', end);
    await until('crossfade', () => driver.attribute(fader, 'aria-valuenow'), (v) => Number(v) * side >= 0.98);
    const paused = await driver.time(clock);
    await driver.click(deck + ' .play');
    await driver.visible(deck + ' .play.is-playing');
    await until('playing deck', () => driver.time(clock), (t) => t > paused + 0.5);
    if (deck === deckB) await until('B leads the picture', () => driver.text('.np.is-visible .np-title'), (v) => v === secondTitle);
    const otherPosition = await driver.time(other);
    const original = await driver.text(name);
    for (const [key, shifted, delta] of [['Right', false, 0], ['Left', false, 0], ['Right', true, 5], ['Left', true, -5]] as const) {
      const rate = 1 + Number.parseFloat(await driver.text(deck + ' .dj-rate span:last-child')) / 100;
      // A newly started or busy deck can still display a stale tenth.
      const previous = await driver.time(clock);
      const start = await until('moving clock', () => driver.time(clock), (t) => t > previous + 0.1);
      const at = performance.now();
      arrow(driver.win, key, shifted);
      if (shifted) {
        await until('deck seek', () => driver.time(clock), (v) => Math.abs(v - start) > 3);
        assert.equal(await driver.text(name), original);
      } else {
        await until('DJ picture ' + key, () => driver.text(name), (v) => (v === original) === (key === 'Left'));
      }
      const end = await driver.time(clock);
      const elapsed = (performance.now() - at) / 1000;
      const moved = end - start - rate * elapsed;
      assert(Math.abs(moved - delta) < 0.35, deck + ' expected ' + delta + ' s, measured ' + moved + ' from ' + start + ' to ' + end + ' in ' + elapsed + ' s');
      if (shifted) moves.push((deck === deckA ? 'A ' : 'B ') + moved.toFixed(2) + ' s');
      assert.equal(await driver.time(other), otherPosition);
    }
    await driver.click(deck + ' .play');
    await driver.visible(deck + ' .play:not(.is-playing)');
    await pause(150);
  }
  return 'Visual history, seeks corrected for playback ' + moves.join(', ') + ', other deck unchanged';
}

export async function shortcuts(driver: Driver) {
  // STAGE should exercise the actual renderer without covering a desktop display.
  driver.win.setFullScreen = () => {};
  await driver.click('.sections .play');
  await driver.visible('.sections .play:not(.is-playing)');
  await driver.step('Fresh AUTO filters', () => filters(driver));
  await driver.step('Regular arrows', () => arrows(driver));
  await driver.step('Search and sync arrows', () => edit(driver));
  await driver.step('Stage arrows', async () => {
    driver.key('f');
    await driver.visible('.app.is-stage');
    const result = await arrows(driver);
    driver.key('Escape');
    await driver.visible('.app:not(.is-stage)');
    return result;
  });
  await driver.step('Output arrows', () => cleanOutput(driver));
  driver.key('a');
  await driver.visible('button[title^="Change visuals with the music"][aria-pressed="false"]');
  await driver.step('3D scene browser', () => catalogue(driver));
  await driver.step('Leading DJ arrows', () => djKeys(driver));
}
