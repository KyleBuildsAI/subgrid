// Ask the actual HWND, from a separate process so Electron can answer the synchronous message.
// No desktop input, system setting changes or attempts to choose a layout.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { BrowserWindow } from 'electron';
import { Driver, until } from './driver.ts';

const hitTest = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class CaptionTest {
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref System.Drawing.Point pt);
    [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    public static int Hit(IntPtr h, uint owner, int x, int y) {
        SetThreadDpiAwarenessContext((IntPtr)(-4)); // per-monitor aware physical pixels like Electron
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        var p = new System.Drawing.Point(x, y);
        if (pid != owner || !ClientToScreen(h, ref p)) throw new Exception("Wrong window");
        return (int)SendMessageW(h, 0x84, IntPtr.Zero, (IntPtr)((p.Y << 16) | (p.X & 65535)));
    }
}
'@ -ReferencedAssemblies System.Drawing
foreach ($pt in (ConvertFrom-Json $env:SUBGRID_POINTS)) {
    [CaptionTest]::Hit([IntPtr][long]$env:SUBGRID_HWND, $env:SUBGRID_OWNER, $pt.x, $pt.y)
}
`;

type Point = { x: number; y: number };
async function probe(driver: Driver, points: Point[]) {
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hitTest], {
    windowsHide: true, timeout: 30000, env: {
      ...process.env, SUBGRID_POINTS: JSON.stringify(points), SUBGRID_OWNER: String(process.pid),
      SUBGRID_HWND: String(driver.win.getNativeWindowHandle().readBigUInt64LE()),
    },
  });
  return stdout.trim().split(/\s+/).map(Number);
}

async function caption(driver: Driver, name: string) {
  const points = await Promise.all(['minimise', 'maximise', 'close'].map(id => driver.box('.win-btn.is-' + id)));
  await driver.step(name + ' native caption', async () => {
    const hits = await probe(driver, points);
    assert.deepEqual(hits, [1, 9, 1], name + ' expected HTCLIENT, HTMAXBUTTON, HTCLIENT');
    return 'only Maximise reports HTMAXBUTTON';
  });
  return points;
}

export async function snap(driver: Driver) {
  assert.equal(process.platform, 'win32');
  await caption(driver, 'Operator');
  const full = await driver.read(() => innerWidth);
  driver.win.setContentSize(1280, 760);
  const compact = driver.win.getContentBounds().width;
  assert(compact < full, 'Window should shrink to its minimum');
  await until('compact width', () => driver.read(() => innerWidth), w => w === compact);
  await caption(driver, 'Compact');
  await driver.step('Open output', async () => {
    const button = 'button[title^="Open a clean visuals"]';
    await driver.click(button);
    await until('output linked', () => driver.attribute(button, 'class'), value => !!value?.includes('is-on'), 12000);
    return 'linked';
  });
  const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('view=output'));
  assert(win && !win.isFocused());
  const output = new Driver(win, driver.out, false);
  await output.visible('.output');
  let x = 100;
  const wake = () => output.mouse('mouseMove', { x: x = 201 - x, y: 100 });
  wake();
  await output.visible('.win-btn.is-maximise');
  const moving = setInterval(wake, 400);
  let points;
  try {
    points = await caption(output, 'Output');
  } finally {
    clearInterval(moving);
  }
  await output.step('Output asleep', async () => {
    await pause(2250);
    await output.visible('.win-btn.is-maximise', false);
    const hits = await probe(output, points);
    assert.deepEqual(hits, [1, 1, 1]);
    output.win.close();
    return 'all three former caption positions report HTCLIENT';
  });
}
