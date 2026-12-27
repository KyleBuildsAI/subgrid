// Node-API works across the build Node version and Electron's embedded Node.
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';

if (process.platform === 'win32') {
  const binary = statSync('native/build/Release/snap.node', { throwIfNoEntry: false });
  if (!binary || ['native/snap.cc', 'native/binding.gyp'].some(file => statSync(file).mtimeMs > binary.mtimeMs)) {
    const gyp = createRequire(import.meta.url).resolve('node-gyp/bin/node-gyp.js');
    const result = spawnSync(process.execPath, [gyp, 'rebuild', '--directory=native'], { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
