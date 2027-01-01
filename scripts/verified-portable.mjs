// A local, separately named player for review. Never publish or replace an installed copy.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'vite';
import { load } from 'js-yaml';

if (process.platform !== 'win32') throw new Error('Build the Windows portable preview on Windows.');
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const { build, Platform, Arch } = createRequire(import.meta.url)('electron-builder');
const base = load(readFileSync('electron-builder.yml', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const parent = path.join('.scratch', 'rebuild');
mkdirSync(parent, { recursive: true });
const folder = mkdtempSync(path.join(parent, 'verified-'));
const dist = path.join(folder, 'dist');
const productName = 'SUBGRID Preview';
const version = pkg.version + (pkg.version.includes('-') ? '.preview.1' : '-preview.1');

console.log('Preview directory', folder);
process.env.VITE_VERIFIED_ONLY = '1';
await bundle({ build: { outDir: dist } });
// Loading a config file avoids merging files from an older dist directory.
const config = path.resolve(folder, 'preview.json');
writeFileSync(config, JSON.stringify({
  ...base,
  extends: null,
  appId: 'app.subgrid.player.preview',
  productName,
  extraMetadata: { name: 'subgrid-preview', productName, version },
  directories: { ...base.directories, output: path.join(folder, 'package') },
  files: [{ from: dist, to: 'dist', filter: ['**/*'] }, ...base.files.filter(item => item !== 'dist/**')],
  fileAssociations: [],
  win: { ...base.win, target: [{ target: 'portable', arch: ['x64'] }] },
  portable: { artifactName: 'SUBGRID-${version}-portable.${ext}' },
}, null, 2), { flag: 'wx' });
const artifacts = await build({
  targets: Platform.WINDOWS.createTarget(['portable'], Arch.x64),
  publish: 'never',
  config,
});
for (const file of artifacts) console.log('Preview artifact', file);
