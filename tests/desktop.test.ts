import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenRequests, manualUpdate, openTracks } from '../electron/desktop.mjs';

describe('local desktop launch', () => {
  let root: string;
  let song: string;
  beforeEach(async () => {
    root = await mkdtemp(path.resolve('tests', 'open-test-'));
    song = path.join(root, 'Set #1 50% 夜.FLAC');
    await writeFile(song, '');
  });
  afterEach(() => rm(root, { recursive: true }));

  it('accepts absolute and relative paths and file manager URLs in argument order', async () => {
    const folder = path.join(root, 'My collection');
    await mkdir(folder);
    await writeFile(path.join(folder, 'song.wav'), '');
    await writeFile(path.join(folder, 'cover.jpg'), '');
    const files = await openTracks([pathToFileURL(song).href, 'My collection', path.basename(song)], root, []);
    expect(files).toEqual([{ path: song }, { path: path.join(folder, 'song.wav'), folder }, { path: song }]);
  });

  it('ignores application paths, remote URLs, options and malformed file URLs', async () => {
    const files = await openTracks([root, song, '--hidden', 'https://example.com/track.flac',
      'file://example.com/music/song.mp3', 'file:///bad%ZZ.wav', 'about:blank', ''], root, [root, song]);
    expect(files).toEqual([]);
  });

  it('holds Finder opens until requested, then delivers new batches in order', async () => {
    const delivered = vi.fn();
    const requests = new OpenRequests([], delivered);
    requests.add([song], root);
    requests.add(['./' + path.basename(song)], root);
    expect(await requests.take()).toEqual([{ path: song }, { path: song }]);
    expect(delivered).not.toHaveBeenCalled();
    await requests.add([pathToFileURL(song).href], root);
    expect(delivered).toHaveBeenCalledExactlyOnceWith([{ path: song }]);
    requests.reset();
    await requests.add([song], root);
    expect(await requests.take()).toEqual([{ path: song }]);
    expect(delivered).toHaveBeenCalledTimes(1);
  });
});

it('only lets the installed Windows program and an actual Linux AppImage replace themselves', () => {
  expect(manualUpdate('win32', {})).toBe(false);
  expect(manualUpdate('win32', { PORTABLE_EXECUTABLE_FILE: 'portable.exe' })).toBe(true);
  expect(manualUpdate('darwin', {})).toBe(true);
  expect(manualUpdate('linux', {})).toBe(true);
  const env = { APPIMAGE: '/Music/SUBGRID.AppImage', APPDIR: '/tmp/.mount_SUBGRID' };
  expect(manualUpdate('linux', env, '/tmp/.mount_SUBGRID/resources')).toBe(false);
  expect(manualUpdate('linux', env, '/opt/SUBGRID/resources')).toBe(true);
  expect(manualUpdate('linux', { APPIMAGE: env.APPIMAGE }, '/opt/SUBGRID/resources')).toBe(true);
  expect(manualUpdate('linux', { APPIMAGE: 'relative' })).toBe(true);
});
