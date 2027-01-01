import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { type Driver, firstRow, normalClock, secondRow, until } from './driver.ts';
import { clock, continuity, pictureRate, wrappedBeats } from './measure.ts';
import { firstTitle, secondTitle } from './songs.ts';

const deckA = '.dj-console [data-deck="a"].dj-deck';
const deckB = '.dj-console [data-deck="b"].dj-deck';
const timeA = deckA + ' .dj-clock span:first-child';
const timeB = deckB + ' .dj-clock span:first-child';
const fader = '.dj-console [aria-label="Crossfader"]';
const picture = '.np.is-visible .np-title';

async function transfer(driver: Driver, entering: boolean) {
  const from = entering ? normalClock : timeB;
  const to = entering ? timeA : normalClock;
  const expected = entering ? firstTitle : secondTitle;
  await driver.visible(entering ? '.sections .play.is-playing' : deckB + ' .play.is-playing');
  const silence = await driver.watchSound();
  const before = await driver.time(from);
  const start = performance.now();
  if (entering) await driver.click('button', '^DJ DECK$');
  else driver.key('d');
  await driver.visible('.app.is-dj .dj-console', entering);
  await driver.visible(entering ? deckA + '.is-loaded .play.is-playing' : '.app:not(.is-dj) .sections .play.is-playing');
  const after = await driver.time(to);
  const drift = continuity(before, after, performance.now() - start);
  assert.equal(await driver.text(picture), expected);
  assert.equal(await driver.text(entering ? deckA + ' .dj-title strong' : '.track.is-active .track-title'), expected);
  const moving = await until('continued playback', () => driver.time(to), (seconds) => seconds >= after + 0.3);
  const lost = await silence();
  assert(lost < 0.1, `The sound output stood still for ${lost.toFixed(3)} s`);
  return `${expected}, ${before} to ${after} to ${moving} s, drift ${drift.toFixed(2)} s, audio clock lag ${(lost * 1000).toFixed(0)} ms`;
}

async function tempo(driver: Driver, deck: string) {
  return until(deck + ' BPM', async () => Number(await driver.text(deck + ' .dj-readout .bpm-value span')), (bpm) => bpm > 0, 6000);
}

/** How fast the deck runs against its own tempo. SMART can change it before PLAY. */
async function speed(driver: Driver, deck: string) {
  return 1 + Number.parseFloat(await driver.text(deck + ' .dj-rate span:last-child')) / 100;
}

async function drag(driver: Driver, from: { x: number; y: number }, to: { x: number; y: number }) {
  driver.mouse('mouseMove', from);
  driver.mouse('mouseDown', from);
  driver.mouse('mouseMove', to, true);
  driver.mouse('mouseUp', to);
}

async function checkLoop(driver: Driver, bpm: number, rate: number) {
  const loop = deckB + ' button[title^="Start a beat loop"]';
  assert.equal(await driver.text(loop), '4');
  await driver.click(loop);
  await driver.visible(loop + '[aria-pressed="true"]');
  let previous = await driver.time(timeB);
  let last = performance.now();
  const end = last + 5500;
  while (performance.now() < end) {
    await pause(45);
    const next = await driver.time(timeB);
    const now = performance.now();
    if (next < previous - 0.5) {
      const beats = wrappedBeats(previous, next, now - last, bpm, rate);
      assert(Math.abs(beats - 4) < 0.45, `Expected four beats, measured ${beats.toFixed(2)}`);
      await driver.click(loop);
      await driver.visible(loop + '[aria-pressed="false"]');
      return `${previous} to ${next} s, ${beats.toFixed(2)} beats`;
    }
    previous = next;
    last = now;
  }
  throw new Error('No loop wrap on deck B');
}

async function scratch(driver: Driver) {
  const wheel = deckB + ' .dj-wheel';
  const box = await driver.box(wheel);
  // Stay inside the scratch surface. A half turn backwards should take 0.9 s off the clock.
  const point = (angle: number) => ({
    x: box.x + box.width * 0.32 * Math.cos(angle),
    y: box.y - box.width * 0.32 * Math.sin(angle),
  });
  const start = await until('room for scratch', () => driver.time(timeB), (seconds) => seconds > 1.5);
  driver.mouse('mouseMove', point(0));
  driver.mouse('mouseDown', point(0));
  let position = start;
  try {
    await driver.visible(wheel + '.is-scratching');
    for (let index = 1; index <= 12; index++) {
      driver.mouse('mouseMove', point(index * Math.PI / 12), true);
      await pause(18);
    }
    position = await until('backward scratch', () => driver.time(timeB), (seconds) => seconds < start - 0.5);
  } finally {
    driver.mouse('mouseUp', point(Math.PI));
  }
  await driver.visible(wheel + '.is-scratching', false);
  const released = await until('platter moving again', () => driver.time(timeB), (seconds) => seconds > position + 0.3);
  return `${start} to ${position} s, released at ${released} s`;
}

