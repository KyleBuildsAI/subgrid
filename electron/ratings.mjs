// Only the rated song belongs to SUBGRID. Keep the owner's other lines, columns and line ends intact.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const FILE = 'SUBGRID ratings.md';
const MAX_BYTES = 2 * 1024 * 1024;
const COLUMNS = ['Stars', 'Track', 'BPM', 'Note', 'Rated'];
const columnNames = COLUMNS.map((name) => name.toLowerCase());

function escapeCell(value) {
  return String(value).replace(/\r\n?|\n/g, ' ').replace(/[\\|]/g, '\\$&');
}

function readCell(cell = '') {
  return cell.trim().replace(/\\([\\|])/g, '$1');
}

/** Split only at unescaped bars. Keep cells raw so extra columns survive a change verbatim. */
function splitRow(line) {
  const text = line.replace(/\r?\n$/, '');
  const prefix = text.match(/^\s*\|/)?.[0] ?? '';
  const cells = [];
  let start = prefix.length;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
    } else if (text[index] === '|') {
      cells.push(text.slice(start, index));
      start = index + 1;
    }
  }
  const tail = text.slice(start);
  if (cells.length && !tail.trim()) return { cells, prefix, suffix: '|' + tail };
  if (tail) cells.push(tail);
  return { cells, prefix, suffix: '' };
}

function trackKey(track, caseSensitive) {
  if (caseSensitive) return track;
  return track.replaceAll('\\', '/').toLowerCase();
}

function findTable(lines, caseSensitive) {
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const names = splitRow(lines[index]).cells.map((cell) => cell.trim().toLowerCase());
    if (!columnNames.every((name) => names.includes(name))) continue;
    const divider = splitRow(lines[index + 1]).cells;
    if (divider.length !== names.length || !divider.every((cell) => /^:?-+:?$/.test(cell.trim()))) continue;

    // A handwritten row may end at Note. Shorter lines can be the owner's footer.
    const lastRequired = Math.max(...['stars', 'track', 'bpm', 'note'].map((name) => names.indexOf(name)));
    const rows = new Map();
    let end = index + 2;
    for (let position = end; position < lines.length; position += 1) {
      // Leave trailing blank lines with the footer unless another row follows.
      if (!lines[position].trim()) continue;
      const row = splitRow(lines[position]);
      const { cells } = row;
      if (cells.length <= lastRequired) break;
      const track = readCell(cells[names.indexOf('track')]);
      const key = trackKey(track, caseSensitive);
      if (track && !rows.has(key)) rows.set(key, { index: position, ...row, track });
      end = position + 1;
    }
    return { names, rows, end };
  }
  return null;
}

function readStars(value) {
  const number = /^([1-5])(?:\/5| stars)?$/i.exec(value);
  if (number) return Number(number[1]);
  if (/^1 star$/i.test(value)) return 1;
  if (/^★{1,5}$/.test(value)) return value.length;
  if (value.length === 5 && /^★+☆+$/.test(value)) return value.indexOf('☆');
  return 0;
}

function readRating(names, cells) {
  const cell = (name) => readCell(cells[names.indexOf(name)]);
  const bpm = Number(cell('bpm'));
  return {
    stars: readStars(cell('stars')),
    note: cell('note'),
    bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : null,
  };
}

export function parseRatings(text, caseSensitive = false) {
  const table = findTable(text.split('\n'), caseSensitive);
  if (!table) return {};
  const ratings = new Map();
  for (const { track, cells } of table.rows.values()) {
    ratings.set(track, readRating(table.names, cells));
  }
  return Object.fromEntries(ratings);
}

function makeRow(names, track, changes, date, previous) {
  const cells = previous ? previous.cells.slice() : [];
  while (cells.length < names.length) cells.push('  ');
  const set = (name, value) => {
    const index = names.indexOf(name);
    const left = index === 0 && previous?.prefix === '' ? '' : ' ';
    const right = index === cells.length - 1 && previous?.suffix === '' ? '' : ' ';
    cells[index] = left + escapeCell(value) + right;
  };
  if (!previous) set('track', track);
  if (changes.stars !== undefined) set('stars', changes.stars || '');
  if (changes.note !== undefined) set('note', changes.note);
  if (Number.isFinite(changes.bpm) && changes.bpm > 0) set('bpm', changes.bpm);
  set('rated', date);

  // Check raw cells. An unfamiliar star notation or an extra column still belongs to the owner.
  const metadata = ['track', 'bpm', 'rated'].map((name) => names.indexOf(name));
  if (!cells.some((cell, index) => !metadata.includes(index) && cell.trim())) return null;

  // An empty first or last cell needs an outer bar to keep its place on the next read.
  const prefix = previous?.prefix ?? '|';
  const suffix = previous?.suffix ?? '|';
  const opening = prefix || (cells[0].trim() ? '' : '|');
  const closing = suffix || (cells.at(-1).trim() ? '' : '|');
  return opening + cells.join('|') + closing;
}

