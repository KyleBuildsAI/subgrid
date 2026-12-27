// SUBGRID desktop shell: windows, file access, Open-with, output window wiring.
import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, net, protocol, screen, shell } from 'electron';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AUDIO_EXTENSIONS, expandPaths, expandTracks, isAudioPath, ratingsFolder, validateRating } from './file-scan.mjs';
import { AudioStreams } from './audio-stream.mjs';
import { registerMilkIpc } from './milk/ipc.mjs';
import { MilkLibrary } from './milk/library.mjs';
import { readRatings, waitForRatings, writeRating } from './ratings.mjs';
import { StateStore } from './state-store.mjs';
import { registerUpdateIpc, Updater } from './updater.mjs';
import { registerWindowControls, reportMaximized } from './window-controls.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(here, '..', 'dist');
const APP_URL = 'app://subgrid/index.html';
const BACKGROUND = '#050604';
/** The automated check is ended as failed after this many milliseconds. It takes about a minute, twice that on a busy computer. */
const SMOKE_TIMEOUT_MS = 170000;

const cliArgs = app.isPackaged ? process.argv.slice(1) : process.argv.slice(2);
const smokeArg = cliArgs.find((a) => a.startsWith('--smoke-test='));
const smokeDir = smokeArg ? path.resolve(smokeArg.slice('--smoke-test='.length)) : null;
const DEV_URL = smokeDir || app.isPackaged ? '' : process.env.SUBGRID_DEV_URL || '';
let smokeStep = 'starting the operator window';
// Preset folder for this run only. Test runs use it; they never look at the owner's WACUP folder by themselves.
const milkArg = cliArgs.find((a) => a.startsWith('--milk-presets='));
const milkOverride = milkArg ? path.resolve(milkArg.slice('--milk-presets='.length)) : null;

if (smokeDir) {
  app.setPath('userData', path.join(smokeDir, 'user-data'));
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
/** Files to open that the page has not asked for yet; null once it has, from then on they are sent. */
let launchFiles = [];
let milkLibrary = null;
let stateStore = null;
let updater = null;
/** When the main page last crashed. A second time within the window ends the program instead of looping. */
let crashedAt = 0;
const CRASH_WINDOW_MS = 60000;
/** The update check waits this long, so that it never competes with the start of the picture. */
const UPDATE_CHECK_DELAY_MS = 4000;
const consoleLog = [];

/** Audio files and folders passed on the command line (Open with, drag onto the exe, shortcuts). */
async function filesFromArgv(argv, workingDirectory = process.cwd()) {
  const appPath = path.resolve(app.getAppPath());
  const exe = path.resolve(process.execPath);
  const candidates = [];
  for (const arg of argv) {
    if (!arg || arg.startsWith('-')) continue;
    const resolved = path.resolve(workingDirectory, arg);
    if (resolved === appPath || resolved === exe) continue;
    if (isAudioPath(resolved)) {
      candidates.push(resolved);
      continue;
    }
    try {
      if ((await stat(resolved)).isDirectory()) candidates.push(resolved);
    } catch (error) {
      // Arguments that are not paths (switch values and the like) are expected; report anything else.
      if (error.code !== 'ENOENT' && error.code !== 'EINVAL') console.warn(`[subgrid] could not read argument ${arg}: ${error.message}`);
    }
  }
  return expandTracks(candidates);
}

function viewUrl(query) {
  return DEV_URL ? new URL(query, DEV_URL).toString() : `${APP_URL}${query}`;
}

function loadView(win, query) {
  win.loadURL(viewUrl(query)).catch((error) => console.error('[subgrid] failed to load window', error));
}

function trackConsole(win, name) {
  if (!smokeDir) return;
  win.webContents.on('console-message', (details) => {
    consoleLog.push({ window: name, step: smokeStep, level: details.level, message: details.message, source: details.sourceId, line: details.lineNumber });
  });
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    consoleLog.push({ window: name, level: 'error', message: `preload ${preloadPath}: ${error.message}` });
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    consoleLog.push({ window: name, level: 'error', message: `renderer gone: ${details.reason}` });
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
    launchFiles = [];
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
    width: 1600,
    height: 960,
    minWidth: 1280,
    minHeight: 760,
    title: 'SUBGRID',
    backgroundColor: BACKGROUND,
    show: false,
    // The page draws the top bar and the window buttons. Without a frame Windows draws neither, and
    // the thick frame style keeps what belongs to a normal window: resize borders, snapping when the
    // bar is dragged to a screen edge, double-click on the bar, Win+Arrow keys and the animations.
    frame: false,
    thickFrame: true,
    webPreferences: webPreferences(),
  });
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
  outputWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 320,
    minHeight: 180,
    title: 'SUBGRID Output',
    frame: false,
    thickFrame: true,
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

