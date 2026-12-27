// Sandboxed preload: the only bridge between the page and the desktop shell.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Maximised state of this page's window: asked for once, then pushed by the shell. The shell may
// repeat itself, so only a change reaches the listeners.
const maximizedSubscriptions = new Set();
let isMaximized = null;
ipcRenderer.on('window:maximized-changed', (_event, state) => {
  if (state === isMaximized) return;
  isMaximized = state;
  for (const subscription of maximizedSubscriptions) subscription.callback(state);
});
ipcRenderer.send('window:maximized-query');

// Track the actual cap in both pages, including replacement by a startup error page.
// The output hides its bar with display:none. Its zero-sized button must stop intercepting input.
if (process.platform === 'win32') {
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('root');
    if (!root) return;
    let button;
    const report = () => {
      const rect = button?.getBoundingClientRect();
      const edges = rect?.width && rect.height
        ? [innerWidth - rect.left, rect.top, innerWidth - rect.right, rect.bottom]
          .map(edge => Math.round(edge * devicePixelRatio))
        : null;
      ipcRenderer.send('window:caption-bounds', edges);
    };
    const size = new ResizeObserver(report);
    const attach = () => {
      const next = root.querySelector('.win-btn.is-maximise');
      if (next === button) return;
      size.disconnect();
      button = next;
      if (button) size.observe(button, { box: 'device-pixel-content-box' });
      report();
    };
    new MutationObserver(attach).observe(root, { childList: true });
    attach();
    window.addEventListener('resize', report);
    ipcRenderer.on('window:caption-state', (_event, state) => {
      button?.classList.toggle('is-native-hover', state === 1 || state === 2);
      button?.classList.toggle('is-native-pressed', state === 2);
    });
  });
}

// Files opened from Explorer can arrive before the page listens; they wait here until it does.
let filesOpenedCallback = null;
let waitingFiles = [];
ipcRenderer.on('app:files-opened', (_event, paths) => {
  if (filesOpenedCallback) filesOpenedCallback(paths);
  else waitingFiles.push(...paths);
});

// The page owns edits that have not yet reached the shell, including the open note.
let flushRatings;
ipcRenderer.on('ratings:flush', async () => {
  try {
    await flushRatings?.();
    ipcRenderer.send('ratings:flushed');
  } catch (error) {
    ipcRenderer.send('ratings:flushed', error.message || 'Could not finish saving ratings.');
  }
});

async function requestRatings(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

contextBridge.exposeInMainWorld('subgrid', {
  launchInfo: () => ipcRenderer.invoke('app:launch-info'),
  openFiles: () => ipcRenderer.invoke('dialog:open-files'),
  openFolder: () => ipcRenderer.invoke('dialog:open-folder'),
  expandPaths: (paths) => ipcRenderer.invoke('fs:expand', paths),
  expandTracks: (paths) => ipcRenderer.invoke('fs:expand-tracks', paths),
  onRatingsFlush: (callback) => { flushRatings = callback; },
  readRatings: (folder) => requestRatings('ratings:read', folder),
  writeRating: (folder, track, rating) => requestRatings('ratings:write', folder, track, rating),
  pathForFile: (file) => webUtils.getPathForFile(file),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  trackVersion: (filePath) => ipcRenderer.invoke('audio:version', filePath),
  audioStream: (filePath) => ipcRenderer.invoke('audio:open', filePath),
  releaseAudio: (url) => ipcRenderer.send('audio:release', url),
  readMeta: (filePath) => ipcRenderer.invoke('meta:read', filePath),
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.invoke('state:save', state),
  setFullscreen: (on) => ipcRenderer.invoke('window:set-fullscreen', on),
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  windowClose: () => ipcRenderer.send('window:close'),
  onWindowMaximized: (callback) => {
    const subscription = { callback };
    maximizedSubscriptions.add(subscription);
    // A listener that arrives after the first report hears the state once all the same, and never
    // before this call has returned.
    if (isMaximized !== null) {
      queueMicrotask(() => {
        if (maximizedSubscriptions.has(subscription)) callback(isMaximized);
      });
    }
    return () => {
      maximizedSubscriptions.delete(subscription);
    };
  },
  openOutput: () => ipcRenderer.invoke('output:open'),
  closeOutput: () => ipcRenderer.invoke('output:close'),
  outputReady: () => ipcRenderer.send('output:ready'),
  onFilesOpened: (callback) => {
    filesOpenedCallback = callback;
    if (waitingFiles.length > 0) callback(waitingFiles);
    waitingFiles = [];
  },
  onFullscreenChanged: (callback) => ipcRenderer.on('window:fullscreen-changed', (_event, on) => callback(on)),
  onOutputClosed: (callback) => ipcRenderer.on('output:closed', () => callback()),
  smokeCapture: (name, target) => ipcRenderer.invoke('smoke:capture', name, target),
  smokeStep: (step) => ipcRenderer.send('smoke:step', step),
  smokeOutputKey: (key) => ipcRenderer.invoke('smoke:output-key', key),
  smokeFinish: (report) => ipcRenderer.invoke('smoke:finish', report),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (callback) => ipcRenderer.on('update:status-changed', (_event, status) => callback(status)),
  milkStatus: () => ipcRenderer.invoke('milk:status'),
  milkList: () => ipcRenderer.invoke('milk:list'),
  milkFailures: () => ipcRenderer.invoke('milk:failures'),
  milkLoad: (id) => ipcRenderer.invoke('milk:load', id),
  milkTextures: (names) => ipcRenderer.invoke('milk:textures', names),
  milkChooseFolder: () => ipcRenderer.invoke('milk:choose-folder'),
  milkResetFolder: () => ipcRenderer.invoke('milk:reset-folder'),
  onMilkStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('milk:status-changed', listener);
    return () => ipcRenderer.removeListener('milk:status-changed', listener);
  },
});

// MessagePorts cannot cross the context bridge; hand them to the page with window.postMessage.
ipcRenderer.on('output:port', (event) => {
  window.postMessage('subgrid:output-port', '*', event.ports);
});
