// Electron entry. Install the window and dialog hooks before the real shell registers its scheme.
import { app, dialog, screen } from 'electron';
import path from 'node:path';
import { Driver } from './driver.ts';
import { ratings, settings } from './library.ts';
import { dj } from './dj.ts';

const out = process.env.SUBGRID_CHECK_OUT;
const pass = process.env.SUBGRID_CHECK;
if (!out || !pass || !process.send) throw new Error('Start with node scripts/app-check.mjs');
const send = process.send.bind(process);
const profile = path.join(out, 'profile');
const songs = path.join(out, 'Songs');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('appData', out);
app.setPath('crashDumps', out);
app.setAppLogsPath(out);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const realOutput = !!process.env.SUBGRID_CHECK_REAL_OUTPUT;
if (!realOutput) app.commandLine.appendSwitch('mute-audio');

/**
 * @param {Electron.BaseWindow | Electron.OpenDialogOptions} first
 * @param {Electron.OpenDialogOptions} [second]
 */
async function folderDialog(first, second) {
  const options = second ?? first;
  if (!('properties' in options) || !options.properties?.includes('openDirectory') || options.title !== 'Add a folder of tracks') {
    throw new Error('Unexpected file dialog');
  }
  return { canceled: false, filePaths: [songs] };
}
dialog.showOpenDialog = folderDialog;

/** @param {unknown} error */
function fail(error) {
  const message = error instanceof Error ? error.message : String(error);
  send({ line: 'FAIL ' + message.replace(/\s+/g, ' '), failed: true }, () => app.exit(1));
}

let operatorCreated = false;
app.on('browser-window-created', (_event, win) => {
  // The shell calls show() on ready-to-show. Substitute only for this window, without activating it.
  const edge = Math.max(...screen.getAllDisplays().map(({ bounds }) => bounds.x + bounds.width));
  win.setPosition(edge + 100, 0);
  win.setSkipTaskbar(true);
  win.webContents.setAudioMuted(!realOutput);
  win.show = () => win.showInactive();
  win.webContents.on('render-process-gone', (_event, details) => fail('Renderer stopped: ' + details.reason));
  win.webContents.on('preload-error', (_event, _file, error) => fail(error));
  win.webContents.once('did-fail-load', (_event, code, description) => fail(`Load failed ${code} ${description}`));
  // A pass that opens the output drives that window itself.
  if (operatorCreated) return;
  operatorCreated = true;
  win.once('ready-to-show', () => {
    const driver = new Driver(win, out, realOutput);
    async function run() {
      await driver.start(edge);
      if (pass !== 'restart' && pass !== 'snap') await driver.openFolder();
      if (pass === 'snap') await (await import('./snap.ts')).snap(driver);
      else if (pass === 'shortcuts') await (await import('./shortcuts.ts')).shortcuts(driver);
      else if (pass === 'dj') await dj(driver);
      else if (pass === 'ratings') await ratings(driver);
      else await settings(driver, pass === 'restart');
      send({ finished: true }, () => app.exit(0));
    }
    run().catch(async (error) => {
      try {
        await driver.capture('failure');
        send({ line: await driver.audioClock() });
      } catch (captureError) {
        process.stderr.write(`Could not save the failure picture: ${captureError}\n`);
      }
      fail(error);
    });
  });
});

// Finish loading the entry before waiting for app readiness.
const main = '../../electron/main.mjs';
await import(main);
