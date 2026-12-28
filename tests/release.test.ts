import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');
const { load } = require('js-yaml');
const script = new URL('../scripts/collect-release.mjs', import.meta.url).href;
const { collectRelease } = await import(/* @vite-ignore */ script);
const commit = 'a'.repeat(40);
const prefix = 'SUBGRID-' + version;
const sum = (data: Buffer) => createHash('sha256').update(data).digest('hex');
let dir: string;
let output: string;
const collect = () => collectRelease(dir, dir, output, commit);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'subgrid-release-'));
  output = path.join(dir, 'assembled');
  const write = (folder: string, name: string, channel?: string) => {
    const data = Buffer.from('Fixture ' + name);
    writeFileSync(path.join(folder, name), data);
    if (channel) {
      const sha512 = createHash('sha512').update(data).digest('base64');
      const files = [{ url: name, sha512, size: data.length, blockMapSize: 5 }];
      writeFileSync(path.join(folder, channel), JSON.stringify({ version, files, path: name, sha512 }));
    }
    return { name, sha256: sum(data) };
  };
  const setup = 'SUBGRID-Setup-' + version + '.exe';
  write(dir, setup, 'latest.yml');
  write(dir, setup + '.blockmap');
  write(dir, prefix + '-portable.exe');
  for (const arch of ['x64', 'arm64']) {
    const linux = prefix + '-linux-';
    const x64 = arch === 'x64';
    const bundles = {
      mac: prefix + '-mac-' + arch + '.dmg',
      deb: linux + (x64 ? 'amd64' : arch) + '.deb',
      appimage: linux + (x64 ? 'x86_64' : arch) + '.AppImage',
    };
    for (const [kind, filename] of Object.entries(bundles)) {
      const folder = path.join(dir, 'subgrid-' + kind + '-' + arch);
      mkdirSync(folder);
      const platform = kind === 'mac' ? 'darwin' : 'linux';
      const channel = x64 ? 'latest-linux.yml' : 'latest-linux-arm64.yml';
      const files = [write(folder, filename, kind === 'appimage' ? channel : undefined)];
      writeFileSync(path.join(folder, 'package-check.json'), JSON.stringify({ commit, files, version, arch, platform }));
    }
  }
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('keeps AppImage block maps and architecture-specific feeds, with checksums for every download', async () => {
  expect(await collect()).toBe(13);
  const read = (name: string) => readFileSync(path.join(output, name), 'utf8');
  for (const suffix of ['', '-arm64']) {
    const feed = load(read('latest-linux' + suffix + '.yml'));
    expect(feed.path).toBe(feed.files[0].url);
    expect(feed.files[0].blockMapSize).toBe(5);
    expect(feed.files[0].url).toBe(prefix + '-linux-' + (suffix ? 'arm64' : 'x86_64') + '.AppImage');
    expect(feed.files[1].url).toBe(prefix + '-linux-' + (suffix ? 'arm64' : 'amd64') + '.deb');
  }
  expect(load(read('latest-mac.yml')).files.map((file: { url: string }) => file.url)).toEqual([
    prefix + '-mac-x64.dmg', prefix + '-mac-arm64.dmg',
  ]);
  const sums = read('SHA256SUMS.txt').trim().split('\n');
  expect(readdirSync(output)).toHaveLength(14);
  expect(new Set(sums).size).toBe(13);
  for (const line of sums) {
    const [digest, file] = line.split(' *');
    expect(sum(readFileSync(path.join(output, file)))).toBe(digest);
  }
  await expect(collect()).rejects.toThrow(/EEXIST/);
});

it('rejects artifacts from another commit and same-size corrupted payloads', async () => {
  await expect(collectRelease(dir, dir, output, 'b'.repeat(40))).rejects.toThrow();
  expect(readdirSync(output)).not.toContain('SHA256SUMS.txt');
  output += '-damaged';
  const file = path.join(dir, 'subgrid-mac-x64', prefix + '-mac-x64.dmg');
  writeFileSync(file, Buffer.alloc(readFileSync(file).length));
  await expect(collect()).rejects.toThrow(/mac-x64/);
  expect(readdirSync(output)).not.toContain('SHA256SUMS.txt');
});

it('rejects a mismatched Windows installer and a changed AppImage block map entry', async () => {
  const setup = path.join(dir, 'SUBGRID-Setup-' + version + '.exe');
  const original = readFileSync(setup);
  writeFileSync(setup, 'damaged');
  await expect(collect()).rejects.toThrow(/latest.yml/);
  writeFileSync(setup, original);
  output += '-map';
  const file = path.join(dir, 'subgrid-appimage-x64', 'latest-linux.yml');
  const info = load(readFileSync(file, 'utf8'));
  info.files[0].blockMapSize = -1;
  writeFileSync(file, JSON.stringify(info));
  await expect(collect()).rejects.toThrow(/latest-linux.yml/);
});
