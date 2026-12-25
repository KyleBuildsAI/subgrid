// A MilkDrop preset folder as a library: scan, stable ids, conversion on demand with a disk cache,
// background fill and textures. Files are read in place and never copied. No Electron imports, so
// scripts and tests drive the same code as the shell.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { ConversionQueue } from './conversion-queue.mjs';
import { imageSize } from './image-size.mjs';
import { MILK_CONVERTER_VERSION, presetCacheKey, presetId } from './preset-keys.mjs';

const PRESET_EXTENSION = '.milk';
const MAX_PRESET_BYTES = 1024 * 1024;
const MAX_TEXTURE_BYTES = 16 * 1024 * 1024;
/** A small file can hold a huge picture: 8192 pixels a side already take 256 MB once decoded. */
const MAX_TEXTURE_SIDE = 8192;
const MAX_PRESETS = 20000;
const MAX_FOLDERS = 5000;
const MAX_DEPTH = 8;
const MAX_TEXTURES = 512;
const MAX_TEXTURE_NAMES = 64;
const STAT_BATCH = 64;
/** Worker threads for the background fill: a quarter of the cores, three at most. A request from the page shares them. */
const WORKERS = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 4)));
/** One preset more than there are workers is in hand, so no worker waits for a file to be read or a result to be written. */
const FILL_LANES = WORKERS + 1;
const STATUS_INTERVAL_MS = 100;
const INDEX_INTERVAL_MS = 2000;
/** Image types the page can decode, in the order MilkDrop prefers when two files share a name. */
const TEXTURE_TYPES = [
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.bmp', 'image/bmp'],
];
/** MilkDrop's sampler_randNN and sampler_randNN_<prefix>: any texture, or any whose name starts with the prefix. */
const RANDOM_TEXTURE = /^rand\d\d(?:_(.+))?$/;
const KEY_LENGTH = 64;
const CACHE_FILE = /^[0-9a-f]{64}\.json$/;
const TEMP_FILE = /^[0-9a-f]{64}\.tmp$/;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** @typedef {{ folder: string | null, source: 'wacup' | 'custom' | 'none', total: number, converted: number, failed: number, busy: boolean }} MilkLibraryStatus */
/** @typedef {{ id: string, name: string, group: string }} MilkPresetEntry */
/** @typedef {MilkPresetEntry & { file: string, size: number, mtimeMs: number }} ScannedPreset */

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[subgrid] ${path.basename(file)} could not be read: ${error.message}`);
    return null;
  }
}

function parseJson(text, file) {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    console.warn(`[subgrid] ${path.basename(file)} is damaged and will be rebuilt: ${error.message}`);
    return null;
  }
}

async function writeAtomic(file, text) {
  const temp = `${file.replace(/\.json$/, '')}.tmp`;
  await writeFile(temp, text, 'utf8');
  await rename(temp, file);
}

/** Yields so that a long loop of small steps never holds the thread for long. */
const breathe = () => new Promise((resolve) => setImmediate(resolve));

export class MilkLibrary extends EventEmitter {
  #cacheDir;
  #indexFile;
  #settingsFile;
  #defaultFolder;
  #overrideFolder;
  #useSavedFolder;
  #queue = new ConversionQueue({ workers: WORKERS });

  #folder = null;
  #folderReal = null;
  #source = 'none';
  /** @type {Map<string, ScannedPreset>} */
  #entries = new Map();
  /** @type {ScannedPreset[]} */
  #order = [];
  /** @type {Map<string, { file: string, mime: string }>} */
  #textures = new Map();
  #texturesReal = null;
  #textureSizes = {};
  #textureSignature = '';
  /** Outcome per preset id: the cache key ('' when nothing was cached) and the message of a failed conversion. */
  #records = new Map();
  #converted = 0;
  #failed = 0;
  #busy = false;

  #cacheNames = new Set();
  /** Conversions under way, by scanned preset. A new scan makes new objects, so folders never share one. */
  #inFlight = new Map();
  #generation = 0;
  #opening = Promise.resolve();
  #indexWrites = Promise.resolve();
  #indexSavedAt = 0;
  #statusTimer = null;
  #cacheWarned = false;
  #disposed = false;

  /**
   * @param {object} options
   * @param {string} options.userDataDir where the cache and the folder setting live
   * @param {string | null} [options.defaultFolder] folder used when nothing was chosen and it exists (the WACUP presets)
   * @param {string | null} [options.overrideFolder] folder for this run only; wins over everything and is not saved
   * @param {boolean} [options.useSavedFolder] false ignores a folder saved by an earlier run
   */
  constructor({ userDataDir, defaultFolder = null, overrideFolder = null, useSavedFolder = true }) {
    super();
    this.#cacheDir = path.join(userDataDir, 'milk-cache');
    this.#indexFile = path.join(this.#cacheDir, 'index.json');
    this.#settingsFile = path.join(userDataDir, 'milk.json');
    this.#defaultFolder = defaultFolder;
    this.#overrideFolder = overrideFolder;
    this.#useSavedFolder = useSavedFolder;
  }

  /** Picks the folder, scans it and starts filling the cache in the background. Resolves once the list is known. */
  start() {
    return this.#reopen(async () => {
      const settings = this.#useSavedFolder ? parseJson(await readText(this.#settingsFile), this.#settingsFile) : null;
      return this.#pickFolder(typeof settings?.folder === 'string' ? settings.folder : null);
    });
  }

  /** @returns {Promise<MilkLibraryStatus>} */
  async status() {
    await this.#opening;
    return this.#status();
  }

  /** @returns {Promise<MilkPresetEntry[]>} presets of the folder, root first, then by subfolder and name */
  async list() {
    await this.#opening;
    return this.#order.map(({ id, name, group }) => ({ id, name, group }));
  }

  /**
   * Presets that could not be converted, with the converter's message.
   * @returns {Promise<(MilkPresetEntry & { message: string })[]>}
   */
  async failures() {
    await this.#opening;
    const failed = [];
    for (const { id, name, group } of this.#order) {
      const message = this.#records.get(id)?.error;
      if (message !== undefined) failed.push({ id, name, group, message });
    }
    return failed;
  }

  /**
   * Converted preset for an id from list(). Anything else is refused: the caller never supplies a path.
   * @param {unknown} id
   * @returns {Promise<{ preset: Record<string, unknown>, flags: object, textures: string[] }>}
   */
  async load(id) {
    await this.#opening;
    const entry = typeof id === 'string' ? this.#entries.get(id) : undefined;
    if (!entry) throw new Error('Unknown preset.');
    const outcome = await this.#convert(entry, true);
    if (outcome.error !== undefined) throw new Error(outcome.error);
    return JSON.parse(outcome.json);
  }

  /**
   * Texture files for the given names, looked up in the textures folder only. Unknown names are left out.
   * @param {unknown} names lower-case names without extension; randNN[_prefix] picks a random texture
   * @returns {Promise<{ name: string, bytes: Uint8Array, mime: string }[]>}
   */
  async textures(names) {
    await this.#opening;
    if (!Array.isArray(names)) return [];
    const wanted = [...new Set(names.filter((name) => typeof name === 'string').map((name) => name.toLowerCase()))];
    const files = [];
    for (const name of wanted.slice(0, MAX_TEXTURE_NAMES)) {
      const texture = this.#findTexture(name);
      const bytes = texture ? await this.#readTexture(texture.file) : null;
      if (bytes) files.push({ name, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), mime: texture.mime });
    }
    return files;
  }

  /**
   * Uses the given folder from now on and remembers it.
   * @param {string} folder
   * @returns {Promise<MilkLibraryStatus>}
   */
  async chooseFolder(folder) {
    const chosen = path.resolve(folder);
    if (!(await isDirectory(chosen))) throw new Error('That folder cannot be opened.');
    await this.#saveSetting(chosen);
    this.#overrideFolder = null;
    await this.#reopen(async () => ({ folder: chosen, source: 'custom' }));
    return this.#status();
  }

  /**
   * Forgets the chosen folder and goes back to auto-detection.
   * @returns {Promise<MilkLibraryStatus>}
   */
  async resetFolder() {
    await this.#saveSetting(null);
    this.#overrideFolder = null;
    await this.#reopen(() => this.#pickFolder(null));
    return this.#status();
  }

  /** Resolves when the background fill of the current folder has finished. */
  async idle() {
    await this.#opening;
    if (!this.#busy) return;
    await new Promise((resolve) => {
      const check = (status) => {
        if (status.busy) return;
        this.off('status', check);
        resolve();
      };
      this.on('status', check);
    });
  }

  /** Stops the worker and writes the index. Conversions still running are dropped, not recorded as failures. */
  async dispose() {
    this.#disposed = true;
    this.#generation += 1;
    clearTimeout(this.#statusTimer);
    await this.#queue.dispose();
    await this.#saveIndex();
  }

  // --- folder selection -------------------------------------------------------------------

  async #pickFolder(saved) {
    if (this.#overrideFolder && (await isDirectory(this.#overrideFolder))) return { folder: this.#overrideFolder, source: 'custom' };
    if (saved && (await isDirectory(saved))) return { folder: saved, source: 'custom' };
    if (this.#defaultFolder && (await isDirectory(this.#defaultFolder))) return { folder: this.#defaultFolder, source: 'wacup' };
    return { folder: null, source: 'none' };
  }

  async #saveSetting(folder) {
    await mkdir(path.dirname(this.#settingsFile), { recursive: true });
    await writeAtomic(this.#settingsFile, JSON.stringify({ folder }, null, 2));
  }

  /** Serialises folder changes; readers wait for the one in progress. */
  #reopen(pick) {
    const opened = this.#opening.then(async () => {
      this.#generation += 1;
      const generation = this.#generation;
      try {
        const { folder, source } = await pick();
        await this.#open(folder, source);
      } catch (error) {
        await this.#open(null, 'none');
        this.#publish();
        throw error;
      }
      this.#publish();
      this.#fill(generation).catch((error) => console.error('[subgrid] preset conversion stopped:', error));
    });
    // The caller receives a failure through `opened`; the chain itself only has to keep going.
    this.#opening = opened.catch(() => undefined);
    return opened;
  }

  async #open(folder, source) {
    this.#folder = folder;
    this.#source = source;
    this.#folderReal = null;
    this.#texturesReal = null;
    this.#entries = new Map();
    this.#order = [];
    this.#textures = new Map();
    this.#textureSizes = {};
    this.#textureSignature = '';
    this.#records = new Map();
    this.#converted = 0;
    this.#failed = 0;
    this.#busy = false;
    if (!folder) return;

    this.#folderReal = await realpath(folder);
    await this.#scanPresets(folder);
    await this.#scanTextures(folder);
    await this.#openCache();
    await this.#adoptIndex();
    this.#indexSavedAt = Date.now();
    this.#busy = this.#records.size < this.#entries.size;
  }

  async #scanPresets(root) {
    const found = [];
    let folders = 0;
    const walk = async (dir, depth) => {
      folders += 1;
      let listing;
      try {
        listing = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        // The chosen folder has to open; one closed folder inside it must not empty the library.
        if (depth === 0) throw error;
        console.warn(`[subgrid] skipped preset folder ${dir}: ${error.message}`);
        return;
      }
      for (const entry of listing) {
        if (found.length >= MAX_PRESETS || folders >= MAX_FOLDERS) return;
        // Links are not followed: every preset that is read lies inside the folder that was chosen.
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH) await walk(full, depth + 1);
        } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === PRESET_EXTENSION) {
          found.push(full);
        }
      }
    };
    await walk(root, 0);

    const entries = [];
    for (let start = 0; start < found.length; start += STAT_BATCH) {
      const batch = found.slice(start, start + STAT_BATCH);
      // A file that vanished between the listing and the stat is simply not part of the library.
      const infos = await Promise.all(batch.map((file) => stat(file).catch(() => null)));
      batch.forEach((file, index) => {
        const info = infos[index];
        const relative = path.relative(root, file);
        const id = presetId(relative);
        if (!info || this.#entries.has(id)) return;
        const folder = path.dirname(relative);
        const entry = {
          id,
          name: path.basename(relative).slice(0, -PRESET_EXTENSION.length),
          group: folder === '.' ? '' : folder.split(path.sep).join('/'),
          file,
          size: info.size,
          mtimeMs: info.mtimeMs,
        };
        this.#entries.set(id, entry);
        entries.push(entry);
      });
    }
    this.#order = entries.sort((a, b) => collator.compare(a.group, b.group) || collator.compare(a.name, b.name));
  }

  /** MilkDrop keeps textures beside the preset folder; a folder that contains both is accepted too. */
  async #scanTextures(root) {
    let dir = null;
    for (const candidate of [path.join(root, '..', 'textures'), path.join(root, 'textures')]) {
      if (await isDirectory(candidate)) {
        dir = candidate;
        break;
      }
    }
    if (!dir) return;
    this.#texturesReal = await realpath(dir);
    const names = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
    for (const [extension, mime] of TEXTURE_TYPES) {
      for (const fileName of names) {
        if (this.#textures.size >= MAX_TEXTURES) break;
        if (path.extname(fileName).toLowerCase() !== extension) continue;
        const name = fileName.slice(0, -extension.length).toLowerCase();
        if (this.#textures.has(name)) continue;
        const file = path.join(dir, fileName);
        const bytes = await this.#readTexture(file);
        if (!bytes) continue;
        const size = imageSize(bytes);
        if (size && Math.max(...size) > MAX_TEXTURE_SIDE) continue;
        this.#textures.set(name, { file, mime });
        if (size) this.#textureSizes[name] = size;
      }
    }
    const sizes = Object.entries(this.#textureSizes).sort(([a], [b]) => (a < b ? -1 : 1));
    this.#textureSignature = createHash('sha256').update(JSON.stringify(sizes)).digest('hex');
  }

  // --- conversion and cache ---------------------------------------------------------------

  async #openCache() {
    await mkdir(this.#cacheDir, { recursive: true });
    this.#cacheNames = new Set();
    for (const name of await readdir(this.#cacheDir)) {
      if (CACHE_FILE.test(name)) this.#cacheNames.add(name.slice(0, KEY_LENGTH));
      // Left behind by a run that stopped in the middle of a write.
      else if (TEMP_FILE.test(name)) await rm(path.join(this.#cacheDir, name), { force: true });
    }
  }

  /** Takes over what an earlier run recorded for files that have not changed since. */
  async #adoptIndex() {
    const index = parseJson(await readText(this.#indexFile), this.#indexFile);
    const usable = index && index.converter === MILK_CONVERTER_VERSION && index.folder === this.#folder && index.textures === this.#textureSignature;
    if (!usable || typeof index.files !== 'object' || index.files === null) return;
    for (const entry of this.#order) {
      const known = index.files[entry.id];
      if (!known || known.size !== entry.size || known.mtimeMs !== entry.mtimeMs || !this.#cacheNames.has(known.key)) continue;
      this.#record(entry, known.key, typeof known.error === 'string' ? known.error : undefined);
    }
  }

  #record(entry, key, error) {
    const previous = this.#records.get(entry.id);
    if (previous) {
      if (previous.error === undefined) this.#converted -= 1;
      else this.#failed -= 1;
    }
    this.#records.set(entry.id, { key, error });
    if (error === undefined) this.#converted += 1;
    else this.#failed += 1;
  }

  /** Converts every preset that has no cached result yet, behind anything the page asks for. */
  async #fill(generation) {
    const pending = this.#order.filter((entry) => !this.#records.has(entry.id));
    let next = 0;
    const lane = async () => {
      while (generation === this.#generation && next < pending.length) {
        const entry = pending[next];
        next += 1;
        // The page may have asked for this one in the meantime.
        if (!this.#records.has(entry.id)) await this.#convert(entry, false);
        await breathe();
      }
    };
    await Promise.all(Array.from({ length: FILL_LANES }, lane));
    if (generation !== this.#generation) return;
    this.#busy = false;
    this.#publish();
    await this.#saveIndex();
    await this.#prune();
  }

  /**
   * Outcome for one preset: { json } with the converted body, or { error }. Never rejects.
   * A preset being converted in the background is not converted twice when the page asks for it.
   * @param {ScannedPreset} entry
   * @param {boolean} urgent
   * @returns {Promise<{ json?: string, error?: string }>}
   */
  #convert(entry, urgent) {
    const running = this.#inFlight.get(entry);
    if (running) return running;
    const generation = this.#generation;
    const settle = (key, json, error) => {
      if (generation === this.#generation) {
        this.#record(entry, key, error);
        this.#statusChanged();
      }
      return { json, error };
    };
    const work = this.#convertNow(entry, urgent)
      // A rejection means the file could not be read. Nothing is cached, so the next run tries again.
      .then(({ key, json, error }) => settle(key, json, error), (error) => settle('', undefined, error.message))
      .finally(() => this.#inFlight.delete(entry));
    this.#inFlight.set(entry, work);
    return work;
  }

  async #convertNow(entry, urgent) {
    const text = await this.#readPreset(entry);
    const key = presetCacheKey(text, this.#textureSizes);
    const cached = this.#cacheNames.has(key) ? await this.#readCache(key) : null;
    if (cached) return { key, ...cached };
    try {
      const json = await this.#queue.convert(text, this.#textureSizes, { urgent });
      await this.#writeCache(key, json);
      return { key, json };
    } catch (error) {
      // A converter that went away says nothing about the preset; only its own verdict is kept.
      if (error.transient) return { key: '', error: error.message };
      await this.#writeCache(key, JSON.stringify({ error: error.message }));
      return { key, error: error.message };
    }
  }

  async #readPreset(entry) {
    let info;
    let real;
    try {
      real = await realpath(entry.file);
      info = await stat(real);
    } catch (error) {
      throw new Error(`The preset file could not be read (${error.code ?? error.message}).`);
    }
    if (!isInside(this.#folderReal, real) || !info.isFile()) throw new Error('The preset file is outside the preset folder.');
    if (info.size > MAX_PRESET_BYTES) throw new Error('The preset file is too large.');
    // MilkDrop writes presets in the Windows ANSI code page; latin1 keeps every byte.
    return readFile(real, 'latin1');
  }

  async #readTexture(file) {
    try {
      const real = await realpath(file);
      const info = await stat(real);
      if (!isInside(this.#texturesReal, real) || !info.isFile() || info.size > MAX_TEXTURE_BYTES) return null;
      return await readFile(real);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`[subgrid] texture ${path.basename(file)} could not be read: ${error.message}`);
      return null;
    }
  }

  #findTexture(name) {
    const direct = this.#textures.get(name);
    if (direct) return direct;
    const random = RANDOM_TEXTURE.exec(name);
    if (!random) return null;
    const pool = [...this.#textures.keys()].filter((candidate) => !random[1] || candidate.startsWith(random[1]));
    return pool.length > 0 ? this.#textures.get(pool[Math.floor(Math.random() * pool.length)]) : null;
  }

  /** A cached outcome is the converted body, or { error } for a preset that does not convert. */
  async #readCache(key) {
    const file = path.join(this.#cacheDir, `${key}.json`);
    const text = await readText(file);
    const cached = parseJson(text, file);
    if (cached && typeof cached.error === 'string') return { error: cached.error };
    if (cached && typeof cached.preset === 'object' && cached.preset !== null && Array.isArray(cached.textures)) return { json: text };
    return null;
  }

  async #writeCache(key, text) {
    try {
      await writeAtomic(path.join(this.#cacheDir, `${key}.json`), text);
      this.#cacheNames.add(key);
    } catch (error) {
      this.#warnCache(error);
    }
  }

  /** Index writes are queued so that a periodic save and the final one never share the temporary file. */
  #saveIndex() {
    this.#indexWrites = this.#indexWrites.then(async () => {
      if (!this.#folder) return;
      const files = {};
      for (const entry of this.#order) {
        const record = this.#records.get(entry.id);
        if (record?.key) files[entry.id] = { size: entry.size, mtimeMs: entry.mtimeMs, key: record.key, error: record.error };
      }
      const index = { converter: MILK_CONVERTER_VERSION, folder: this.#folder, textures: this.#textureSignature, files };
      try {
        await writeAtomic(this.#indexFile, JSON.stringify(index));
      } catch (error) {
        this.#warnCache(error);
      }
    });
    this.#indexSavedAt = Date.now();
    return this.#indexWrites;
  }

  /** The preset still loads when the cache cannot be written; it is converted again next time. One line covers a full disk. */
  #warnCache(error) {
    if (!this.#cacheWarned) console.warn(`[subgrid] preset cache is not writable: ${error.message}`);
    this.#cacheWarned = true;
  }

  /** Removes cached results no preset of this folder refers to: edited presets and older converter versions. */
  async #prune() {
    const used = new Set([...this.#records.values()].map((record) => record.key));
    for (const key of [...this.#cacheNames]) {
      if (used.has(key)) continue;
      await rm(path.join(this.#cacheDir, `${key}.json`), { force: true });
      this.#cacheNames.delete(key);
    }
  }

  // --- status -----------------------------------------------------------------------------

  #status() {
    return { folder: this.#folder, source: this.#source, total: this.#entries.size, converted: this.#converted, failed: this.#failed, busy: this.#busy };
  }

  #publish() {
    clearTimeout(this.#statusTimer);
    this.#statusTimer = null;
    if (!this.#disposed) this.emit('status', this.#status());
  }

  /** Progress is published at a steady pace, not once per preset. */
  #statusChanged() {
    if (this.#disposed) return;
    if (this.#busy && Date.now() - this.#indexSavedAt > INDEX_INTERVAL_MS) this.#saveIndex();
    if (this.#statusTimer) return;
    this.#statusTimer = setTimeout(() => this.#publish(), STATUS_INTERVAL_MS);
    this.#statusTimer.unref();
  }
}
