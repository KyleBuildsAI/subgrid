// Assemble verified downloads for a single GitHub release. No network or publishing.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { dump, load } = require('js-yaml');
const { version } = require('../package.json');

async function describe(file) {
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.size > 0, 'Expected a nonempty regular file at ' + file);
  const sha256 = createHash('sha256');
  const sha512 = createHash('sha512');
  for await (const chunk of createReadStream(file)) {
    sha256.update(chunk);
    sha512.update(chunk);
  }
  return { sha256: sha256.digest('hex'), sha512: sha512.digest('base64'), size: stat.size };
}

function verifyFeed(folder, name, info) {
  const source = load(readFileSync(path.join(folder, name), 'utf8'));
  assert.equal(source.version, version, name);
  assert.equal(source.path, info.url, name);
  assert.equal(source.sha512, info.sha512, name);
  const entry = source.files.find(file => file.url === info.url);
  assert.equal(entry?.size, info.size, name);
  assert.equal(entry.sha512, info.sha512, name);
  return entry;
}

export async function collectRelease(windows, native, output, commit) {
  assert.match(commit, /^[a-f0-9]{40}$/, 'Pass the complete public build commit');
  // Never overwrite an earlier build or publish a directory containing stale files.
  mkdirSync(output);
  const sums = [];
  const save = async (folder, url, expected) => {
    const target = path.join(output, url);
    const source = path.join(folder, url);
    assert(lstatSync(source).isFile(), url);
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    const { sha256, sha512, size } = await describe(target);
    if (expected !== undefined) assert.equal(sha256, expected, url);
    sums.push(sha256 + ' *' + url);
    return { url, sha512, size };
  };
  const feed = async (name, files) => {
    const { url: primary, sha512 } = files[0];
    const text = dump({ version, files, path: primary, sha512, releaseDate: new Date().toISOString() }, { lineWidth: -1 });
    writeFileSync(path.join(output, name), text, { flag: 'wx' });
    sums.push(createHash('sha256').update(text).digest('hex') + ' *' + name);
  };
  const prefix = 'SUBGRID-' + version;
  const setup = await save(windows, 'SUBGRID-Setup-' + version + '.exe');
  await save(windows, setup.url + '.blockmap');
  await save(windows, prefix + '-portable.exe');
  await save(windows, 'latest.yml');
  verifyFeed(output, 'latest.yml', setup);

  // The two Mac jobs write the same feed name. Each Linux pair shares a name too.
  // Validate job provenance and downloaded bytes before combining any metadata.
  const bundle = async (kind, arch, filename) => {
    const dir = path.join(native, 'subgrid-' + kind + '-' + arch);
    const check = JSON.parse(readFileSync(path.join(dir, 'package-check.json'), 'utf8'));
    assert.equal(check.version, version, dir);
    assert.equal(check.platform, kind === 'mac' ? 'darwin' : 'linux', dir);
    assert.equal(check.arch, arch, dir);
    assert.equal(check.commit, commit, dir);
    assert.equal(check.files.length, 1, dir);
    assert.equal(check.files[0].name, filename, dir);
    assert.match(check.files[0].sha256, /^[a-f0-9]{64}$/);
    return save(dir, filename, check.files[0].sha256);
  };
  const mac = [];
  for (const arch of ['x64', 'arm64']) {
    mac.push(await bundle('mac', arch, prefix + '-mac-' + arch + '.dmg'));
    const image = await bundle('appimage', arch, prefix + '-linux-' + (arch === 'x64' ? 'x86_64' : arch) + '.AppImage');
    const deb = await bundle('deb', arch, prefix + '-linux-' + (arch === 'x64' ? 'amd64' : arch) + '.deb');
    const channel = arch === 'x64' ? 'latest-linux.yml' : 'latest-linux-arm64.yml';
    const entry = verifyFeed(path.join(native, 'subgrid-appimage-' + arch), channel, image);
    assert(Number.isSafeInteger(entry.blockMapSize) && entry.blockMapSize > 0 && entry.blockMapSize < image.size, channel);
    image.blockMapSize = entry.blockMapSize;
    await feed(channel, [image, deb]);
  }
  await feed('latest-mac.yml', mac);
  const manifest = sums.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n') + '\n';
  writeFileSync(path.join(output, 'SHA256SUMS.txt'), manifest, { flag: 'wx' });
  return sums.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 6) throw new Error('Usage: node scripts/collect-release.mjs <Windows dir> <native artifacts dir> <new output dir> <public build SHA>');
  const count = await collectRelease(...process.argv.slice(2));
  console.log('Checked ' + count + ' release files and wrote SHA256SUMS.txt for ' + version);
}
