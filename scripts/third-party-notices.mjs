// Writes THIRD-PARTY-NOTICES.md from the licence files of every package that ships in the app.
// `--check` fails when the file is out of date.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'THIRD-PARTY-NOTICES.md');

/** Development dependencies whose code or files Vite bundles into the app. */
const BUNDLED = [
  '@assemblyscript/loader',
  '@fontsource-variable/tektur',
  '@fontsource/barlow',
  '@fontsource/barlow-semi-condensed',
  'three',
];

/** Source copies that were changed for SUBGRID. */
const VENDORED = ['butterchurn', 'eel-wasm'];

const APACHE_POINTER = 'Licensed under the Apache License, Version 2.0. The full text is at the end of this file.';

/** Apache packages that are published without a licence file. */
const APACHE_HOLDERS = { '@assemblyscript/loader': 'Daniel Wirtz and the AssemblyScript authors' };

function mitText(holder) {
  const butterchurn = readFileSync(path.join(ROOT, 'vendor/butterchurn/LICENSE'), 'utf8').replace(/\r\n/g, '\n');
  return butterchurn.replace(/^Copyright .*$/m, `Copyright (c) ${holder}`).trim();
}

function productionFolders() {
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  return Object.entries(lock.packages)
    .filter(([folder, entry]) => folder.startsWith('node_modules/') && !entry.dev && !entry.optional && !entry.peer)
    .map(([folder]) => folder);
}

/** npm allows the author as an object or as "Name <address> (site)". */
function authorName({ author }) {
  const text = typeof author === 'string' ? author : author?.name;
  return text?.replace(/\s*[<(].*$/, '').trim();
}

function licenceText(folder, info) {
  const file = readdirSync(path.join(ROOT, folder)).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
  if (file) return readFileSync(path.join(ROOT, folder, file), 'utf8').replace(/\r\n/g, '\n').trim();
  const holder = APACHE_HOLDERS[info.name] ?? authorName(info);
  if (info.license === 'Apache-2.0' && holder) return `Copyright ${holder}\n\n${APACHE_POINTER}`;
  if (info.license === 'MIT' && holder) return mitText(holder);
  throw new Error(`${info.name} (${info.license}) has no licence file and no usable author`);
}

function sectionFor(folder) {
  const info = JSON.parse(readFileSync(path.join(ROOT, folder, 'package.json'), 'utf8'));
  return { name: info.name, title: `${info.name} ${info.version} (${info.license})`, text: licenceText(folder, info) };
}

function render() {
  const folders = new Set([...productionFolders(), ...BUNDLED.map((name) => `node_modules/${name}`)]);
  const sections = [...folders].map(sectionFor).sort((a, b) => a.title.localeCompare(b.title));
  sections.unshift(...VENDORED.map((name) => ({
    title: `${name}, modified copy in vendor/${name} (MIT)`,
    text: readFileSync(path.join(ROOT, 'vendor', name, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n').trim(),
  })));
  const apache = readFileSync(path.join(ROOT, 'node_modules/typescript/LICENSE.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
  const parts = [
    '# Third-party notices',
    'SUBGRID contains the software and fonts below. Electron and Chromium come with their own notices, '
      + '`LICENSE.electron.txt` and `LICENSES.chromium.html`, in the program folder.',
    'This file is written by `npm run notices`.',
    ...sections.map(({ title, text }) => `## ${title}\n\n\`\`\`text\n${text}\n\`\`\``),
    `## Apache License 2.0\n\n\`\`\`text\n${apache}\n\`\`\``,
  ];
  return `${parts.join('\n\n')}\n`;
}

const text = render();
if (process.argv.includes('--check')) {
  if (!existsSync(OUTPUT) || readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n') !== text) {
    process.stderr.write('[notices] THIRD-PARTY-NOTICES.md is out of date: run npm run notices\n');
    process.exitCode = 1;
  } else process.stdout.write('[notices] up to date\n');
} else {
  writeFileSync(OUTPUT, text);
  process.stdout.write(`[notices] wrote ${path.relative(ROOT, OUTPUT)}\n`);
}
