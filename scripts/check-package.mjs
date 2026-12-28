// Host-native checks. The Debian test targets an actual install on an ephemeral runner.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { load } = require('js-yaml');
const { extractFile } = require('@electron/asar');
const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, 'release');
const { version } = require('../package.json');
const { platform, arch } = process;
const artifacts = readdirSync(out).filter(name => name.includes(version));
const checks = [];
const data = (name) => readFileSync(path.join(out, name));
const packageFor = ext => {
  const matches = artifacts.filter(name => name.endsWith(ext));
  assert.equal(matches.length, 1, 'expected one ' + ext + ' for ' + version);
  return path.join(out, matches[0]);
};
const run = (command, args, extra = {}) => execFileSync(command, args, {
  cwd: root, stdio: 'inherit', timeout: 460_000, ...extra,
});
function checkBundle(directory) {
  assert(!existsSync(path.join(directory, 'snap.node')), 'Snap belongs to Windows only');
  const config = load(readFileSync(path.join(directory, 'app-update.yml'), 'utf8'));
  assert.equal(config.provider, 'github');
  assert.equal(config.owner, 'KyleBuildsAI');
  assert.equal(config.repo, 'subgrid');
  for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    assert(readFileSync(path.join(root, file)).equals(readFileSync(path.join(directory, file))), file);
  }
  const archive = path.join(directory, 'app.asar');
  assert.equal(JSON.parse(extractFile(archive, 'package.json')).version, version);
  for (const file of ['electron/main.mjs', 'electron/desktop.mjs', 'dist/index.html']) {
    assert(extractFile(archive, file).equals(readFileSync(path.join(root, file))), file);
  }
}
function launch(exe) {
  const mode = exe.endsWith('.AppImage') ? 'install' : 'manual';
  const args = [process.execPath, 'scripts/smoke.mjs', '--desktop', '--software', '--exe', exe, '--update=' + mode];
  if (process.env.GITHUB_ACTIONS === 'true') args.push('--virtual-display');
  if (platform === 'linux') {
    run('xvfb-run', ['-a', '-s', '-screen 0 2560x1080x24', ...args], {
      env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1', LIBGL_ALWAYS_SOFTWARE: '1' },
    });
  } else {
    run(args[0], args.slice(1));
    // A second cold launch exercises native Finder open-file events without argv paths.
    run(args[0], [...args.slice(1), '--finder']);
  }
}
function checkMac(temp) {
  const dmg = packageFor('.dmg');
  const mount = path.join(temp, 'volume');
  const app = path.join(temp, 'SUBGRID.app');
  run('hdiutil', ['verify', dmg]);
  run('hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-mountpoint', mount]);
  try {
    run('ditto', [path.join(mount, 'SUBGRID.app'), app]);
  } finally {
    run('hdiutil', ['detach', mount]);
  }
  const exe = path.join(app, 'Contents/MacOS/SUBGRID');
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  run('lipo', [exe, '-verify_arch', arch === 'arm64' ? 'arm64' : 'x86_64']);
  const plist = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')]));
  assert.equal(plist.CFBundleIdentifier, 'app.subgrid.player');
  assert(plist.CFBundleDocumentTypes.some(t => t.CFBundleTypeExtensions?.includes('flac')));
  const resources = path.join(app, 'Contents/Resources');
  const loader = path.join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libvulkan.dylib');
  run('lipo', [loader, '-verify_arch', arch === 'arm64' ? 'arm64' : 'x86_64']);
  for (const name of ['Vulkan-Headers', 'Vulkan-Loader']) {
    assert(existsSync(path.join(resources, name, 'LICENSES/Apache-2.0.txt')));
  }
  checkBundle(resources);
  launch(exe);
  checks.push(path.basename(dmg));
}
function checkDebian(temp) {
  const deb = packageFor('.deb');
  assert.equal(execFileSync('dpkg-deb', ['-f', deb, 'Architecture'], { encoding: 'utf8' }).trim(), arch === 'arm64' ? 'arm64' : 'amd64');
  const debRoot = path.join(temp, 'debian');
  run('dpkg-deb', ['-x', deb, debRoot]);
  const entry = readFileSync(path.join(debRoot, 'usr/share/applications/subgrid.desktop'), 'utf8');
  assert.match(entry, /^Exec=.*%[UF]/m);
  assert.match(entry, /audio\/flac/);
  const debApp = path.join(debRoot, 'opt/SUBGRID');
  checkBundle(path.join(debApp, 'resources'));
  const installed = '/opt/SUBGRID';
  for (const f of ['subgrid', 'resources/app.asar', 'resources/app-update.yml']) {
    assert(readFileSync(path.join(installed, f)).equals(readFileSync(path.join(debApp, f))), f);
  }
  assert.equal(readFileSync(path.join(installed, 'resources/package-type'), 'utf8').trim(), 'deb');
  assert.equal(readFileSync('/usr/share/applications/subgrid.desktop', 'utf8'), entry);
  launch('/usr/bin/subgrid');
  checks.push(path.basename(deb));
}

function checkAppImage(temp) {
  const image = packageFor('.AppImage');
  // Inspect the actual image and then run its own launcher without requiring a FUSE mount.
  run(image, ['--appimage-extract', 'resources/*'], { cwd: temp, stdio: ['ignore', 'ignore', 'inherit'] });
  checkBundle(path.join(temp, 'squashfs-root/resources'));
  launch(image);
  checks.push(path.basename(image));
}

if (platform !== 'darwin' && platform !== 'linux') throw new Error('Use this check on macOS or Linux.');
const temp = mkdtempSync(path.join(out, 'package-test-'));
try {
  const kind = process.argv[2];
  if (platform === 'darwin' && kind === 'mac') checkMac(temp);
  else if (platform === 'linux' && kind === 'deb') checkDebian(temp);
  else if (platform === 'linux' && kind === 'appimage') checkAppImage(temp);
  else throw new Error('Pass mac, deb or appimage on the corresponding system.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
const result = { version, platform, arch, commit: process.env.GITHUB_SHA,
  files: checks.map(name => ({ name, sha256: createHash('sha256').update(data(name)).digest('hex') })) };
writeFileSync(path.join(out, 'package-check.json'), JSON.stringify(result, null, 2) + '\n');
console.log('[package] verified', result);
