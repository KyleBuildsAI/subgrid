import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { isAudioPath } from './file-scan.mjs';

const MIME = {
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm', webm: 'audio/webm',
};

// Chromium seeks with single ranges, including an open end or a suffix from the end of a track.
function byteRange(header, size) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!parts || !size) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

/** The main window only receives URLs for the audio it selected. URLs never contain paths. */
export class AudioStreams {
  #files = new Set();
  #urls = new Map();

  allow(tracks) {
    if (Array.isArray(tracks)) {
      for (const track of tracks) {
        const file = typeof track === 'string' ? track : track?.path;
        if (typeof file === 'string' && path.isAbsolute(file) && isAudioPath(file)) this.#files.add(file);
      }
    }
    return tracks;
  }

  async version(file) {
    if (!this.#files.has(file)) return null;
    const info = await stat(file, { bigint: true }).catch(() => null);
    if (!info?.isFile()) return null;
    const identity = [file, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.birthtimeNs].join('\0');
    return { key: createHash('sha256').update(identity).digest('hex'), size: Number(info.size) };
  }

  issue(file) {
    if (!this.#files.has(file)) return null;
    const url = 'app://subgrid/audio/' + randomUUID();
    this.#urls.set(url, { file, stop: new AbortController() });
    return url;
  }

  release(url) {
    this.#urls.get(url)?.stop.abort();
    this.#urls.delete(url);
  }

  clear() {
    for (const url of this.#urls.keys()) this.release(url);
    this.#files.clear();
  }

  async respond(request) {
    const lease = this.#urls.get(request.url);
    if (!lease) return new Response(null, { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const info = await stat(lease.file).catch(() => null);
    if (!info?.isFile() || lease.stop.signal.aborted) return new Response(null, { status: 404 });
    const size = info.size;
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': MIME[path.extname(lease.file).slice(1).toLowerCase()],
      'Content-Length': String(size),
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    };
    if (request.method === 'HEAD') return new Response(null, { headers });

    const range = request.headers.get('range');
    const bytes = range === null ? { start: 0, end: size - 1 } : byteRange(range, size);
    if (!bytes) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    if (!size) return new Response(null, { headers });
    if (range !== null) {
      headers['Content-Range'] = `bytes ${bytes.start}-${bytes.end}/${size}`;
      headers['Content-Length'] = String(bytes.end - bytes.start + 1);
    }

    // Keep backpressure in chunks, not the default 64K *chunks* of read-ahead.
    const signal = AbortSignal.any([request.signal, lease.stop.signal]);
    const input = createReadStream(lease.file, { ...bytes, signal });
    const body = Readable.toWeb(input, { strategy: { highWaterMark: 1 } });
    return new Response(body, { status: range === null ? 200 : 206, headers });
  }
}
