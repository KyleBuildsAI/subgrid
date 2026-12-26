import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RELEASES_URL, Updater } from '../electron/updater.mjs';
import type { UpdateStatus } from '../src/app/platform';
import { wireUpdateButton } from '../src/ui/update-button';

class Client extends EventEmitter {
  autoDownload = true;
  checkForUpdates = vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.2.0-beta.8' } }));
  downloadUpdate = vi.fn(async () => {
    for (const percent of [0.4, 41.2, 41.9, 100]) this.emit('download-progress', { percent });
  });
  quitAndInstall = vi.fn();
}

function setUp(portable = false) {
  const client = new Client();
  const seen: UpdateStatus[] = [];
  const openPage = vi.fn(async () => undefined);
  const updater = new Updater({ load: async () => client, portable, openPage, onChange: (status) => seen.push(status) });
  return { client, seen, openPage, updater };
}

describe('the update check', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('reports a newer version and downloads nothing by itself', async () => {
    const { client, updater } = setUp();
    await updater.check();
    expect(updater.status).toEqual({ phase: 'available', version: '0.2.0-beta.8', percent: 0, portable: false });
    expect(client.autoDownload).toBe(false);
    expect(client.downloadUpdate).not.toHaveBeenCalled();
  });

  it('shows nothing when the version is current or the computer is offline', async () => {
    const current = setUp();
    current.client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '0.2.0-beta.7' } });
    await current.updater.check();
    const offline = setUp();
    offline.client.checkForUpdates.mockImplementation(async () => {
      const error = new Error('net::ERR_INTERNET_DISCONNECTED');
      offline.client.emit('error', error);
      throw error;
    });
    await offline.updater.check();
    expect([...current.seen, ...offline.seen]).toEqual([]);
    await offline.updater.download();
    expect(offline.client.downloadUpdate).not.toHaveBeenCalled();
  });

  it('downloads in whole percent steps, then installs without questions and starts again', async () => {
    const { client, seen, updater } = setUp();
    await updater.check();
    updater.install();
    expect(client.quitAndInstall).not.toHaveBeenCalled();
    await Promise.all([updater.download(), updater.download()]);
    expect(client.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(seen.map(({ phase, percent }) => `${phase} ${percent}`)).toEqual(['available 0', 'downloading 0', 'downloading 41', 'downloading 100', 'ready 100']);
    updater.install();
    expect(client.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('can be tried again after a broken download', async () => {
    const { client, updater } = setUp();
    await updater.check();
    client.downloadUpdate.mockImplementationOnce(async () => {
      const error = new Error('sha512 checksum mismatch');
      client.emit('error', error);
      throw error;
    });
    await updater.download();
    expect(updater.status.phase).toBe('failed');
    await updater.download();
    expect(updater.status.phase).toBe('ready');
  });

  it('opens the releases page from the portable build', async () => {
    const { client, openPage, updater } = setUp(true);
    await updater.check();
    await updater.download();
    expect(openPage).toHaveBeenCalledWith(RELEASES_URL);
    expect(client.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.status.phase).toBe('available');
  });

  it('looks in the repository the releases page belongs to', () => {
    for (const file of ['build/app-update.yml', 'electron-builder.yml']) {
      const text = readFileSync(file, 'utf8');
      const value = (key: string) => new RegExp(`^\\s*${key}: (.+?)\\r?$`, 'm').exec(text)?.[1];
      expect(`https://github.com/${value('owner')}/${value('repo')}/releases`).toBe(RELEASES_URL);
    }
  });
});

describe('the update button', () => {
  function wire(playing: boolean) {
    const button = Object.assign(new EventTarget(), { hidden: true, disabled: false, textContent: '', title: '' });
    let push: (status: UpdateStatus) => void = () => undefined;
    const source = {
      updateStatus: async (): Promise<UpdateStatus> => ({ phase: 'none', version: '', percent: 0, portable: false }),
      updateDownload: vi.fn(async () => undefined),
      updateInstall: vi.fn(async () => undefined),
      onUpdateStatus: (callback: (status: UpdateStatus) => void) => { push = callback; },
    };
    const onError = vi.fn();
    wireUpdateButton(button as unknown as HTMLButtonElement, { source, isPlaying: () => playing, onError });
    const show = (phase: UpdateStatus['phase'], percent = 0) => push({ phase, version: '0.2.0-beta.8', percent, portable: false });
    return { button, source, show, onError, click: () => button.dispatchEvent(new Event('click')) };
  }

  it('stays hidden without an update and goes from one click to the restart', async () => {
    const { button, source, show, click } = wire(false);
    await Promise.resolve();
    expect(button.hidden).toBe(true);
    show('available');
    expect([button.hidden, button.textContent]).toEqual([false, 'Update 0.2.0-beta.8']);
    click();
    expect(source.updateDownload).toHaveBeenCalledTimes(1);
    show('downloading', 42);
    expect([button.disabled, button.textContent]).toEqual([true, 'Updating 42%']);
    show('ready', 100);
    expect(source.updateInstall).toHaveBeenCalledTimes(1);
  });

  it('never cuts off a playing track: the restart waits for a click', () => {
    const { button, source, show, click } = wire(true);
    show('downloading', 99);
    show('ready', 100);
    expect(source.updateInstall).not.toHaveBeenCalled();
    expect([button.disabled, button.textContent]).toEqual([false, 'Restart to update']);
    click();
    expect(source.updateInstall).toHaveBeenCalledTimes(1);
  });

  it('says when it did not work and offers another try', () => {
    const { button, source, show, onError, click } = wire(false);
    show('downloading', 10);
    show('failed');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe('Retry update');
    click();
    expect(source.updateDownload).toHaveBeenCalledTimes(1);
  });
});
