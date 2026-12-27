import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Driver, firstRow, normalClock, secondRow, until } from './driver.ts';
import { clock, ratingRows } from './measure.ts';
import { firstSong, firstTitle, secondSong } from './songs.ts';

const rate = '#settings [aria-label="RATE SONGS"]';
const artists = '#settings [aria-label="ARTIST NAMES"]';

async function menu(driver: Driver, open: boolean) {
  await driver.visible('#settings', open);
  assert.equal(await driver.attribute('.gear', 'aria-expanded'), String(open));
}

async function switches(driver: Driver, ratingsOn: boolean, artistsOn: boolean) {
  for (const [selector, on] of [[rate, ratingsOn], [artists, artistsOn]] as const) {
    await until(selector + ' checked=' + on, () => driver.attribute(selector, 'aria-checked'), (state) => state === String(on));
  }
  await until('five stars per enabled track', () => driver.read(() => document.querySelectorAll('.track .rating-star').length), (count) => count === (ratingsOn ? 10 : 0));
  await driver.visible('.np.is-visible .np-title');
  assert.equal(await driver.text('.np-title'), firstTitle);
  const queue = await driver.read(() => Array.from(document.querySelectorAll('.track-artist'), (item) => item.textContent));
  assert.deepEqual(queue, artistsOn ? ['North Relay', 'South Relay'] : []);
  if (!artistsOn) assert.doesNotMatch(await driver.text('.queue-list'), /North Relay|South Relay/);
  assert.equal((await driver.text('.np')).includes('North Relay'), artistsOn, 'Picture artist');
  return `stars ${ratingsOn ? 10 : 0}, queue artists ${queue.length}, picture ${await driver.text('.np-title')} ${await driver.text('.np-meta')}`;
}

async function tabTo(driver: Driver, selector: string) {
  driver.key('Tab');
  await until('Tab to ' + selector, () => driver.read((query) => document.activeElement?.matches(query), selector), Boolean);
}

async function visualSync(driver: Driver, restart: boolean) {
  await driver.step(restart ? 'VISUAL SYNC recall and reset' : 'VISUAL SYNC per output', async () => {
    const slider = '[aria-label="Visual sync offset"]';
    await driver.click('.topbar button', '^color$');
    await driver.visible(slider);
    const id = await driver.read(async () => {
      const outputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      const group = outputs.find((d) => d.deviceId === 'default')?.groupId;
      const physical = outputs.filter((d) => group && d.groupId === group && d.deviceId && !['default', 'communications'].includes(d.deviceId));
      return physical.length === 1 ? physical[0].deviceId : null;
    });
    assert(id, 'This check requires an identifiable default audio output');
    const displayed = (ms: number) => until(`VISUAL SYNC ${ms} ms`, () => driver.read((selector, value) => {
      const input = document.querySelector<HTMLInputElement>(selector);
      return input?.valueAsNumber === value && input.closest('label')?.querySelector('output')?.textContent === value + ' ms';
    }, slider, ms), Boolean);
    await displayed(restart ? -100 : 0);
    if (restart) await driver.click('.menu.is-open button', '^reset$');
    else {
      await driver.click(slider);
      driver.key('Home');
    }
    const expected = restart ? 0 : -100;
    await displayed(expected);
    const file = path.join(driver.out, 'profile', 'state.json');
    await until('physical output calibration on disk', async () => {
      const state = JSON.parse(await readFile(file, 'utf8'));
      return state.avOffsetMs === 0 && state.avOffsetsByDevice?.[id] === expected && Object.keys(state.avOffsetsByDevice).length === 1;
    }, Boolean);
    await driver.click('.queue-head');
    await driver.visible(slider, false);
    return restart ? 'restored -100 ms, reset to 0 ms on disk' : 'new output 0 ms, saved -100 ms by physical device ID';
  });
}