/** The display in the middle and the lip must not grab the record. */
async function gentleWheel(driver: Driver) {
  const wheel = deckB + ' .dj-wheel';
  const box = await driver.box(wheel);
  const readings: string[] = [];
  for (const [name, share] of [['centre', 0.12], ['lip', 0.44]] as const) {
    const point = (angle: number) => ({ x: box.x + box.width * share * Math.cos(angle), y: box.y - box.width * share * Math.sin(angle) });
    const before = await driver.time(timeB);
    driver.mouse('mouseMove', point(0));
    driver.mouse('mouseDown', point(0));
    try {
      for (let index = 1; index <= 20; index++) {
        driver.mouse('mouseMove', point(index * Math.PI / 24), true);
        await pause(20);
        assert.equal(await driver.read((query) => document.querySelector(query)!.classList.contains('is-scratching'), wheel), false, name + ' scratched');
      }
    } finally {
      driver.mouse('mouseUp', point(20 * Math.PI / 24));
    }
    const after = await until('song running on after the ' + name, () => driver.time(timeB), (seconds) => seconds > before);
    readings.push(`${name} ${before} to ${after} s`);
  }
  return readings.join(', ');
}

async function effectKnob(driver: Driver) {
  const readings: string[] = [];
  for (const effect of ['echo', 'reverb', 'flanger', 'roll', 'color']) {
    const group = effect === 'color' ? '.dj-mixer [data-channel="b"] .dj-eq' : deckB;
    const knob = group + ` [aria-label="Deck B ${effect}"]`;
    const box = await driver.box(knob);
    await drag(driver, box, { x: box.x, y: box.y - 60 });
    const turned = await until(effect + ' turned up', () => driver.attribute(knob, 'aria-valuetext'), (text) => !!text && text !== 'OFF');
    readings.push(effect + ' ' + turned);
    await driver.click(knob);
    driver.win.webContents.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 2 });
    driver.win.webContents.sendInputEvent({ type: 'mouseUp', x: box.x, y: box.y, button: 'left', clickCount: 2 });
    await until(effect + ' off', () => driver.attribute(knob, 'aria-valuetext'), (text) => text === 'OFF');
  }
  return readings.join(', ');
}

async function oneButtonMix(driver: Driver) {
  const status = '.dj-mix-status';
  const mix = '.dj-mix-button';
  await driver.click(deckB + ' .play');
  await driver.visible(deckB + ' .play:not(.is-playing)');
  for (let press = 0; press < 2; press++) await driver.click('.dj-mix-length button', '^Halve');
  assert.equal(await driver.text('.dj-mix-length .pill-well'), '4 BARS');
  await driver.click(mix);
  const waiting = await until('count to the next line', () => driver.text(status), (text) => text.startsWith('STARTS IN'));
  const mixing = await until('mix running', () => driver.text(status), (text) => /BARS? LEFT/.test(text), 9000);
  await driver.visible(deckB + ' .play.is-playing');
  const start = Number(await driver.attribute(fader, 'aria-valuenow'));
  assert(start < -0.9, 'The new song must come in from silence');
  const bpm = [await tempo(driver, deckA), await tempo(driver, deckB)];
  assert(Math.abs(bpm[0] - bpm[1]) <= 0.2, `Mismatched BPM ${bpm.join(' and ')}`);
  const shot = await driver.capture('dj-mixing');
  await until('mix finished', () => driver.text(status), (text) => text === 'READY', 12000);
  await driver.visible(deckA + ' .play:not(.is-playing)');
  await driver.visible(deckB + ' .play.is-playing');
  assert(Number(await driver.attribute(fader, 'aria-valuenow')) >= 0.98, 'Crossfader must end at B');
  const rate = await speed(driver, deckB);
  assert(Math.abs(rate - 1) < 0.0005, `B must end at its own tempo, not at ${rate}`);
  await until('picture title follows B', () => driver.text(picture), (title) => title === secondTitle);
  return `${waiting}, ${mixing}, both at ${bpm[0]} BPM, B left at its own ${await tempo(driver, deckB)} BPM, ${shot}`;
}

