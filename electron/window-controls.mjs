// Window calls for pages that draw their own minimise, maximise and close buttons. Both windows
// are frameless, so these channels are the only buttons they have.

import { app } from 'electron';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// No renderer ever receives a native handle. Only the window's own preload can report its cap.
const buttonState = 0x8000 + 0x534; // kButtonState in native/snap.cc
const hidden = [0, 0, 0, 0];
const bounds = new WeakMap();
let caption;
if (process.platform === 'win32') {
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, 'snap.node')
    : fileURLToPath(new URL('../native/build/Release/snap.node', import.meta.url));
  try {
    caption = createRequire(import.meta.url)(binary);
  } catch (error) {
    // Older development checkouts can still use the page's regular buttons.
    console.warn('[subgrid] Native Snap Layouts unavailable:', error.message);
  }
}

function updateButton(win, edges) {
  if (!caption || win.isDestroyed()) return;
  bounds.set(win, edges);
  const visible = !win.isFullScreen() && win.isMaximizable();
  caption.setButton(win.getNativeWindowHandle(), ...(visible ? edges : hidden));
}

function watchButton(win) {
  if (!caption) return;
  win.hookWindowMessage(buttonState, (state) => {
    if (!win.isDestroyed()) win.webContents.send('window:caption-state', state.readUInt32LE());
  });
  const refresh = () => updateButton(win, bounds.get(win) ?? hidden);
  win.on('enter-full-screen', refresh);
  win.on('leave-full-screen', refresh);
  const clear = () => updateButton(win, hidden);
  win.webContents.on('did-start-loading', clear);
  win.webContents.on('render-process-gone', clear);
}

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
  watchButton(win);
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
  ipcMain.on('window:caption-bounds', (event, edges) => {
    const win = windowOf(event.sender);
    if (!win || !caption || event.senderFrame !== event.sender.mainFrame) return;
    // A single small rectangle at the top right. A stale or hidden button clears the region.
    const valid = Array.isArray(edges) && edges.length === 4 &&
      edges.every(value => Number.isInteger(value) && value >= 0 && value <= 512) &&
      edges[0] > edges[2] && edges[0] - edges[2] <= 192 && edges[3] > edges[1] && edges[3] <= 192;
    updateButton(win, valid ? edges : hidden);
  });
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