export async function settings(driver: Driver, restart: boolean) {
  await driver.step(restart ? 'Restored settings' : 'Mouse opens settings', async () => {
    await menu(driver, false);
    await driver.click('.gear');
    await menu(driver, true);
    return (await switches(driver, restart, !restart)) + ', ' + await driver.capture(restart ? 'restart' : 'defaults');
  });
  if (restart) return visualSync(driver, true);

  await driver.step('Update button', async () => {
    const locations = await driver.read(() => Array.from(document.querySelectorAll('.topbar button'))
      .filter((button) => button.textContent?.trim().toUpperCase() === 'CHECK FOR UPDATES')
      .map((button) => button.closest('#settings') ? 'menu' : 'bar'));
    assert.deepEqual(locations, ['menu']);
    await driver.visible('#settings .update');
    return `${await driver.text('.settings-version')}, one in menu, zero outside`;
  });
  await driver.step('Mouse switches', async () => {
    await driver.click(rate);
    await switches(driver, true, true);
    await driver.click(artists);
    return switches(driver, true, false);
  });
  await driver.step('Escape', async () => {
    driver.key('Escape');
    await menu(driver, false);
    return 'menu closed';
  });
  await driver.step('Keyboard switches', async () => {
    await driver.click('.gear');
    await menu(driver, true);
    await tabTo(driver, rate);
    driver.key(' ');
    await switches(driver, false, false);
    await tabTo(driver, artists);
    driver.key(' ');
    return switches(driver, false, true);
  });
  await driver.step('Outside click and disk save', async () => {
    await driver.click(rate);
    await driver.click(artists);
    const measured = await switches(driver, true, false);
    await driver.click('.queue-head');
    await menu(driver, false);
    const saved = path.join(driver.out, 'profile', 'state.json');
    await until('saved switches', async () => JSON.parse(await readFile(saved, 'utf8')), (state) => state.rateSongs === true && state.artistNames === false);
    return `menu closed, ${measured}, ${await driver.capture('hidden-artists')}`;
  });
  await visualSync(driver, false);
}

function star(row: string, count: number) {
  return `${row} .rating-star:nth-child(${count})`;
}

async function selected(driver: Driver, row: string, count: number) {
  await until(row + ' rated ' + count, () => driver.read((query) => {
    const stars = Array.from(document.querySelectorAll(query + ' .rating-star'));
    return stars.length === 5 ? stars.findIndex((button) => button.getAttribute('aria-pressed') === 'true') + 1 : -1;
  }, row), (actual) => actual === count);
}

async function note(driver: Driver) {
  await driver.click(firstRow + ' .rating-pencil');
  await driver.visible('.rating-note:focus');
  const before = await driver.time(normalClock);
  await driver.click('.rating-time');
  const value = () => driver.read(() => document.querySelector<HTMLInputElement>('.rating-note')?.value ?? '');
  const stamp = await until('time stamp', value, (text) => /^\d+:\d\d $/.test(text));
  const after = await driver.time(normalClock);
  assert(clock(stamp.trim()) >= Math.floor(before - 0.1) && clock(stamp.trim()) <= Math.floor(after + 0.15), `Stamp ${stamp} outside ${before} to ${after} s`);
  const shortcuts = () => driver.read(() => ({
    auto: document.querySelector('.rail-left .led')?.getAttribute('aria-pressed'),
    lock: document.querySelector('.rail-right .led')?.getAttribute('aria-pressed'),
    visual: document.querySelector('.preset-name')?.textContent,
    playing: !!document.querySelector('.sections .play.is-playing'),
    dj: !!document.querySelector('.app.is-dj'),
    editing: !!document.querySelector('.rating-note:focus'),
  }));
  const original = await shortcuts();
  assert(original.playing && original.editing && original.auto && original.lock);
  // Press each shortcut just once. A second Space could conceal an unintended pause.
  const words = 'a looped';
  for (const character of words) driver.key(character);
  driver.key('Left');
  const typed = await until('note and stamp', value, (text) => text === stamp + words);
  await until('playback while editing', () => driver.time(normalClock), (seconds) => seconds > after);
  assert.deepEqual(await shortcuts(), original);
  await driver.capture('typing');
  driver.key('Enter');
  await driver.visible('.rating-note', false);
  return typed;
}

