// Looks for a newer SUBGRID on the GitHub releases page once per start. Downloading and installing
// only happen when the owner asks for them in the page.

/** Where the portable build sends the owner: it is a single file and cannot replace itself. */
export const RELEASES_URL = 'https://github.com/KyleBuildsAI/subgrid/releases';

/**
 * @typedef {object} UpdateStatus
 * @property {'none' | 'available' | 'downloading' | 'ready' | 'failed'} phase failed: a download or install the owner asked for went wrong and can be tried again
 * @property {string} version the newer version; empty while there is none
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
   * @param {() => Promise<import('electron-updater').AppUpdater>} options.load loads the update client; not called before the first check
   * @param {boolean} options.portable
   * @param {(url: string) => Promise<void>} options.openPage
   * @param {(status: UpdateStatus) => void} options.onChange
   */
  constructor({ load, portable, openPage, onChange }) {
    this.#load = load;
    this.#openPage = openPage;
    this.#onChange = onChange;
    this.#status = { phase: 'none', version: '', percent: 0, portable };
  }

  get status() {
    return { ...this.#status };
  }

  #set(changes) {
    this.#status = { ...this.#status, ...changes };
    this.#onChange(this.status);
  }

  /** Being offline is normal for a player, so a failed check is logged and shows nothing. */
  async check() {
    try {
      this.#client = await this.#load();
      this.#client.autoDownload = false;
      this.#client.logger = null;
      this.#client.on('download-progress', ({ percent }) => this.#progress(percent));
      // Without a listener an error event would end the program. A failed check or download also rejects its call.
      this.#client.on('error', (error) => this.#failed(error));
      const result = await this.#client.checkForUpdates();
      if (result?.isUpdateAvailable) this.#set({ phase: 'available', version: result.updateInfo.version });
    } catch (error) {
      console.warn(`[subgrid] could not check for updates: ${error.message}`);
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
 * @param {(sender: import('electron').WebContents) => boolean} options.isMain only the main window may start an update
 */
export function registerUpdateIpc({ ipcMain, updater, isMain }) {
  ipcMain.handle('update:status', () => updater.status);
  ipcMain.handle('update:download', (event) => (isMain(event.sender) ? updater.download() : undefined));
  ipcMain.handle('update:install', (event) => (isMain(event.sender) ? updater.install() : undefined));
}
