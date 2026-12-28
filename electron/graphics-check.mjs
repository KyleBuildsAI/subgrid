// Runs only in the isolated package check on a virtual Mac. This window uses
// Electron's sandbox with no preload, SUBGRID page, shaders or audio attached.
import { BrowserWindow } from 'electron';

export async function graphicsControl(trackConsole) {
  const window = new BrowserWindow({
    width: 320, height: 240, show: false, frame: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  trackConsole(window, 'control');
  const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><body></body>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  window.showInactive();
  const name = await window.webContents.executeJavaScript(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    document.body.append(canvas);
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('Control could not create WebGL 2.');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const driver = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    const pixel = new Uint8Array(4);
    for (let i = 0; i < 8; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const green = i % 2;
      gl.clearColor(1 - green, green, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (gl.getError() || pixel[0] !== 255 * (1 - green) || pixel[1] !== 255 * green || pixel[2] || pixel[3] !== 255) {
        throw new Error('Control returned the wrong WebGL pixel.');
      }
    }
    return driver;
  })()`);
  if (!/SwiftShader/i.test(name)) throw new Error('Expected SwiftShader for the isolated control, got ' + name);
  console.log('[smoke] WebGL control verified eight frames on', name);
  return window;
}