async function settingsSection(driver: Driver) {
  await driver.click('button', '^Settings$');
  await driver.visible('.settings-panel .dj-settings');
  const expected = ['filter', 'space', 'echo', 'crush', 'noise', 'sweep'];
  await driver.visible('.dj-color select');
  const options = await driver.read(() => [...document.querySelectorAll<HTMLOptionElement>('.dj-color select option')].map((o) => o.text));
  assert.deepEqual(options, expected);
  for (const index of [1, 2, 3, 4, 5, 0]) {
    const shown = await driver.read((index) => {
      const controls = ['.dj-color', '.dj-settings'].map((selector) =>
        document.querySelector<HTMLSelectElement>(selector + ' select[aria-label="Color FX"]')!);
      const control = controls[index % 2];
      control.selectedIndex = index;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return controls.map((item) => item.value);
    }, index);
    assert.deepEqual(shown, [expected[index], expected[index]]);
  }
  await pause(400);
  const shot = await driver.capture('dj-settings');
  await driver.click('button', '^Settings$');
  await driver.visible('.settings-panel .dj-settings', false);
  return shot + ', all six COLOR FX synchronized';
}

async function measure(driver: Driver, width: number, height: number) {
  driver.win.setSize(width, height);
  // Windows can add the borders it keeps for resizing, up to 16 pixels, although the window shows no frame.
  const page = await until(`${width}x${height}`, () => driver.read(() => ({ width: innerWidth, height: innerHeight })),
    (actual) => Math.abs(actual.width - width) <= 16 && Math.abs(actual.height - height) <= 16);
  const size = `${page.width}x${page.height}`;
  // The readout measures presented pictures, including any cap. Let the old rolling second expire.
  await pause(1250);
  const readings: number[] = [];
  // Measure both clocks and FPS in one renderer sample. Staggered IPC reads can
  // straddle a resize or a long frame and make a subsequent scheduled read overlap.
  const read = () => driver.read((a, b) => ({
    at: performance.now(),
    fps: Number(document.querySelector('.readout-fps')?.textContent),
    playing: document.querySelectorAll('.dj-console .dj-deck .play.is-playing').length,
    times: [a, b].map((query) => document.querySelector(query)?.textContent?.trim() ?? ''),
  }), timeA, timeB);
  const started = performance.now();
  let previous = await read();
  for (let index = 1; index <= 5; index++) {
    await pause(1000);
    const sample = await read();
    assert.equal(sample.playing, 2, 'Both decks must be playing');
    const elapsed = sample.at - previous.at;
    assert(sample.times.every((time, deck) => clock(time) > clock(previous.times[deck])),
      'Deck clock stopped in ' + elapsed.toFixed(0) + ' ms ' + previous.times.join('/') + ' -> ' + sample.times.join('/'));
    previous = sample;
    readings.push(sample.fps);
  }
  const seconds = (performance.now() - started) / 1000;
  const fps = pictureRate(readings);
  return `${fps.toFixed(1)} presented FPS over ${seconds.toFixed(2)} s [${readings.join(', ')}], both playing, ${await driver.capture('dj-' + size, size)}`;
}

