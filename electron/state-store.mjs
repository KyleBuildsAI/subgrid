// The settings file. The page saves whenever a setting changes, often several times within a few
// milliseconds, so writes are serialised: one write runs at a time, a burst collapses into the newest
// state, and every caller resolves once a state at least as new as its own is on disk.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Windows refuses a rename for a moment while a virus scanner or indexer holds the target open. */
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 40;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(error.code)) throw error;
      await pause(RENAME_RETRY_MS * attempt);
    }
  }
}

export class StateStore {
  #file;
  #temp;
  /** The newest state that is not on disk yet; `#hasPending` tells an undefined state from none. */
  #pending = undefined;
  #hasPending = false;
  /** The write loop while it runs. Every save made meanwhile is picked up by it. */
  #writing = null;

  /** @param {string} file path of the JSON settings file */
  constructor(file) {
    this.#file = file;
    this.#temp = `${file}.tmp`;
  }

  /** @returns {Promise<unknown>} the saved state, or null when there is none or it cannot be read */
  async load() {
    try {
      return JSON.parse(await readFile(this.#file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[subgrid] settings file unreadable, using defaults:', error.message);
      return null;
    }
  }

  /**
   * @param {unknown} state any JSON value
   * @returns {Promise<void>} resolves once this state, or a newer one, is on disk
   */
  save(state) {
    this.#pending = state;
    this.#hasPending = true;
    if (!this.#writing) {
      this.#writing = this.#drain().finally(() => {
        this.#writing = null;
      });
    }
    return this.#writing;
  }

  /** Resolves when nothing is waiting to be written. */
  async flush() {
    while (this.#writing) await this.#writing;
  }

  /** A failed write is reported only when no newer state replaced it on disk. */
  async #drain() {
    let failure = null;
    while (this.#hasPending) {
      const state = this.#pending;
      this.#pending = undefined;
      this.#hasPending = false;
      try {
        await this.#write(state);
        failure = null;
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
  }

  async #write(state) {
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeFile(this.#temp, JSON.stringify(state, null, 2), 'utf8');
    await renameWithRetry(this.#temp, this.#file);
  }
}