/** MilkDrop presets are read in place from WACUP's folder, or from one the owner picks. Nothing is copied. */
function createMilkLibrary() {
  return new MilkLibrary({
    userDataDir: app.getPath('userData'),
    defaultFolder: smokeDir ? null : path.join(app.getPath('appData'), 'WACUP', 'Plugins', 'Milkdrop2', 'presets'),
    overrideFolder: milkOverride,
    useSavedFolder: !smokeDir,
  });
}

async function pickMilkFolder() {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose a MilkDrop preset folder', properties: ['openDirectory'] });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

function createUpdater() {
  return new Updater({
    load: async () => (await import('electron-updater')).default.autoUpdater,
    installed: app.getVersion(),
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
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
  ipcMain.handle('app:launch-info', () => {
    const files = audio.allow(launchFiles ?? []);
    launchFiles = null;
    return { files, crashed: Date.now() - crashedAt < CRASH_WINDOW_MS, smoke: smokeDir ? { outDir: smokeDir } : null, version: app.getVersion() };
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
  registerMilkIpc({
    ipcMain,
    library: milkLibrary,
    pickFolder: pickMilkFolder,
    windows: () => [mainWindow, outputWindow].filter(Boolean),
  });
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
    await writeFile(path.join(smokeDir, 'report.json'), JSON.stringify(report, null, 2));
    await writeFile(path.join(smokeDir, 'console.json'), JSON.stringify(consoleLog, null, 2));
    // A busy driver may take seconds to release the windows after the files are ready.
    if (process.send) process.send({ finished: true }, () => app.exit(0));
    else app.exit(0);
  });
}

async function start() {
  if (!smokeDir && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', async (_event, argv, workingDirectory) => {
    // Opening several files at once starts the program once per file, often before the page is ready.
    const files = await filesFromArgv(argv.slice(1), workingDirectory);
    launchFiles?.push(...files);
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    if (files.length && !launchFiles) mainWindow.webContents.send('app:files-opened', audio.allow(files));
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
    milkLibrary?.dispose().catch((error) => console.warn('[subgrid] preset library did not shut down cleanly:', error.message));
  });

  await app.whenReady();
  Menu.setApplicationMenu(null);
  protocol.handle('app', (request) => {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'subgrid') return new Response(null, { status: 404 });
    if (pathname.startsWith('/audio/')) return audio.respond(request);
    const relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const filePath = path.normalize(path.join(DIST_DIR, relative));
    if (!filePath.startsWith(DIST_DIR)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
  launchFiles.unshift(...(await filesFromArgv(cliArgs)));
  stateStore = new StateStore(path.join(app.getPath('userData'), 'state.json'));
  milkLibrary = createMilkLibrary();
  // The scan runs beside window creation; the preset channels wait for it.
  milkLibrary.start().catch((error) => console.warn('[subgrid] preset folder could not be opened:', error.message));
  updater = createUpdater();
  registerIpc();
  createMainWindow();
  // Only a packaged program can replace itself, and the automated check stays off the network.
  if (app.isPackaged && !smokeDir) setTimeout(() => updater.check(), UPDATE_CHECK_DELAY_MS);

  if (smokeDir) {
    await mkdir(smokeDir, { recursive: true });
    setTimeout(async () => {
      consoleLog.push({ window: 'shell', level: 'error', message: 'timed out waiting for ' + smokeStep });
      await writeFile(path.join(smokeDir, 'console.json'), JSON.stringify(consoleLog, null, 2));
      app.exit(2);
    }, SMOKE_TIMEOUT_MS);
  }
}

start().catch((error) => {
  console.error('[subgrid] failed to start', error);
  app.exit(1);
});