export async function dj(driver: Driver) {
  await driver.step('Next track and single-click return', async () => {
    const timings: number[] = [];
    for (const [selector, expected] of [
      ['button[title^="Next track"]', secondTitle],
      [firstRow + ' .track-title', firstTitle],
    ]) {
      const start = performance.now();
      await driver.click(selector);
      await until('loaded ' + expected, () => driver.text('.track.is-active .track-title'), title => title === expected);
      await driver.visible('.sections .play.is-playing');
      await until('now playing ' + expected, () => driver.text(picture), title => title === expected);
      timings.push(Math.round(performance.now() - start));
      const from = await driver.time(normalClock);
      await until('clock advancing for ' + expected, () => driver.time(normalClock), seconds => seconds >= from + 0.3);
      assert.equal(await driver.text('.track.is-active .track-title'), expected);
    }
    return 'Next and return both playing, UI confirmed in ' + timings.join(' and ') + ' ms';
  });

  await driver.step('DJ DECK to A', () => transfer(driver, true));
  await driver.step('Queue to B', async () => {
    // The queue owns these buttons. Never substitute the console's separate load dialog.
    const row = await driver.box(secondRow);
    driver.mouse('mouseMove', row);
    // The two buttons take the place of the track number while the mouse is over the row.
    const load = secondRow + ' .track-load[data-deck="b"]';
    await driver.visible(load);
    await driver.read((query) => {
      const deck = document.querySelector<HTMLElement>(query)!;
      new MutationObserver(() => {
        if (deck.ariaBusy === 'true') deck.dataset.sign = deck.querySelector('.dj-title')!.textContent!;
      }).observe(deck, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy'] });
    }, deckB);
    await driver.click(load);
    await driver.visible(deckB + '.is-loaded');
    await driver.visible(deckB + '[aria-busy="false"]');
    const sign = await driver.attribute(deckB, 'data-sign');
    assert.equal(sign, secondTitle + 'LOADING');
    assert.equal(await driver.text(deckB + ' .dj-title strong'), secondTitle);
    await driver.visible(deckB + ' .play:not(.is-playing)');
    return `sign "${sign}", then ${secondTitle} at ${await driver.time(timeB)} s`;
  });
  await driver.step('Play B', async () => {
    await driver.click(deckB + ' .play');
    await driver.visible(deckB + ' .play.is-playing');
    const position = await until('advancing B clock', () => driver.time(timeB), (seconds) => seconds >= 1.5);
    return `${position} s`;
  });
  let synced = 0;
  await driver.step('SMART syncs B to A', async () => {
    const master = await tempo(driver, deckA);
    await driver.visible(deckB + ' button[title="Sync to the master deck"][aria-pressed="true"]');
    synced = await tempo(driver, deckB);
    assert([0.5, 1, 2].some((ratio) => Math.abs(master * ratio - synced) <= 0.2), `Mismatched BPM ${master} and ${synced}`);
    return `A ${master} BPM, B ${synced} BPM at ${await speed(driver, deckB)} of its own tempo`;
  });
  const pad = deckB + ' [aria-label="Hot cue A"]';
  let cue = 0;
  await driver.step('Set hot cue', async () => {
    assert.equal(await driver.attribute(pad, 'aria-pressed'), 'false');
    cue = await driver.time(timeB);
    await driver.click(pad);
    await driver.visible(pad + '[aria-pressed="true"]');
    return `pad A lit at ${cue} s on B`;
  });
  await driver.step('Jump to hot cue', async () => {
    const before = await until('move past cue', () => driver.time(timeB), (seconds) => seconds >= cue + 1.1);
    await driver.click(pad);
    const after = await until('return to cue', () => driver.time(timeB), (seconds) => Math.abs(seconds - cue) <= 0.4);
    return `${before} to ${after} s`;
  });
  await driver.step('Loop 4', async () => checkLoop(driver, synced, await speed(driver, deckB)));
  await driver.step('Scratch B', () => scratch(driver));
  await driver.step('Lip and centre', () => gentleWheel(driver));
  await driver.step('Effect knobs', () => effectKnob(driver));
  await driver.step('MIX', () => oneButtonMix(driver));
  await driver.step('Play A again', async () => {
    await driver.click(deckA + ' .play');
    await driver.visible(deckA + ' .play.is-playing');
    const own = await tempo(driver, deckB);
    const bpm = await until('A in time with B', () => tempo(driver, deckA), (value) => Math.abs(value - own) <= 0.2);
    return `A at ${await driver.time(timeA)} s, ${bpm} BPM`;
  });
  await driver.step('Crossfader to A and back', async () => {
    const moves: string[] = [];
    for (const [side, title] of [[-1, firstTitle], [1, secondTitle]] as const) {
      const box = await driver.box(fader);
      const end = box.width / 2 - 1;
      await drag(driver, { x: box.x - side * end, y: box.y }, { x: box.x + side * end, y: box.y });
      const value = await until('crossfader moved', () => driver.attribute(fader, 'aria-valuenow'), (position) => Number(position) * side >= 0.98);
      await until('picture title follows', () => driver.text(picture), (shown) => shown === title);
      const deck = side < 0 ? deckA : deckB;
      await until('the song at its own tempo', () => speed(driver, deck), (rate) => Math.abs(rate - 1) < 0.0005);
      moves.push(`${value} ${title} at its own ${await tempo(driver, deck)} BPM`);
    }
    return moves.join(', ');
  });
  await driver.step('DJ settings', () => settingsSection(driver));
  await driver.step('Audio clock', () => driver.audioClock());
  await driver.step('Laptop work area', async () => {
    driver.win.setSize(1024, 640);
    await until('compact window', async () => driver.win.getSize(), ([w, h]) => w <= 1040 && h <= 656);
    const layout = await until('both play buttons and the crossfader in reach', () => driver.read((targets) => {
      const reached = targets.every(selector => {
        const element = document.querySelector(selector);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && element.contains(hit);
      });
      return { width: innerWidth, height: innerHeight, reached };
    }, [deckA + ' .play.is-playing', deckB + ' .play.is-playing', fader, '.topbar .win-btn.is-close']),
    value => value.reached && value.width >= 1279 && value.height >= 759);
    // Wait until the compositor replaces the pre-zoom picture after a resize.
    await driver.read(() => new Promise<boolean>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    }));
    assert.equal(driver.win.webContents.getZoomMode(), 'isolated');
    assert(driver.win.webContents.getZoomFactor() < 1);
    return `${layout.width}x${layout.height} logical pixels, ${await driver.capture('dj-laptop')}`;
  });
  for (const [width, height] of [[1280, 760], [1920, 1080]]) {
    await driver.step(`Picture ${width}x${height}`, () => measure(driver, width, height));
  }
  assert.equal(driver.win.webContents.getZoomFactor(), 1, 'Restore normal scaling when the window grows');
  await driver.step('D exits to normal playback', () => transfer(driver, false));
}
