// SUBGRID desktop shell: windows, file access, Open-with, output window wiring.
import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, net, protocol, screen, shell } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AUDIO_EXTENSIONS, expandPaths, expandTracks, isAudioPath, ratingsFolder, validateRating } from './file-scan.mjs';
import { OpenRequests, manualUpdate, operatorScale, operatorWindow } from './desktop.mjs';
import { AudioStreams } from './audio-stream.mjs';
import { readRatings, waitForRatings, writeRating } from './ratings.mjs';
import { StateStore } from './state-store.mjs';
import { registerUpdateIpc, Updater } from './updater.mjs';
import { registerWindowControls, reportMaximized } from './window-controls.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(here, '..', 'dist');
const APP_URL = 'app://subgrid/index.html';
const BACKGROUND = '#050604';
/** The automated check is ended as failed after this many milliseconds. It takes about a minute, twice that on a busy computer. */
const SMOKE_TIMEOUT_MS = 400000;

const cliArgs = app.isPackaged ? process.argv.slice(1) : process.argv.slice(2);
const smokeArg = cliArgs.find((a) => a.startsWith('--smoke-test='));
const smokeDir = smokeArg ? path.resolve(smokeArg.slice('--smoke-test='.length)) : null;
// Some AppImage launchers silently append this flag where user namespaces are blocked.
const sandboxUnavailable = process.platform === 'linux' && app.commandLine.hasSwitch('no-sandbox');
app.enableSandbox();
const DEV_URL = smokeDir || app.isPackaged ? '' : process.env.SUBGRID_DEV_URL || '';
let smokeStep = 'starting the operator window';

// A separately packaged preview must own a different profile and single-instance lock.
const preview = app.isPackaged && app.getName() === 'SUBGRID Preview';
if (preview || smokeDir) {
  const dir = smokeDir ? path.join(smokeDir, 'user-data') : path.join(app.getPath('appData'), 'SUBGRID Preview');
  app.setPath('userData', dir);
  if (preview) app.setPath('sessionData', dir);
}
if (preview && process.platform === 'win32') app.setAppUserModelId('app.subgrid.player.preview');
if (smokeDir) {
  app.commandLine.appendSwitch('mute-audio');
  // The check runs in real windows beside the desktop, see parkForSmoke. Chromium must not take them for covered.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}
// Prefer the discrete GPU on hybrid-graphics machines.
app.commandLine.appendSwitch('force_high_performance_gpu');
// Chromium gives covered or minimised windows the lowest process priority even with backgroundThrottling
// off. Under full CPU load we measured minutes with both the picture and its output standing still.
app.commandLine.appendSwitch('disable-renderer-backgrounding');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

const audio = new AudioStreams();
let mainWindow = null;
let outputWindow = null;
const requests = new OpenRequests([path.resolve(app.getAppPath()), path.resolve(process.execPath)], files => {
  mainWindow?.webContents.send('app:files-opened', audio.allow(files));
});
let stateStore = null;
let updater = null;
/** When the main page last crashed. A second time within the window ends the program instead of looping. */
let crashedAt = 0;
const CRASH_WINDOW_MS = 60000;
/** The update check waits this long, so that it never competes with the start of the picture. */
const UPDATE_CHECK_DELAY_MS = 4000;
const consoleLog = [];

function focusOperator() {
  if (!mainWindow || mainWindow.isDestroyed() || smokeDir) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Finder can deliver this before ready and before a renderer exists.
if (process.platform === 'darwin') {
  app.on('open-file', (event, file) => {
    event.preventDefault();
    if (smokeDir && !cliArgs.includes('--smoke-finder')) return;
    void requests.add([file], process.cwd());
    focusOperator();
  });
  app.on('activate', focusOperator);
}

function installMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const pick = (folder) => {
    focusOperator();
    mainWindow?.webContents.send('app:pick', folder);
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'File', submenu: [
      { label: 'Add Tracks…', accelerator: 'Command+O', click: () => pick(false) },
      { label: 'Add Folder…', accelerator: 'Command+Shift+O', click: () => pick(true) },
      { type: 'separator' },
      { role: 'close' },
    ] },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]));
}

