import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlatform, trackNames, type UpdateStatus } from '../src/app/platform';
import { DEFAULT_STATE, sanitizeState } from '../src/app/state';
import { wireUpdateButton } from '../src/ui/update-button';

describe('settings saved with the queue', () => {
  it('keeps old sessions and defaults ratings off and artists on', () => {
    const old = { version: 1, queue: ['music/track.mp3'], current: 0, volume: 0.4 };
    expect(sanitizeState(old)).toEqual({ ...DEFAULT_STATE, ...old, rateSongs: false, artistNames: true, folders: [null] });
    expect(sanitizeState({ rateSongs: 1, artistNames: 'false', folders: null })).toMatchObject({ rateSongs: false, artistNames: true, folders: [] });
  });

  it('keeps both switches and the opened folder of every song', () => {
    const song = 'C:\\Set\\Disc 2\\intro.mp3';
    const saved = sanitizeState({
      queue: [song, 4, song, 'bad', 'empty'],
      folders: ['C:\\Set', 'D:\\Other', 'C:\\Set\\Disc 2', 3, '  '],
      rateSongs: true, artistNames: false,
    });
    expect(saved).toMatchObject({
      queue: [song, song, 'bad', 'empty'], folders: ['C:\\Set', 'C:\\Set\\Disc 2', null, null], rateSongs: true, artistNames: false,
    });
    expect(sanitizeState(saved)).toEqual(saved);
  });
});

describe('track names for the queue, stage and output', () => {
  it('splits on the first spaced hyphen or en dash, only when both tags are missing', () => {
    expect(trackNames('A-B - Mix - VIP', null, true)).toEqual({ title: 'Mix - VIP', artist: 'A-B' });
    expect(trackNames('Müller – Früh', { title: '', artist: null }, true)).toEqual({ title: 'Früh', artist: 'Müller' });
    for (const name of ['A-B', 'A –B', 'A- B', ' - Mix', 'Mix - ']) {
      expect(trackNames(name, null, true)).toEqual({ title: name, artist: '' });
    }
    const name = 'A - Mix';
    expect(trackNames(name, { title: 'Tag', artist: null }, true)).toEqual({ title: 'Tag', artist: '' });
    expect(trackNames(name, { title: null, artist: 'Artist' }, true)).toEqual({ title: 'Mix', artist: 'Artist' });
    expect(trackNames(name, { title: 'Title', artist: 'Artist' }, true)).toEqual({ title: 'Title', artist: 'Artist' });
  });

  it('leaves no artist in either field after hiding names', () => {
    expect(trackNames('A - Mix', null, false)).toEqual({ title: 'Mix', artist: '' });
    expect(trackNames('File', { title: 'Tag', artist: 'Private' }, false)).toEqual({ title: 'Tag', artist: '' });
  });
});

describe('desktop sources', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('carries the chosen root through the dialog, launch, drop and later opens', async () => {
    const files = [{ path: 'C:\\Set\\Disc 2\\intro.mp3', folder: 'C:\\Set' }, { path: 'D:\\song.flac' }];
    const expected = files.map((file) => ({ kind: 'path', ...file }));
    const bridge = {
      launchInfo: async () => ({ files, version: '2' }),
      openFiles: async () => [files[1].path],
      openFolder: async () => [files[0]],
      pathForFile: () => 'C:\\Set',
      expandTracks: vi.fn(async () => files),
      onFilesOpened: (receive: (paths: typeof files) => void) => receive(files),
      readRatings: vi.fn(async () => ({})),
      writeRating: vi.fn(async () => undefined),
    };
    vi.stubGlobal('window', { subgrid: bridge });
    const platform = createPlatform();
    expect((await platform.launchInfo()).files).toEqual(expected);
    expect(await platform.pickFiles()).toEqual([expected[1]]);
    expect(await platform.pickFolder()).toEqual([expected[0]]);
    expect(await platform.sourcesFromDrop({ files: [{}] } as unknown as DataTransfer)).toEqual(expected);
    expect(bridge.expandTracks).toHaveBeenCalledWith(['C:\\Set']);
    expect(await platform.sourcesFromPaths(['C:\\Set'])).toEqual(expected);
    const received = vi.fn();
    platform.onFilesOpened(received);
    expect(received).toHaveBeenCalledWith(expected);
    const rating = { stars: 2, note: '', bpm: null };
    await platform.readRatings('C:\\Set');
    await platform.writeRating('C:\\Set', files[0].path, rating);
    expect(bridge.readRatings).toHaveBeenCalledWith('C:\\Set');
    expect(bridge.writeRating).toHaveBeenCalledWith('C:\\Set', files[0].path, rating);
  });
});

it('keeps the gear lit through download, retry and restart, even after a late initial response', async () => {
  const button = Object.assign(new EventTarget(), { classList: { toggle: vi.fn() } });
  const status: UpdateStatus = { phase: 'none', version: '', installed: '1', portable: false, percent: 0 };
  let show: (next: UpdateStatus) => void = () => undefined;
  const onWaiting = vi.fn();
  wireUpdateButton(button as unknown as HTMLButtonElement, {
    source: {
      updateStatus: async () => status,
      onUpdateStatus: (receive) => { show = receive; },
      updateCheck: vi.fn(), updateDownload: vi.fn(), updateInstall: vi.fn(),
    },
    isPlaying: () => true, notify: vi.fn(), onWaiting,
  });
  for (const phase of ['available', 'downloading', 'failed', 'ready'] as const) {
    show({ ...status, phase, version: '2' });
    await Promise.resolve();
    expect(onWaiting).toHaveBeenLastCalledWith(true);
  }
  show({ ...status, phase: 'unreachable' });
  expect(onWaiting).toHaveBeenLastCalledWith(false);
});
