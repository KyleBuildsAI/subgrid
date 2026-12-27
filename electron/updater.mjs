// Looks for a newer SUBGRID on the GitHub releases page, once per start and when the owner asks.
// Downloading and installing only happen when the owner asks for them in the page.

/** The phases in which there is nothing better to do than to look for a newer version. */
const CAN_CHECK = new Set(['none', 'current', 'unreachable']);

/** On a busy computer a request can get stuck without an error, and the update client's own time limit does not work in Electron. */
const ANSWER_LIMIT_MS = 12_000;
/** How long ending a stuck request may take. */
const DROP_LIMIT_MS = 2000;
const NO_ANSWER = Symbol('no answer');

/** The promise's own result, or NO_ANSWER when it takes longer than the limit. */
async function within(promise, limitMs) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, limitMs, NO_ANSWER); });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where the portable build sends the owner: it is a single file and cannot replace itself. */
export const RELEASES_URL = 'https://github.com/KyleBuildsAI/subgrid/releases';

/**
 * @typedef {object} UpdateStatus
 * @property {'none' | 'checking' | 'current' | 'unreachable' | 'available' | 'downloading' | 'ready' | 'failed'} phase none: not checked yet; unreachable: the check got no answer; failed: a download or install the owner asked for went wrong and can be tried again
 * @property {string} version the newer version; empty while there is none
 * @property {string} installed the version that is running
 * @property {number} percent download progress, 0 to 100
 * @property {boolean} portable the update opens the releases page instead of installing
 */

export class Updater {
  /** @type {UpdateStatus} */
  #status;
  #client = null;
  #load;
  #openPage;
  #onChange;

  /**
   * @param {object} options
   * @param {() => Promise<import('electron-updater').AppUpdater>} options.load loads the update client; called once, by the first check
   * @param {string} options.installed the version that is running
   * @param {boolean} options.portable
   * @param {(url: string) => Promise<void>} options.openPage
   * @param {(status: UpdateStatus) => void} options.onChange
   */
  constructor({ load, installed, portable, openPage, onChange }) {
    this.#load = load;
    this.#openPage = openPage;
    this.#onChange = onChange;
    this.#status = { phase: 'none', version: '', installed, percent: 0, portable };
  }

  get status() {
    return { ...this.#status };
  }

  #set(changes) {
    this.#status = { ...this.#status, ...changes };
    this.#onChange(this.status);
  }

  async #connect() {
    const client = await this.#load();
    client.autoDownload = false;
    client.logger = null;
    client.on('download-progress', ({ percent }) => this.#progress(percent));
    // Without a listener an error event would end the program. A failed check or download also rejects its call.
    client.on('error', (error) => this.#failed(error));
    return client;
  }

  async #ask() {
    const request = this.#client.checkForUpdates();
    const result = await within(request, ANSWER_LIMIT_MS);
    if (result !== NO_ANSWER) return result;
    // Until the stuck request has ended, the client answers every new check with that same request.
    this.#client.netSession.closeAllConnections().catch((error) => console.warn(`[subgrid] could not drop a stuck update check: ${error.message}`));
    await within(request.catch(() => undefined), DROP_LIMIT_MS);
    return NO_ANSWER;
  }

  /** Being offline is normal for a player, so a failed check is a phase of its own and not an error. */
  async check() {
    if (!CAN_CHECK.has(this.#status.phase)) return;
    this.#set({ phase: 'checking' });
    try {
      this.#client ??= await this.#connect();
      let result = await this.#ask();
      if (result === NO_ANSWER) result = await this.#ask();
      if (result === NO_ANSWER) throw new Error('no answer from the releases page');
      if (!result) throw new Error('this build has no update information');
      if (result.isUpdateAvailable) this.#set({ phase: 'available', version: result.updateInfo.version });
      else this.#set({ phase: 'current' });
    } catch (error) {
      console.warn(`[subgrid] could not check for updates: ${error.message}`);
      this.#set({ phase: 'unreachable' });
    }
  }

  #progress(percent) {
    const whole = Math.floor(percent);
    if (this.#status.phase === 'downloading' && whole !== this.#status.percent) this.#set({ percent: whole });
  }

  #failed(error) {
    if (this.#status.phase !== 'downloading' && this.#status.phase !== 'ready') return;
    console.error(`[subgrid] update failed: ${error.message}`);
    this.#set({ phase: 'failed', percent: 0 });
  }

  /** Downloads the update. The portable build opens the releases page instead. */
  async download() {
    if (this.#status.phase !== 'available' && this.#status.phase !== 'failed') return;
    if (this.#status.portable) {
      await this.#openPage(RELEASES_URL);
      return;
    }
    this.#set({ phase: 'downloading', percent: 0 });
    try {
      await this.#client.downloadUpdate();
      if (this.#status.phase === 'downloading') this.#set({ phase: 'ready', percent: 100 });
    } catch (error) {
      this.#failed(error);
    }
  }

  /** Closes the program, installs without questions and starts the new version. */
  install() {
    if (this.#status.phase === 'ready') this.#client.quitAndInstall(true, true);
  }
}

/**
 * @param {object} options
 * @param {import('electron').IpcMain} options.ipcMain
 * @param {Updater} options.updater
 * @param {() => Promise<void>} [options.beforeInstall] finishes outstanding saves while the window is still open
 * @param {(sender: import('electron').WebContents) => boolean} options.isMain only the main window may start an update
 */
export function registerUpdateIpc({ ipcMain, updater, isMain, beforeInstall }) {
  ipcMain.handle('update:status', () => updater.status);
  ipcMain.handle('update:check', (event) => (isMain(event.sender) ? updater.check() : undefined));
  ipcMain.handle('update:download', (event) => (isMain(event.sender) ? updater.download() : undefined));
  let installing = false;
  ipcMain.handle('update:install', async (event) => {
    if (installing || !isMain(event.sender) || updater.status.phase !== 'ready') return;
    installing = true;
    try {
      if (beforeInstall) await beforeInstall();
      updater.install();
    } finally {
      installing = false;
    }
  });
}
