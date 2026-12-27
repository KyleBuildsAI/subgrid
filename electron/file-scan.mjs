// Finds audio files in what was dropped, picked or passed on the command line.
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'weba', 'webm'];
const MAX_FILES = 5000;
const MAX_DEPTH = 8;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function isAudioPath(filePath) {
  return AUDIO_EXTENSIONS.includes(path.extname(filePath).slice(1).toLowerCase());
}

export async function expandPaths(paths) {
  return (await expandTracks(paths)).map((track) => track.path);
}

/** Keep the folder that was opened all the way down the tree. A single file has no such folder. */
export async function expandTracks(paths) {
  const found = [];
  const walk = async (target, depth, folder) => {
    if (found.length >= MAX_FILES) return;
    try {
      const info = await stat(target);
      if (info.isDirectory()) {
        if (depth > MAX_DEPTH) return;
        const entries = (await readdir(target)).sort(collator.compare);
        for (const entry of entries) await walk(path.join(target, entry), depth + 1, folder ?? target);
      } else if (info.isFile() && isAudioPath(target)) {
        found.push(folder ? { path: target, folder } : { path: target });
      }
    } catch (error) {
      // Folders such as System Volume Information can be seen but not opened.
      console.warn(`[subgrid] skipped ${target}: ${error.message}`);
    }
  };
  for (const target of paths) await walk(target, 0);
  return found;
}

function isFullPath(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0') && !value.split(/[\\/]/).includes('..');
}

export async function ratingsFolder(requested) {
  if (!isFullPath(requested)) throw new Error('Choose a folder for song ratings.');
  const folder = path.resolve(requested);
  let info;
  try {
    info = await stat(folder);
  } catch (error) {
    throw new Error('Could not open the folder for song ratings.', { cause: error });
  }
  if (!info.isDirectory()) throw new Error('Song ratings need a folder.');
  return folder;
}

/** The shell only needs a path within the chosen folder. It never opens the song to rate it. */
export function validateRating(folder, requested, changes) {
  if (!isFullPath(requested)) throw new Error('Choose an audio file in the ratings folder.');
  const track = path.resolve(requested);
  const relative = path.relative(folder, track);
  // Different drives give an absolute path, even when the folder names on them match.
  if (!relative || relative === '..' || path.isAbsolute(relative) || relative.startsWith('..' + path.sep) || !isAudioPath(track)) {
    throw new Error('Choose an audio file in the ratings folder.');
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Choose stars, a note or a BPM.');
  const rating = {};
  if (Object.hasOwn(changes, 'stars')) {
    const { stars } = changes;
    if (!Number.isInteger(stars) || stars < 0 || stars > 5) throw new Error('Choose 0 to 5 whole stars.');
    rating.stars = stars;
  }
  if (Object.hasOwn(changes, 'note')) {
    const { note } = changes;
    if (typeof note !== 'string' || note.length > 10_000) throw new Error('The note can have up to 10000 characters.');
    rating.note = note;
  }
  if (Object.hasOwn(changes, 'bpm')) {
    const { bpm } = changes;
    if (bpm !== null && (!Number.isFinite(bpm) || bpm <= 0)) throw new Error('BPM must be a positive number.');
    rating.bpm = bpm;
  }
  if (!Object.keys(rating).length) throw new Error('Choose stars, a note or a BPM.');
  return { track, rating };
}
