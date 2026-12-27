import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { BrowserWindow } from 'electron';
import { clock } from './measure.ts';
import { firstTitle, secondTitle } from './songs.ts';

export const normalClock = '.transport .now';
export const firstRow = '.queue-list .track:nth-child(1)';
export const secondRow = '.queue-list .track:nth-child(2)';

export async function until<Value>(description: string, read: () => Promise<Value>, accepts: (value: Value) => boolean, limit = 3500): Promise<Value> {
  const end = performance.now() + limit;
  for (;;) {
    const value = await read();
    if (accepts(value)) return value;
    if (performance.now() >= end) throw new Error(`Expected ${description}, last read ${JSON.stringify(value)}`);
    await pause(35);
  }
}

type Point = { x: number; y: number };

export class Driver {
  readonly win: BrowserWindow;
  readonly out: string;
  private readonly realOutput: boolean;
  private readonly audio = new Set<string>();

  constructor(win: BrowserWindow, out: string, realOutput: boolean) {
    this.win = win;
    this.out = out;
    this.realOutput = realOutput;
  }

  async step(name: string, run: () => Promise<string>) {
    process.send!({ step: name });
    const measured = await run();
    process.send!({ line: name + ' | ' + measured.replace(/\s+/g, ' ') });
  }

  /** The callbacks are self-contained DOM reads. Only the main process sends input. */
  read<Args extends unknown[], Value>(probe: (...args: Args) => Value, ...args: Args): Promise<Value> {
    return this.win.webContents.executeJavaScript(`(${probe.toString()})(...${JSON.stringify(args)})`);
  }

  async start(edge: number) {
    await this.step('Operator window', async () => {
      const contents = this.win.webContents;
      await until('desktop app ready', () => this.text('.settings-version'), (text) => text.startsWith('SUBGRID '), 12000);
      assert(this.win.isVisible() && !this.win.isFocused() && this.win.getBounds().x >= edge, 'Window must be inactive and off-screen');
      if (this.realOutput) assert.equal(Number(await this.attribute('.sections [aria-label="VOLUME"]', 'aria-valuenow') ?? 1), 0, 'Volume must be 0');
      else assert(contents.isAudioMuted(), 'Sound must be muted');
      contents.debugger.attach();
      contents.debugger.on('message', (_event, method, params) => {
        if (method === 'WebAudio.contextCreated' && params.context.contextType === 'realtime') this.audio.add(params.context.contextId);
        if (method === 'WebAudio.contextWillBeDestroyed') this.audio.delete(params.contextId);
      });
      await contents.debugger.sendCommand('WebAudio.enable');
      await this.focus(true);
      return `pid ${process.pid}, x=${this.win.getBounds().x}, inactive, ${this.realOutput ? 'volume 0' : 'muted'}`;
    });
  }

  /** Tells a stopped audio clock apart from a mistake in the page. */
  async audioClock() {
    const read = () => Promise.all(Array.from(this.audio, async (contextId) =>
      (await this.win.webContents.debugger.sendCommand('WebAudio.getRealtimeData', { contextId })).realtimeData));
    const first = await read();
    await pause(1000);
    const second = await read();
    return second.map((data, index) => `audio clock +${(data.currentTime - first[index].currentTime).toFixed(3)} s in 1 s, load ${data.renderCapacity.toFixed(2)}, callback every ${(data.callbackIntervalMean * 1000).toFixed(1)} ms`).join(' | ');
  }

  /** Call the result later to get how long the sound output has stood still since, in seconds. */
  async watchSound() {
    const [contextId] = this.audio;
    const read = async () => {
      const { realtimeData } = await this.win.webContents.debugger.sendCommand('WebAudio.getRealtimeData', { contextId });
      return performance.now() / 1000 - realtimeData.currentTime;
    };
    const before = await read();
    return async () => await read() - before;
  }

  /** Change Chromium page focus only. The window never takes desktop focus. */
  async focus(enabled: boolean) {
    await this.win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled });
    await until('page focus ' + enabled, () => this.read(() => document.hasFocus()), (focused) => focused === enabled);
  }

  async openFolder() {
    await this.step('Folder dialog', async () => {
      await this.click('.queue-foot button', '^folder$');
      const titles = await until('two tracks', () => this.read(() => Array.from(document.querySelectorAll('.track-title'), (title) => title.textContent)), (names) => names.length === 2);
      assert.deepEqual(titles, [firstTitle, secondTitle]);
      await this.visible('.sections .play.is-playing');
      const position = await until('playing clock', () => this.time(normalClock), (seconds) => seconds >= 1.2);
      assert.equal(await this.text('.np.is-visible .np-title'), firstTitle);
      return `${titles.join(', ')} at ${position} s`;
    });
  }

  text(selector: string) {
    return this.read((query) => document.querySelector(query)?.textContent?.trim() ?? '', selector);
  }

  attribute(selector: string, name: string) {
    return this.read((query, key) => document.querySelector(query)?.getAttribute(key) ?? null, selector, name);
  }

  async time(selector: string) {
    return clock(await this.text(selector));
  }

  async visible(selector: string, expected = true) {
    await until(selector + ' visible=' + expected, () => this.read((query) =>
      !!document.querySelector(query)?.checkVisibility({ visibilityProperty: true, opacityProperty: true }), selector), (visible) => visible === expected);
  }

  async box(selector: string, label = '') {
    return this.read((query, pattern) => {
      const match = new RegExp(pattern, 'i');
      const choices = Array.from(document.querySelectorAll<HTMLElement>(query));
      const element = choices.find((item) => item.checkVisibility() &&
        (!pattern || [item.textContent, item.title, item.getAttribute('aria-label')].some((text) => text && match.test(text.trim()))));
      if (!element) throw new Error('Missing visible control ' + query + ' ' + pattern);
      const bounds = element.getBoundingClientRect();
      const x = Math.round(bounds.left + bounds.width / 2);
      const y = Math.round(bounds.top + bounds.height / 2);
      if (!element.contains(document.elementFromPoint(x, y)) || element.matches(':disabled')) throw new Error('Covered or disabled control ' + query + ' ' + pattern);
      return { x, y, width: bounds.width, height: bounds.height };
    }, selector, label);
  }

  mouse(type: 'mouseDown' | 'mouseUp' | 'mouseMove', point: Point, dragging = false) {
    this.win.webContents.sendInputEvent({
      type, x: Math.round(point.x), y: Math.round(point.y),
      button: type === 'mouseMove' && !dragging ? undefined : 'left',
      clickCount: type === 'mouseMove' ? 0 : 1, modifiers: dragging ? ['leftbuttondown'] : [],
    });
  }

  async click(selector: string, label = '') {
    const point = await this.box(selector, label);
    this.mouse('mouseMove', point);
    this.mouse('mouseDown', point);
    this.mouse('mouseUp', point);
  }

  key(key: string) {
    const keyCode = key === ' ' ? 'Space' : key;
    const contents = this.win.webContents;
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    if (key.length === 1) contents.sendInputEvent({ type: 'char', keyCode: key });
    contents.sendInputEvent({ type: 'keyUp', keyCode });
  }

  async capture(name: string, expectedSize?: string) {
    const image = await this.win.webContents.capturePage();
    assert(!image.isEmpty(), 'Empty capture ' + name);
    const { width, height } = image.getSize();
    await writeFile(path.join(this.out, name + '.png'), image.toPNG());
    if (expectedSize) assert.equal(`${width}x${height}`, expectedSize, 'Captured picture size');
    return `${name}.png (${width}x${height})`;
  }
}