/** Track is relative to the opened folder, using forward slashes even on Windows. */
export function updateRatings(text, folderName, track, changes, date, caseSensitive = false) {
  const lines = text.split(/(?<=\n)/);
  const table = findTable(lines, caseSensitive);
  const previous = table?.rows.get(trackKey(track, caseSensitive));
  const row = makeRow(table?.names ?? columnNames, track, changes, date, previous);
  if (row === null) {
    if (!previous) return text;
    lines.splice(previous.index, 1);
    return lines.join('');
  }

  if (!table) {
    const newline = text.match(/\r?\n/)?.[0] ?? '\n';
    const gap = !text || text === '\uFEFF' ? '' : text.endsWith('\n') ? newline : newline + newline;
    return text + gap + [
      `# RATINGS ${folderName} (${date}) from SUBGRID`,
      '',
      'Stars run from 1 to 5. A blank means the song has a note only.',
      '',
      `| ${COLUMNS.join(' | ')} |`,
      '| --- | --- | --- | --- | --- |',
      row,
      '',
    ].join(newline);
  }
  const ending = lines[previous?.index ?? table.end - 1].match(/\r?\n$/)?.[0];
  if (previous) {
    lines[previous.index] = row + (ending ?? '');
  } else if (ending) {
    lines.splice(table.end, 0, row + ending);
  } else {
    lines.push((lines[table.end - 2].endsWith('\r\n') ? '\r\n' : '\n') + row);
  }
  return lines.join('');
}

function checkSize(bytes) {
  if (bytes > MAX_BYTES) throw new Error('SUBGRID ratings.md is too large. Keep the file at 2 MB or less.');
}

async function readText(file) {
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw new Error(`${FILE} must be a regular file.`);
    checkSize(info.size);
    const bytes = await readFile(file);
    checkSize(bytes.length);
    // Keep the BOM and refuse to rewrite undecodable bytes as replacement characters.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

export async function readRatings(folder, caseSensitive = process.platform !== 'win32') {
  return parseRatings(await readText(path.join(folder, FILE)), caseSensitive);
}

/** Windows can hold the target briefly while indexing it. Never unlink the original to get around that. */
async function replaceFile(file, text) {
  const temp = `${file}.${randomUUID()}.tmp`;
  // POSIX rename can overwrite a read-only file when its directory is writable.
  // Keep an existing owner's restricted permissions on the replacement too.
  let mode;
  if (process.platform !== 'win32') {
    const info = await lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info) {
      if (!info.isFile() || !(info.mode & 0o222)) throw new Error('The ratings file is write-protected.');
      await access(file, constants.W_OK).catch(cause => {
        throw new Error('The ratings file is write-protected.', { cause });
      });
      mode = info.mode & 0o777;
    }
  }
  const handle = await open(temp, 'wx', mode);
  try {
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(temp, file);
        return;
      } catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        if (attempt >= 5) throw new Error('The ratings file is write-protected or open in another program.', { cause: error });
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
    }
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

const pending = new Map();

/** The page can still have edits queued behind a read. Give both queues one deadline. */
export async function waitForRatings(page = Promise.resolve()) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, 3000, false); });
  const drain = async () => {
    await page;
    // Each write reports its own error to the page. A failure must not skip the remaining folders.
    while (pending.size) await Promise.allSettled(pending.values());
    return true;
  };
  try {
    return await Promise.race([drain(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function localDate() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export async function writeRating(folder, track, changes, caseSensitive = process.platform !== 'win32') {
  const root = path.resolve(folder);
  const relative = path.relative(root, path.resolve(root, track));
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('The song must be inside the ratings folder.');
  }
  const save = async () => {
    const file = path.join(root, FILE);
    const text = await readText(file);
    const song = relative.split(path.sep).join('/');
    const updated = updateRatings(text, path.basename(root) || root, song, changes, localDate(), caseSensitive);
    if (updated !== text) {
      checkSize(Buffer.byteLength(updated));
      await replaceFile(file, updated);
    }
    // Match the next read even when removing a row exposes a later duplicate.
    const table = findTable(updated.split('\n'), caseSensitive);
    const row = table?.rows.get(trackKey(song, caseSensitive));
    return row ? readRating(table.names, row.cells) : { stars: 0, note: '', bpm: null };
  };
  // Each caller gets its own error. A failed write must not discard the next song's edit.
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const previous = pending.get(key) ?? Promise.resolve();
  const writing = previous.then(save, save);
  pending.set(key, writing);
  try {
    return await writing;
  } finally {
    if (pending.get(key) === writing) pending.delete(key);
  }
}
