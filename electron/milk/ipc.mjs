// IPC surface of the preset library. The page names presets by id and textures by name; it never
// sends a path, and nothing it sends is used as one.

/** A failure reason is shown on one line of the preset list, so it travels as one line of this length at most. */
const MAX_REASON_LENGTH = 160;

/**
 * The reason a preset did not convert, as a single line that fits the preset list.
 * @param {unknown} message
 * @returns {string}
 */
export function failureReason(message) {
  const line = String(message ?? '').replace(/\s+/g, ' ').trim() || 'The preset could not be converted.';
  return line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…` : line;
}

/**
 * @param {object} options
 * @param {import('electron').IpcMain} options.ipcMain
 * @param {import('./library.mjs').MilkLibrary} options.library
 * @param {() => Promise<string | null>} options.pickFolder shows the folder dialog; null when it was cancelled
 * @param {() => import('electron').BrowserWindow[]} options.windows windows that receive status updates
 */
export function registerMilkIpc({ ipcMain, library, pickFolder, windows }) {
  ipcMain.handle('milk:status', () => library.status());
  ipcMain.handle('milk:list', () => library.list());
  // Ids are those of milk:list. The list grows while the background conversion runs.
  ipcMain.handle('milk:failures', async () => (await library.failures()).map(({ id, message }) => ({ id, message: failureReason(message) })));
  // A preset that does not convert is an expected outcome, so it travels as data: the page gets the
  // converter's message itself instead of Electron's wrapped rejection text.
  ipcMain.handle('milk:load', async (_event, id) => {
    try {
      return { ok: true, body: await library.load(id) };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle('milk:textures', (_event, names) => library.textures(names));
  ipcMain.handle('milk:choose-folder', async () => {
    const folder = await pickFolder();
    return folder ? library.chooseFolder(folder) : null;
  });
  ipcMain.handle('milk:reset-folder', () => library.resetFolder());

  library.on('status', (status) => {
    for (const window of windows()) {
      if (!window.isDestroyed()) window.webContents.send('milk:status-changed', status);
    }
  });
}
