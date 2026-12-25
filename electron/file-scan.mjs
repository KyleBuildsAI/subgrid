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

/** The audio files among the paths and inside the folders, in natural order. Unreadable places are skipped. */
export async function expandPaths(paths) {
  const found = [];
  const walk = async (target, depth) => {
    if (found.length >= MAX_FILES) return;
    try {
      const info = await stat(target);
      if (info.isDirectory()) {
        if (depth > MAX_DEPTH) return;
        const entries = (await readdir(target)).sort(collator.compare);
        for (const entry of entries) await walk(path.join(target, entry), depth + 1);
      } else if (info.isFile() && isAudioPath(target)) {
        found.push(target);
      }
    } catch (error) {
      // Folders such as System Volume Information can be seen but not opened.
      console.warn(`[subgrid] skipped ${target}: ${error.message}`);
    }
  };
  for (const target of paths) await walk(target, 0);
  return found;
}
