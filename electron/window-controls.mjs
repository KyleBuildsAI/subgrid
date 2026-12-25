// Window calls for pages that draw their own minimise, maximise and close buttons. Both windows
// are frameless, so these channels are the only buttons they have.

/** @param {import('electron').BrowserWindow} win */
function sendMaximized(win) {
  if (!win.isDestroyed()) win.webContents.send('window:maximized-changed', win.isMaximized());
}

/**
 * Tells the page of a window whenever its maximised state may have changed. Snapping, the keyboard
 * and a double-click on the drag region change it without the page asking, and a window comes back
 * from the taskbar or from fullscreen in the state it had before. The preload passes on changes only.
 * @param {import('electron').BrowserWindow} win
 */
export function reportMaximized(win) {
  const report = () => sendMaximized(win);
  for (const event of ['maximize', 'unmaximize', 'restore', 'leave-full-screen']) win.on(event, report);
}

/**
 * @param {object} options
 * @param {import('electron').IpcMain} options.ipcMain
 * @param {(sender: import('electron').WebContents) => import('electron').BrowserWindow | null} options.windowOf
 *   the app window a message came from, or null: a call acts on that window only, and any other sender is ignored
 */
export function registerWindowControls({ ipcMain, windowOf }) {
  ipcMain.on('window:minimize', (event) => windowOf(event.sender)?.minimize());
  ipcMain.on('window:toggle-maximize', (event) => {
    const win = windowOf(event.sender);
    // A fullscreen window has no maximised state to toggle; it returns to the one it had.
    if (!win || win.isFullScreen()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', (event) => windowOf(event.sender)?.close());
  ipcMain.on('window:maximized-query', (event) => {
    const win = windowOf(event.sender);
    if (win) sendMaximized(win);
  });
}
