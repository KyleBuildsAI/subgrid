// electron-builder afterPack hook. Electron's macOS bundle supplies a SwiftShader ICD,
// but its ANGLE backend looks for the Vulkan loader inside the same framework.
// Install it before signing so no test or user has to modify the sealed app.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants, copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const tag = 'vulkan-sdk-1.4.370.0';
const sources = {
  'Vulkan-Headers': 'e5c30210ffe513138552c12f5e3cc98224c9982df6ed93a4b7c76e7a8524ac1e',
  'Vulkan-Loader': '9cee8f35624609197e5d9893867bd49b6be2c527099925bf782c916883abaff3',
};

module.exports = async function macRuntime({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return;
  assert.equal(process.platform, 'darwin', 'Build Mac packages on the target Mac architecture.');
  const app = path.join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents');
  const libs = path.join(app, 'Frameworks/Electron Framework.framework/Versions/A/Libraries');
  const loader = path.join(libs, 'libvulkan.dylib');
  if (existsSync(loader)) return;
  assert(existsSync(path.join(libs, 'libvk_swiftshader.dylib')), 'Missing Electron graphics driver');
  const temp = mkdtempSync(path.join(tmpdir(), 'subgrid-vulkan-'));
  const run = (name, args) => execFileSync(name, args, { cwd: temp, stdio: 'inherit' });
  try {
    const prefix = path.join(temp, 'out');
    for (const [name, sha256] of Object.entries(sources)) {
      const file = name + '.tar.gz';
      const root = path.join(temp, name + '-' + tag);
      const url = 'https://github.com/KhronosGroup/' + name + '/archive/refs/tags/' + tag + '.tar.gz';
      run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', '--output', file, url]);
      assert.equal(createHash('sha256').update(readFileSync(path.join(temp, file))).digest('hex'), sha256, name);
      run('tar', ['-xzf', file]);
      const build = name + '-build';
      const options = name === 'Vulkan-Headers'
        ? ['-DVULKAN_HEADERS_ENABLE_TESTS=OFF', '-DVULKAN_HEADERS_ENABLE_MODULE=OFF']
        : ['-DBUILD_TESTS=OFF'];
      run('cmake', ['-S', root, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX=' + prefix,
        '-DCMAKE_PREFIX_PATH=' + prefix, ...options]);
      run('cmake', ['--build', build, '--target', 'install', '--parallel', '3']);
      const notices = path.join(app, 'Resources', name);
      cpSync(path.join(root, 'LICENSES'), path.join(notices, 'LICENSES'), { recursive: true });
      const license = name === 'Vulkan-Headers' ? 'LICENSE.md' : 'LICENSE.txt';
      copyFileSync(path.join(root, license), path.join(notices, license));
      writeFileSync(path.join(notices, 'SOURCE.txt'), name + ' ' + tag + '\n' + url + '\nSHA-256 ' + sha256 + '\n');
    }
    copyFileSync(path.join(prefix, 'lib', 'libvulkan.dylib'), loader, constants.COPYFILE_EXCL);
    run('lipo', [loader, '-verify_arch', process.arch === 'arm64' ? 'arm64' : 'x86_64']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};