function viewUrl(query) {
  const url = new URL(query || '', DEV_URL || APP_URL);
  if (smokeDir && cliArgs.includes('--smoke-webgl')) url.searchParams.set('renderer', 'webgl');
  return url.href;
}

function loadView(win, query) {
  win.loadURL(viewUrl(query)).catch((error) => console.error('[subgrid] failed to load window', error));
}

// Keep the original renderer error. A fatal startup page cannot start the smoke suite.
async function failSmoke(message) {
  if (!smokeDir) return;
  consoleLog.push({ window: 'shell', step: smokeStep, level: 'error', message });
  try {
    await mkdir(smokeDir, { recursive: true });
    await writeFile(path.join(smokeDir, 'report.json'), JSON.stringify({ error: message }));
    await writeFile(path.join(smokeDir, 'console.json'), JSON.stringify(consoleLog, null, 2));
  } finally {
    app.exit(2);
  }
}

function trackConsole(win, name) {
  if (!smokeDir) return;
  win.webContents.on('console-message', (details) => {
    consoleLog.push({ window: name, step: smokeStep, level: details.level, message: details.message, source: details.sourceId, line: details.lineNumber });
    if (details.message.startsWith('[subgrid] failed to start')) void failSmoke(name + ' could not start');
  });
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    void failSmoke(`${name} preload ${preloadPath}: ${error.message}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') void failSmoke(`${name} renderer gone: ${details.reason}`);
  });
}

/** Without this a crashed page leaves a blank window that has no buttons. */
function recoverFromCrash(win) {
  if (smokeDir) return;
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    console.error(`[subgrid] a window stopped: ${details.reason}`);
    if (win !== mainWindow) {
      win.close();
      return;
    }
    if (Date.now() - crashedAt < CRASH_WINDOW_MS) {
      dialog.showErrorBox('SUBGRID', 'SUBGRID stopped twice in a row and has to close.');
      app.exit(1);
      return;
    }
    crashedAt = Date.now();
    requests.reset();
    outputWindow?.close();
    win.webContents.reload();
  });
}

function sendFullscreen(win) {
  const update = () => win.webContents.send('window:fullscreen-changed', win.isFullScreen());
  win.on('enter-full-screen', update);
  win.on('leave-full-screen', update);
}

/** The app window whose page sent a message; null for any other sender. */
function appWindowOf(sender) {
  return [mainWindow, outputWindow].find((win) => win && !win.isDestroyed() && win.webContents === sender) ?? null;
}

function webPreferences() {
  return {
    preload: path.join(here, 'preload.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required',
    spellcheck: false,
  };
}

/**
 * A window that was never shown draws about one frame a second, which says nothing about the app. The check
 * shows its windows right of every display instead, without focus, so nobody at the computer is disturbed.
 */
function parkForSmoke(window) {
  if (cliArgs.includes('--smoke-display')) {
    // Hosted virtual desktops can stop presenting off-screen windows entirely.
    // Give each window a visible area so both compositors deliver real frames.
    const { x, y, width } = screen.getPrimaryDisplay().workArea;
    const output = window === outputWindow;
    window.setBounds(output
      ? { x: x + Math.max(0, Math.min(1300, width - 960)), y, width: 960, height: 540 }
      : { x, y, width: 1280, height: 760 });
    window.showInactive();
    return;
  }
  const edge = Math.max(...screen.getAllDisplays().map(({ bounds }) => bounds.x + bounds.width));
  window.setPosition(edge + 100, 0);
  window.showInactive();
}

// Keep the page alive until it has sent its last edit and received the write results.
let finishingRatings = null;
let ratingsReady = false;

async function finishRatings() {
  const contents = mainWindow?.webContents;
  let acknowledge;
  const page = new Promise((resolve) => {
    if (!contents || contents.isDestroyed() || contents.isCrashed()) {
      resolve();
      return;
    }
    acknowledge = (event, error) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
      if (error) console.warn('[subgrid] could not finish saving ratings:', error);
      resolve();
    };
    ipcMain.on('ratings:flushed', acknowledge);
    contents.send('ratings:flush');
  }).catch((error) => {
    // The page can disappear during the request. Still wait for writes already in the shell.
    console.warn('[subgrid] could not ask the page to save ratings:', error.message);
  });
  try {
    if (!await waitForRatings(page)) console.warn('[subgrid] timed out waiting for song ratings.');
  } finally {
    if (acknowledge) ipcMain.removeListener('ratings:flushed', acknowledge);
    ratingsReady = true;
  }
}

function prepareToQuit() {
  // Closing during an update must share its three seconds, not start another wait.
  finishingRatings ??= finishRatings();
  return finishingRatings;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    ...(process.platform === 'linux' ? { icon: path.join(here, '../assets/logo.png') } : {}),
    ...operatorWindow(screen.getPrimaryDisplay().workAreaSize),
    title: 'SUBGRID',
    backgroundColor: BACKGROUND,
    show: false,
    // The page draws the top bar and the window buttons. Without a frame Windows draws neither, and
    // the thick frame style keeps what belongs to a normal window: resize borders, snapping when the
    // bar is dragged to a screen edge, double-click on the bar, Win+Arrow keys and the animations.
    frame: false,
    ...(process.platform === 'win32' ? { thickFrame: true } : {}),
    webPreferences: { ...webPreferences(), zoomMode: 'isolated' },
  });
  // Keep the presentation window at its own scale on another monitor.
  const fit = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
    const [width, height] = mainWindow.getContentSize();
    const factor = operatorScale(width, height);
    const contents = mainWindow.webContents;
    if (Math.abs(contents.getZoomFactor() - factor) > 0.0001) contents.setZoomFactor(factor);
  };
  mainWindow.on('resize', fit);
  mainWindow.webContents.on('did-finish-load', fit);
  trackConsole(mainWindow, 'main');
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) audio.clear();
  });
  mainWindow.webContents.on('render-process-gone', () => audio.clear());
  mainWindow.webContents.once('destroyed', () => audio.clear());
  recoverFromCrash(mainWindow);
  sendFullscreen(mainWindow);
  reportMaximized(mainWindow);
  mainWindow.once('ready-to-show', () => (smokeDir ? parkForSmoke(mainWindow) : mainWindow.show()));
  mainWindow.on('close', (event) => {
    if (ratingsReady) return;
    event.preventDefault();
    if (!finishingRatings) void prepareToQuit().then(() => mainWindow?.close());
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    outputWindow?.close();
  });
  loadView(mainWindow, '');
}

function createOutputWindow() {
  if (outputWindow) {
    if (!smokeDir) outputWindow.focus();
    return;
  }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  outputWindow = new BrowserWindow({
    width: Math.min(1280, width),
    height: Math.min(720, height),
    minWidth: 320,
    minHeight: 180,
    title: 'SUBGRID Output',
    frame: false,
    ...(process.platform === 'win32' ? { thickFrame: true } : {}),
    backgroundColor: '#030402',
    show: false,
    webPreferences: webPreferences(),
  });
  trackConsole(outputWindow, 'output');
  recoverFromCrash(outputWindow);
  sendFullscreen(outputWindow);
  reportMaximized(outputWindow);
  outputWindow.once('ready-to-show', () => (smokeDir ? parkForSmoke(outputWindow) : outputWindow.show()));
  outputWindow.on('closed', () => {
    outputWindow = null;
    mainWindow?.webContents.send('output:closed');
  });
  loadView(outputWindow, '?view=output');
}

/** Direct renderer-to-renderer channel: audio features flow from the main window to the output window. */
function connectOutput() {
  if (!mainWindow || !outputWindow) return;
  const { port1, port2 } = new MessageChannelMain();
  mainWindow.webContents.postMessage('output:port', null, [port1]);
  outputWindow.webContents.postMessage('output:port', null, [port2]);
}

function createUpdater() {
  return new Updater({
    load: async () => (await import('electron-updater')).default.autoUpdater,
    installed: app.getVersion(),
    portable: preview || manualUpdate(process.platform, process.env, process.resourcesPath),
    openPage: (url) => shell.openExternal(url),
    onChange: (status) => {
      if (status.phase === 'failed') {
        finishingRatings = null;
        ratingsReady = false;
      }
      mainWindow?.webContents.send('update:status-changed', status);
    },
  });
}

/** Send the message itself so that the toast does not include the shell's IPC error prefix. */
function ratingsHandler(action) {
  return async (event, requestedFolder, ...args) => {
    try {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== viewUrl('')) {
        throw new Error('Only the main window can open song ratings.');
      }
      const folder = await ratingsFolder(requestedFolder);
      return { ok: true, value: await action(folder, ...args) };
    } catch (error) {
      return { ok: false, message: error.message || 'Could not access SUBGRID ratings.md.' };
    }
  };
}

function registerIpc() {
  const operator = (event) => event.sender === mainWindow?.webContents &&
    event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === viewUrl('');
  ipcMain.handle('audio:version', (event, file) => operator(event) ? audio.version(file) : null);
  // The Vite development page is on a different origin and keeps its Blob fallback.
  ipcMain.handle('audio:open', (event, file) => !DEV_URL && operator(event) ? audio.issue(file) : null);
  ipcMain.on('audio:release', (event, url) => {
    if (operator(event)) audio.release(url);
  });
  ipcMain.handle('app:launch-info', async (event) => {
    const files = operator(event) ? audio.allow(await requests.take()) : [];
    return { files, crashed: Date.now() - crashedAt < CRASH_WINDOW_MS, smoke: smokeDir ? { outDir: smokeDir, desktop: cliArgs.includes('--smoke-desktop') } : null, version: app.getVersion() };
  });
  ipcMain.handle('dialog:open-files', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Add tracks',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO_EXTENSIONS }],
    });
    return result.canceled ? [] : audio.allow(result.filePaths);
  });
  ipcMain.handle('dialog:open-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Add a folder of tracks', properties: ['openDirectory'] });
    return result.canceled ? [] : audio.allow(await expandTracks(result.filePaths));
  });
  const filePaths = (paths) => Array.isArray(paths) ? paths.filter((item) => typeof item === 'string') : [];
  ipcMain.handle('fs:expand', (_event, paths) => expandPaths(filePaths(paths)));
  ipcMain.handle('fs:expand-tracks', async (event, paths) => operator(event) ? audio.allow(await expandTracks(filePaths(paths))) : []);
  ipcMain.handle('ratings:read', ratingsHandler(readRatings));
  ipcMain.handle('ratings:write', ratingsHandler((folder, requested, changes) => {
    const { track, rating } = validateRating(folder, requested, changes);
    return writeRating(folder, track, rating);
  }));
  ipcMain.handle('file:read', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !isAudioPath(filePath)) throw new Error('Only audio files can be opened.');
    return readFile(filePath);
  });
  ipcMain.handle('meta:read', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !isAudioPath(filePath)) return null;
    const { parseFile } = await import('music-metadata');
    const meta = await parseFile(filePath, { skipCovers: true, duration: false });
    return {
      title: meta.common.title ?? null,
      artist: meta.common.artist ?? null,
      album: meta.common.album ?? null,
      bpm: typeof meta.common.bpm === 'number' ? meta.common.bpm : null,
      duration: meta.format.duration ?? null,
      codec: meta.format.codec ?? null,
      lossless: meta.format.lossless ?? null,
      sampleRate: meta.format.sampleRate ?? null,
      bitsPerSample: meta.format.bitsPerSample ?? null,
    };
  });
  ipcMain.handle('state:load', async (event) => {
    const state = await stateStore.load();
    if (operator(event)) audio.allow(state?.queue);
    return state;
  });
  ipcMain.handle('state:save', (_event, state) => stateStore.save(state));
  ipcMain.handle('window:set-fullscreen', (event, on) => {
    // The check exercises the page's stage mode without taking over the desktop.
    if (!smokeDir) BrowserWindow.fromWebContents(event.sender)?.setFullScreen(Boolean(on));
  });
  registerWindowControls({ ipcMain, windowOf: appWindowOf });
  ipcMain.handle('output:open', () => createOutputWindow());
  ipcMain.handle('output:close', () => outputWindow?.close());
  ipcMain.on('output:ready', () => connectOutput());
  registerUpdateIpc({ ipcMain, updater, isMain: (sender) => sender === mainWindow?.webContents, beforeInstall: prepareToQuit });
  if (smokeDir) {
    ipcMain.on('smoke:step', (event, step) => {
      if (event.sender !== mainWindow?.webContents || typeof step !== 'string') return;
      smokeStep = step;
      if (process.send) process.send({ step });
      else console.log('[smoke] waiting for ' + step);
    });
    ipcMain.handle('smoke:output-key', (event, key) => {
      if (event.sender !== mainWindow?.webContents || !outputWindow) throw new Error('No output window for the keyboard check.');
      if (key !== 'ArrowLeft' && key !== 'ArrowRight') throw new Error('Expected a horizontal arrow.');
      // Only a DOM event in our hidden page. Nothing is sent to the system or the focused application.
      return outputWindow.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
    });
  }
  ipcMain.handle('smoke:capture', async (_event, name, target) => {
    if (!smokeDir) return '';
    const win = target === 'output' ? outputWindow : mainWindow;
    if (!win) throw new Error('The window closed before its screenshot.');
    const image = await win.webContents.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw new Error('No picture was available yet.');
    const file = path.join(smokeDir, `${String(name).replace(/[^a-z0-9-]/gi, '_')}.png`);
    await writeFile(file, image.toPNG());
    return file;
  });
  ipcMain.handle('smoke:finish', async (_event, report) => {
    if (!smokeDir) return;
    if (preview) {
      const dir = path.join(smokeDir, 'user-data');
      report.preview = {
        name: app.getName(), version: app.getVersion(),
        isolated: app.getPath('userData') === dir && app.getPath('sessionData') === dir,
      };
    }
    await writeFile(path.join(smokeDir, 'report.json'), JSON.stringify(report, null, 2));
    await writeFile(path.join(smokeDir, 'console.json'), JSON.stringify(consoleLog, null, 2));
    // A busy driver may take seconds to release the windows after the files are ready.
    if (process.send) process.send({ finished: true }, () => app.exit(0));
    else app.exit(0);
  });
}

async function start() {
  if (sandboxUnavailable) {
    const message = 'SUBGRID needs the Chromium sandbox. On Ubuntu or Debian, install the SUBGRID .deb package.';
    if (smokeDir) console.error(message);
    else dialog.showErrorBox('SUBGRID', message);
    app.exit(1);
    return;
  }
  if (!smokeDir && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  void requests.add(cliArgs, process.cwd());
  app.on('second-instance', (_event, argv, workingDirectory) => {
    void requests.add(argv.slice(1), workingDirectory);
    focusOperator();
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!(DEV_URL && url.startsWith(DEV_URL))) event.preventDefault();
    });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', (event) => {
    // A destroyed window may have skipped its normal close event.
    if (!ratingsReady) {
      event.preventDefault();
      void prepareToQuit().then(() => app.quit());
      return;
    }
  });

  await app.whenReady();
  installMenu();
  protocol.handle('app', (request) => {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'subgrid') return new Response(null, { status: 404 });
    if (pathname.startsWith('/audio/')) return audio.respond(request);
    const relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const filePath = path.normalize(path.join(DIST_DIR, relative));
    if (!filePath.startsWith(DIST_DIR)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
  stateStore = new StateStore(path.join(app.getPath('userData'), 'state.json'));
  updater = createUpdater();
  registerIpc();
  const control = smokeDir && cliArgs.includes('--smoke-driver-control') && cliArgs.includes('--smoke-webgl')
    ? await (await import('./graphics-check.mjs')).graphicsControl(trackConsole)
    : null;
  createMainWindow();
  control?.destroy();
  // Only a packaged program can replace itself, and the automated check stays off the network.
  if (app.isPackaged && !smokeDir && !preview) setTimeout(() => updater.check(), UPDATE_CHECK_DELAY_MS);

  if (smokeDir) {
    await mkdir(smokeDir, { recursive: true });
    setTimeout(() => void failSmoke('timed out waiting for ' + smokeStep), SMOKE_TIMEOUT_MS);
  }
}

start().catch((error) => {
  console.error('[subgrid] failed to start', error);
  app.exit(1);
});
