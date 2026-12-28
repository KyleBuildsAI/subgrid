import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandTracks, isAudioPath } from './file-scan.mjs';

/** Start inside the usable display area, including on laptops with a dock. */
export function operatorWindow({ width, height }) {
  return {
    width: Math.min(1600, width), height: Math.min(960, height),
    minWidth: Math.min(1024, width), minHeight: Math.min(600, height),
  };
}

/** Below the mixer design minimum keep all controls accessible. */
export function operatorScale(width, height) {
  return width > 0 && height > 0 ? Math.min(1, width / 1280, height / 760) : 1;
}

// Linux desktop launchers can supply %U (local file URLs) instead of %F (paths).
// Finder sends plain paths. Leave literal #, % and non-ASCII filename characters intact.
function localPath(argument, cwd) {
  if (!argument || argument.startsWith('-') || argument.includes('\0')) return;
  if (/^file:/i.test(argument)) {
    try {
      const url = new URL(argument);
      if (url.hostname || url.search || url.hash) return;
      return fileURLToPath(url);
    } catch {
      return;
    }
  }
  if (!path.isAbsolute(argument) && /^[a-z][a-z\d+.-]*:/i.test(argument)) return;
  return path.resolve(cwd, argument);
}

export async function openTracks(argv, cwd, excluded) {
  const candidates = [];
  for (const argument of argv) {
    const file = localPath(argument, cwd);
    if (!file || excluded.includes(file)) continue;
    if (isAudioPath(file)) {
      candidates.push(file);
      continue;
    }
    try {
      if ((await stat(file)).isDirectory()) candidates.push(file);
    } catch (error) {
      if (!['ENOENT', 'EINVAL', 'ENOTDIR'].includes(error.code)) console.warn('[subgrid] Could not open argument:', error.message);
    }
  }
  return expandTracks(candidates);
}

/** Finder can deliver files before app readiness. A slow folder must not overtake another request. */
export class OpenRequests {
  #pending = [];
  #tail = Promise.resolve();
  #excluded;
  #deliver;

  constructor(excluded, deliver) {
    this.#excluded = excluded;
    this.#deliver = deliver;
  }

  add(argv, cwd) {
    this.#tail = this.#tail.then(async () => {
      const files = await openTracks(argv, cwd, this.#excluded);
      if (!files.length) return;
      if (this.#pending) this.#pending.push(...files);
      else this.#deliver(files);
    }).catch(error => console.warn('[subgrid] Could not open files:', error.message));
    return this.#tail;
  }

  async take() {
    await this.#tail;
    const files = this.#pending ?? [];
    this.#pending = null;
    return files;
  }

  reset() {
    this.#pending = [];
  }
}

/** Ad hoc Mac builds and system packages use the releases page, never an in-place installer. */
export function manualUpdate(platform, env, resources) {
  if (platform === 'win32') return Boolean(env.PORTABLE_EXECUTABLE_FILE);
  // A .deb opened from another AppImage can inherit the launcher's environment.
  // Only replace our own image, never the parent application's executable.
  if (platform === 'linux' && path.posix.isAbsolute(env.APPIMAGE || '') && path.posix.isAbsolute(env.APPDIR || '')) {
    return path.posix.join(env.APPDIR, 'resources') !== resources;
  }
  return true;
}
