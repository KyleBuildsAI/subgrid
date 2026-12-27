import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { type Driver, normalClock, secondRow, until } from './driver.ts';
import { continuity, pictureRate, wrappedBeats } from './measure.ts';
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
  return `${expected}, ${before} to ${after} to ${moving} s, drift ${drift.toFixed(2)} s, sound output still for ${(lost * 1000).toFixed(0)} ms`;
}

async function tempo(driver: Driver, deck: string) {
  return until(deck + ' BPM', async () => Number(await driver.text(deck + ' .dj-readout .bpm-value span')), (bpm) => bpm > 0, 6000);
}

async function checkLoop(driver: Driver, bpm: number, speed: number) {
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
      const beats = wrappedBeats(previous, next, now - last, bpm, speed);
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

async function measure(driver: Driver, width: number, height: number) {
  driver.win.setSize(width, height);
  // Windows can add the borders it keeps for resizing, up to 16 pixels, although the window shows no frame.
  const page = await until(`${width}x${height}`, () => driver.read(() => ({ width: innerWidth, height: innerHeight })),
    (actual) => Math.abs(actual.width - width) <= 16 && Math.abs(actual.height - height) <= 16);
  const size = `${page.width}x${page.height}`;
  // The readout measures presented pictures, including any cap. Let the old rolling second expire.
  await pause(1250);
  const readings: number[] = [];
  const started = performance.now();
  let previous = [await driver.time(timeA), await driver.time(timeB)];
  for (let index = 1; index <= 5; index++) {
    await pause(Math.max(0, started + index * 1000 - performance.now()));
    const sample = await driver.read(() => ({
      fps: Number(document.querySelector('.readout-fps')?.textContent),
      playing: document.querySelectorAll('.dj-console .dj-deck .play.is-playing').length,
    }));
    assert.equal(sample.playing, 2, 'Both decks must be playing');
    const times = [await driver.time(timeA), await driver.time(timeB)];
    assert(times.every((time, deck) => time > previous[deck]), 'Deck clock stopped during picture measurement');
    previous = times;
    readings.push(sample.fps);
  }
  const seconds = (performance.now() - started) / 1000;
  const fps = pictureRate(readings);
  return `${fps.toFixed(1)} presented FPS over ${seconds.toFixed(2)} s [${readings.join(', ')}], both playing, ${await driver.capture('dj-' + size, size)}`;
}

export async function dj(driver: Driver) {
  await driver.step('DJ DECK to A', () => transfer(driver, true));
  await driver.step('Queue to B', async () => {
    // The queue owns these buttons. Never substitute the console's separate load dialog.
    const row = await driver.box(secondRow);
    driver.mouse('mouseMove', row);
    // The two buttons take the place of the track number while the mouse is over the row.
    const load = secondRow + ' .track-load[data-deck="b"]';
    await driver.visible(load);
    await driver.click(load);
    await driver.visible(deckB + '.is-loaded');
    assert.equal(await driver.text(deckB + ' .dj-title strong'), secondTitle);
    await driver.visible(deckB + ' .play:not(.is-playing)');
    return `${secondTitle} at ${await driver.time(timeB)} s`;
  });
  let natural = 0;
  await driver.step('Play B', async () => {
    await driver.click(deckB + ' .play');
    await driver.visible(deckB + ' .play.is-playing');
    natural = await tempo(driver, deckB);
    const position = await until('advancing B clock', () => driver.time(timeB), (seconds) => seconds >= 1.5);
    return `${position} s, ${natural} BPM`;
  });
  let synced = 0;
  await driver.step('Sync B to A', async () => {
    const master = await tempo(driver, deckA);
    const sync = deckB + ' button[title="Sync to the master deck"]';
    await driver.click(sync);
    await driver.visible(sync + '[aria-pressed="true"]');
    synced = await tempo(driver, deckB);
    assert([0.5, 1, 2].some((ratio) => Math.abs(master * ratio - synced) <= 0.2), `Mismatched BPM ${master} and ${synced}`);
    return `A ${master} BPM, B ${natural} to ${synced} BPM`;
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
  await driver.step('Loop 4', () => checkLoop(driver, synced, synced / natural));
  await driver.step('Scratch B', () => scratch(driver));
  await driver.step('Crossfader to B', async () => {
    assert.equal(await driver.text(picture), firstTitle);
    const box = await driver.box(fader);
    const end = { x: box.x + box.width / 2 - 1, y: box.y };
    driver.mouse('mouseMove', box);
    driver.mouse('mouseDown', box);
    driver.mouse('mouseMove', end, true);
    driver.mouse('mouseUp', end);
    const value = await until('crossfader at B', () => driver.attribute(fader, 'aria-valuenow'), (position) => Number(position) >= 0.98);
    await until('picture title follows B', () => driver.text(picture), (title) => title === secondTitle);
    return `${value}, ${firstTitle} to ${secondTitle}`;
  });
  await driver.step('Audio clock', () => driver.audioClock());
  for (const [width, height] of [[1280, 760], [1920, 1080]]) {
    await driver.step(`Picture ${width}x${height}`, () => measure(driver, width, height));
  }
  await driver.step('D exits to normal playback', () => transfer(driver, false));
}
