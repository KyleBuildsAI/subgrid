import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioStreams } from '../electron/audio-stream.mjs';
import { createPlatform, mimeFor } from '../src/app/platform';
import { AUDIO_EXTENSIONS } from '../electron/file-scan.mjs';

describe('local audio URLs', () => {
  let root: string;
  let song: string;
  let streams: AudioStreams;
  let url: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'subgrid-stream-'));
    song = path.join(root, 'Set #1 - 100% & more.WAV');
    await writeFile(song, '0123456789');
    streams = new AudioStreams();
    streams.allow([{ path: song }]);
    url = streams.issue(song)!;
  });
  afterEach(async () => {
    streams.clear();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
    vi.unstubAllGlobals();
  });

  const request = (range?: string) => streams.respond(new Request(url, range ? { headers: { range } } : {}));

  it('accepts only selected audio paths and issues opaque, independently revocable URLs', async () => {
    const other = path.join(root, 'other.wav');
    expect(streams.issue(other)).toBeNull();
    expect(await streams.version(other)).toBeNull();
    streams.allow(['relative.mp3', song + '.md']);
    expect(streams.issue('relative.mp3')).toBeNull();
    expect(streams.issue(song + '.md')).toBeNull();
    expect(url).toMatch(/^app:\/\/subgrid\/audio\/[a-f0-9-]+$/);
    const another = streams.issue(song)!;
    expect(another).not.toEqual(url);
    expect((await streams.respond(new Request(url + '?file=' + encodeURIComponent(song)))).status).toBe(404);
    expect((await streams.respond(new Request(url, { method: 'POST' }))).status).toBe(405);
    streams.release(url);
    expect((await request()).status).toBe(404);
    expect(await (await streams.respond(new Request(another))).text()).toEqual('0123456789');
    streams.clear();
    expect((await streams.respond(new Request(another))).status).toBe(404);
    expect(streams.issue(song)).toBeNull();
  });

  it('sends a seekable whole response with the same audio types as the Blob fallback', async () => {
    for (const ext of AUDIO_EXTENSIONS) {
      const file = path.join(root, 'song.' + ext);
      await writeFile(file, 'abcdefghij');
      streams.allow([file]);
      const head = await streams.respond(new Request(streams.issue(file)!, { method: 'HEAD' }));
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      expect(head.headers.get('content-type')).toBe(mimeFor(file));
      expect(head.headers.get('content-length')).toBe('10');
      expect(head.headers.get('accept-ranges')).toBe('bytes');
      expect(head.headers.get('cache-control')).toBe('no-store');
    }
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.has('content-range')).toBe(false);
    expect(await response.text()).toBe('0123456789');
  });

  it.each([
    ['0-0', '0', '0-0'], ['3-6', '3456', '3-6'], ['8-', '89', '8-9'],
    ['-4', '6789', '6-9'], ['9-30', '9', '9-9'], ['-50', '0123456789', '0-9'],
  ])('serves byte range %s', async (range, expected, returned) => {
    const response = await request('bytes=' + range);
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes ' + returned + '/10');
    expect(response.headers.get('content-length')).toBe(String(expected.length));
    expect(await response.text()).toBe(expected);
  });

  it('rejects unsatisfiable or malformed ranges without reading the song', async () => {
    for (const range of ['bytes=-0', 'bytes=10-', 'bytes=5-3', 'bytes=-', 'bytes=0-2,4-6', 'items=1-3', 'bytes=1.5-3']) {
      const response = await request(range);
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe('bytes */10');
      expect(response.body).toBeNull();
    }
    await writeFile(song, '');
    expect((await request('bytes=0-')).status).toBe(416);
    expect(await (await request()).text()).toBe('');
  });

  it('limits reads, cancels old streams and still allows a new seek', async () => {
    await writeFile(song, new Uint8Array(4 * 1024 * 1024));
    const reader = (await request()).body!.getReader();
    const chunk = await reader.read();
    expect(chunk.value!.byteLength).toBeLessThanOrEqual(256 * 1024);
    await reader.cancel();
    expect((await (await request('bytes=-2')).arrayBuffer()).byteLength).toBe(2);
    streams.release(url);
    expect((await request('bytes=0-0')).status).toBe(404);
  });

  it('aborts a pending read on release and a live read when its owner goes away', async () => {
    await writeFile(song, new Uint8Array(4 * 1024 * 1024));
    const pending = request();
    streams.release(url);
    expect((await pending).status).toBe(404);
    url = streams.issue(song)!;
    const reader = (await request()).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    streams.clear();
    // A chunk can already be buffered. Revocation must close the file before the rest arrives.
    await expect((async () => { while (!(await reader.read()).done) { /* drain buffered data */ } })()).rejects.toThrow();
  });

  it('invalidates the cache after a same-length rewrite and handles a vanished file', async () => {
    const initial = await streams.version(song);
    expect(initial?.size).toEqual(10);
    expect(initial?.key).toBeTruthy();
    expect(await streams.version(song)).toEqual(initial);
    await writeFile(song, '9876543210');
    await utimes(song, 123456789, 123456789);
    expect((await streams.version(song))?.key).not.toEqual(initial?.key);
    expect((await streams.version(song))?.size).toBe(10);
    await rm(song);
    expect(await streams.version(song)).toBeNull();
    expect((await request()).status).toBe(404);
  });

  it('uses the browser File directly and leaves remote URLs to the original loader', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { addEventListener: vi.fn() });
    const platform = createPlatform();
    const file = new File(['bytes'], 'track.wav', { type: 'audio/wav' });
    const stream = await platform.audioStream!({ kind: 'file', file });
    expect(await (await fetch(stream!.url)).text()).toEqual('bytes');
    stream!.release();
    await expect(fetch(stream!.url)).rejects.toThrow();
    expect(await platform.audioStream!({ kind: 'url', url: '/demo.wav' })).toBeNull();
  });

  it('uses a lease, never an IPC file copy, for desktop playback', async () => {
    const bridge = {
      audioStream: vi.fn(async () => url), releaseAudio: vi.fn(), readFile: vi.fn(),
      trackVersion: vi.fn(async () => streams.version(song)),
    };
    vi.stubGlobal('window', { subgrid: bridge });
    const platform = createPlatform();
    const track = { kind: 'path' as const, path: song };
    const stream = await platform.audioStream!(track);
    expect(stream?.url).toBe(url);
    expect(await platform.trackVersion!(track)).toEqual(await streams.version(song));
    stream!.release();
    stream!.release();
    expect(bridge.releaseAudio).toHaveBeenCalledExactlyOnceWith(url);
    expect(bridge.readFile).not.toHaveBeenCalled();
  });
});
