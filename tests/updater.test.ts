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
  /** Fails the request that is under way, like the real session does. */
  dropRequest: (error: Error) => void = () => undefined;
  netSession = { closeAllConnections: vi.fn(async () => { this.dropRequest(new Error('net::ERR_ABORTED')); }) };

  /** The next check gets no answer and no error. */
  stick() {
    this.checkForUpdates.mockImplementationOnce(() => new Promise((_resolve, reject) => { this.dropRequest = reject; }));
  }
}

function setUp(portable = false) {
  const client = new Client();
  const seen: UpdateStatus[] = [];
  const openPage = vi.fn(async () => undefined);
  const load = vi.fn(async () => client);
  const updater = new Updater({ load, installed: '0.2.0-beta.7', portable, openPage, onChange: (status) => seen.push(status) });
  return { client, load, seen, openPage, updater };
}

describe('the update check', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports a newer version and downloads nothing by itself', async () => {
    const { client, updater } = setUp();
    await updater.check();
    expect(updater.status).toEqual({ phase: 'available', version: '0.2.0-beta.8', installed: '0.2.0-beta.7', percent: 0, portable: false });
    expect(client.autoDownload).toBe(false);
    expect(client.downloadUpdate).not.toHaveBeenCalled();
  });

  it('says when the version is current and when GitHub could not be reached', async () => {
    const current = setUp();
    current.client.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '0.2.0-beta.7' } });
    await current.updater.check();
    expect(current.seen.map(({ phase }) => phase)).toEqual(['checking', 'current']);
    const offline = setUp();
    offline.client.checkForUpdates.mockImplementation(async () => {
      const error = new Error('net::ERR_INTERNET_DISCONNECTED');
      offline.client.emit('error', error);
      throw error;
    });
    await offline.updater.check();
    expect(offline.seen.map(({ phase }) => phase)).toEqual(['checking', 'unreachable']);
    await offline.updater.download();
    expect(offline.client.downloadUpdate).not.toHaveBeenCalled();
  });

  it('does not call a build without update information current', async () => {
    const { client, updater } = setUp();
    client.checkForUpdates.mockResolvedValue(null as never);
    await updater.check();
    expect(updater.status.phase).toBe('unreachable');
  });

  it('drops a request that gets no answer and asks once more', async () => {
    vi.useFakeTimers();
    const { client, updater } = setUp();
    client.stick();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(60_000);
    await check;
    expect(client.netSession.closeAllConnections).toHaveBeenCalledTimes(1);
    expect(updater.status.phase).toBe('available');
  });

  it('gives up after two requests without an answer, and can check again', async () => {
    vi.useFakeTimers();
    const { client, updater } = setUp();
    client.stick();
    client.stick();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(60_000);
    await check;
    expect(updater.status.phase).toBe('unreachable');
    await updater.check();
    expect(updater.status.phase).toBe('available');
  });

  it('stays usable when a stuck request cannot be dropped', async () => {
    vi.useFakeTimers();
    const { client, updater } = setUp();
    client.netSession.closeAllConnections.mockImplementation(() => new Promise(() => undefined));
    client.stick();
    client.stick();
    void updater.check();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(updater.status.phase).toBe('unreachable');
  });

  it('can check again, one check at a time, and listens to the client once', async () => {
    const { client, load, updater } = setUp();
    client.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: '0.2.0-beta.7' } });
    await Promise.all([updater.check(), updater.check()]);
    expect(client.checkForUpdates).toHaveBeenCalledTimes(1);
    await updater.check();
    expect(updater.status.phase).toBe('available');
    await updater.check();
    expect(client.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(1);
    expect(client.listenerCount('error')).toBe(1);
  });

  it('downloads in whole percent steps, then installs without questions and starts again', async () => {
    const { client, seen, updater } = setUp();
    await updater.check();
    updater.install();
    expect(client.quitAndInstall).not.toHaveBeenCalled();
    await Promise.all([updater.download(), updater.download()]);
    expect(client.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(seen.map(({ phase, percent }) => `${phase} ${percent}`)).toEqual(['checking 0', 'available 0', 'downloading 0', 'downloading 41', 'downloading 100', 'ready 100']);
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
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function wire(playing: boolean) {
    const lit = new Set<string>();
    const classList = { toggle: (name: string, on: boolean) => (on ? lit.add(name) : lit.delete(name)) };
    const button = Object.assign(new EventTarget(), { disabled: false, textContent: '', title: '', classList });
    let push: (status: UpdateStatus) => void = () => undefined;
    const source = {
      updateStatus: async (): Promise<UpdateStatus> => ({ phase: 'none', version: '', installed: '0.2.0-beta.7', percent: 0, portable: false }),
      updateCheck: vi.fn(async () => undefined),
      updateDownload: vi.fn(async () => undefined),
      updateInstall: vi.fn(async () => undefined),
      onUpdateStatus: (callback: (status: UpdateStatus) => void) => { push = callback; },
    };
    const notify = vi.fn();
    wireUpdateButton(button as unknown as HTMLButtonElement, { source, isPlaying: () => playing, notify });
    const show = (phase: UpdateStatus['phase'], percent = 0, portable = false) => push({ phase, version: '0.2.0-beta.8', installed: '0.2.0-beta.7', percent, portable });
    return { button, lit, source, show, notify, click: () => button.dispatchEvent(new Event('click')) };
  }

  it('checks on a click and says that the version is current', async () => {
    const { button, lit, source, show, notify, click } = wire(false);
    await vi.advanceTimersByTimeAsync(0);
    expect([button.textContent, lit.has('primary')]).toEqual(['Check for updates', false]);
    click();
    expect(source.updateCheck).toHaveBeenCalledTimes(1);
    show('checking');
    expect([button.disabled, button.textContent]).toEqual([true, 'Checking']);
    show('current');
    expect([button.disabled, button.textContent]).toEqual([false, 'Up to date']);
    expect(notify).toHaveBeenCalledWith('SUBGRID 0.2.0-beta.7 is the newest version.', false);
    vi.advanceTimersByTime(10_000);
    expect(button.textContent).toBe('Check for updates');
    click();
    expect(source.updateCheck).toHaveBeenCalledTimes(2);
  });

  it('shows the check at the start on the button only, also when the computer is offline', () => {
    const { button, show, notify } = wire(false);
    show('checking');
    show('current');
    expect(button.textContent).toBe('Up to date');
    show('checking');
    show('unreachable');
    expect(button.textContent).toBe('Check for updates');
    vi.advanceTimersByTime(10_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it('says when a check the owner asked for did not get through', () => {
    const { source, show, notify, click } = wire(false);
    show('unreachable');
    click();
    show('checking');
    show('unreachable');
    expect(source.updateCheck).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Could not check for updates. Check the connection and try again.', true);
  });

  it('labels manual updates as a download page and never starts an installer', () => {
    const { button, source, show, click } = wire(false);
    show('available', 0, true);
    expect(button.textContent).toBe('Get 0.2.0-beta.8');
    expect(button.title).toContain('Opens the download page');
    click();
    expect(source.updateDownload).toHaveBeenCalledTimes(1);
    expect(source.updateInstall).not.toHaveBeenCalled();
  });

  it('keeps the update on the button when one is found, and goes from one click to the restart', () => {
    const { button, lit, source, show, click } = wire(false);
    show('current');
    show('available');
    vi.advanceTimersByTime(10_000);
    expect([button.textContent, lit.has('primary')]).toEqual(['Update 0.2.0-beta.8', true]);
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
    const { button, source, show, notify, click } = wire(false);
    show('downloading', 10);
    show('failed');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe('Retry update');
    click();
    expect(source.updateDownload).toHaveBeenCalledTimes(1);
  });
});
