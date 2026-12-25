import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expandPaths, isAudioPath } from '../electron/file-scan.mjs';

describe('the search for audio files', () => {
  let root = '';
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'subgrid-scan-')); });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true });
  });

  it('knows audio files by their extension in any case', () => {
    expect(['a.FLAC', 'b.mp3', 'c.txt', 'mp3'].map(isAudioPath)).toEqual([true, true, false, false]);
  });

  it('walks folders in natural order and goes on past what it cannot read', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mkdir(path.join(root, 'set'));
    for (const name of ['10.mp3', '2.mp3', 'cover.jpg', 'set/1.wav']) await writeFile(path.join(root, name), '');
    const found = await expandPaths([path.join(root, 'gone'), root]);
    expect(found.map((file) => path.relative(root, file).replace('\\', '/'))).toEqual(['2.mp3', '10.mp3', 'set/1.wav']);
    expect(warning).toHaveBeenCalledOnce();
  });
});