export async function ratings(driver: Driver) {
  const file = path.join(driver.out, 'Songs', 'SUBGRID ratings.md');
  const read = () => readFile(file, 'utf8');
  await driver.step('Enable ratings', async () => {
    await driver.click('.gear');
    await menu(driver, true);
    await driver.click(rate);
    const result = await switches(driver, true, true);
    driver.key('Escape');
    await menu(driver, false);
    return result;
  });
  await driver.step('Mouse and keyboard stars', async () => {
    await driver.click(star(firstRow, 4));
    await selected(driver, firstRow, 4);
    await driver.click(star(secondRow, 2));
    await selected(driver, secondRow, 2);
    await tabTo(driver, star(secondRow, 3));
    driver.key(' ');
    await selected(driver, secondRow, 3);
    return 'first 4, second 2 then 3 by Space';
  });
  let typed = '';
  let displayedBpm = '';
  await driver.step('Time stamp and shortcut keys', async () => {
    displayedBpm = await driver.text(firstRow + ' .track-side b');
    typed = await note(driver);
    return `"${typed}", play, AUTO, LOCK, visual and mode unchanged`;
  });
  let markdown = '';
  await driver.step('Markdown rows', async () => {
    markdown = await until('note written to disk', async () => {
      try {
        return await read();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw error;
      }
    }, (text) => text.includes(typed));
    const rows = ratingRows(markdown);
    assert.deepEqual(rows.map(({ stars, track, note }) => [stars, track, note]), [[4, firstSong, typed], [3, secondSong, '']]);
    if (displayedBpm) assert(Math.abs(Number(rows[0].bpm) - parseFloat(displayedBpm)) < 0.06, 'Saved BPM differs from the queue');
    return JSON.stringify(rows);
  });

  const hand = 'Keep this line exactly as written.  ';
  const edited = markdown.replace(typed, 'edited outside').replace(`| 3 | ${secondSong} |`, `| 5 | ${secondSong} |`) + '\n' + hand + '\n';
  await driver.step('External edit and page focus', async () => {
    await driver.focus(false);
    await writeFile(file, edited);
    await selected(driver, secondRow, 3);
    await driver.focus(true);
    await selected(driver, secondRow, 5);
    assert.equal(await driver.attribute(firstRow + ' .rating-pencil', 'title'), 'edited outside');
    return `second 3 to 5, first note reloaded, ${await driver.capture('reloaded')}`;
  });
  const cleared = edited.split('\n').filter((line) => !line.includes(secondSong)).join('\n');
  await driver.step('Clear nested song', async () => {
    await driver.click(star(secondRow, 5));
    await selected(driver, secondRow, 0);
    await until('only nested row removed', read, (text) => text === cleared);
    return 'one row left, other row and handwritten line byte-for-byte unchanged';
  });
  const pencil = secondRow + ' .rating-pencil';
  await driver.step('Write protection', async () => {
    await chmod(file, 0o444);
    try {
      await driver.click(star(secondRow, 1));
      const message = await until('save error', () => driver.text('.toast.is-visible.is-error'), (text) => text.startsWith('Could not save rating'));
      // The star stays and the pencil warns until the rating is on disk.
      await selected(driver, secondRow, 1);
      assert(!['Add note', null].includes(await driver.attribute(pencil, 'title')), 'The row must say that it is not saved');
      assert.equal(await read(), cleared);
      return `${message}, ${await driver.capture('read-only')}`;
    } finally {
      await chmod(file, 0o644);
    }
  });
  await driver.step('Saved on the next return to the window', async () => {
    await driver.focus(false);
    await driver.focus(true);
    const text = await until('late rating on disk', read, (content) => content.includes(`| 1 | ${secondSong} |`));
    assert(text.includes(hand), 'Handwritten line lost');
    await until('warning gone', () => driver.attribute(pencil, 'title'), (title) => title === 'Add note');
    return 'one star written, warning gone';
  });
}
