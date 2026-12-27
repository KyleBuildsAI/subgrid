import type { TrackAnalysis } from '../audio/analysis-core';
import { analyseInWorker, decodeToMono, locateInWorker } from '../audio/analyze-track';
import type { AudioEngine } from '../audio/engine';
import type { LiveSnippet } from '../audio/clock-check';
import { songGain } from '../dj/loudness';
import type { Track } from './operator';
import { mimeFor, sourceFileName, type AudioStream, type Platform } from './platform';
import { cacheVersion, TrackCache, type TrackEntry } from './track-cache';

interface Prepared {
  buffer: AudioBuffer;
  gain: number;
  analysis: TrackAnalysis | null;
  ready: Promise<TrackAnalysis | null>;
}

interface Prediction {
  key: string;
  bytes: number;
  ctx?: AudioContext;
  analysed?: boolean;
  blob?: Blob;
  deck?: Promise<Prepared | undefined>;
  adopted?: boolean;
}

// Never speculate on a long mix. The worklet takes ownership of a decoded deck,
// so a prepared buffer can be handed off once only.
const MAX_TRACKS = 128;
const PLAYER_BUDGET = 256 * 1024 * 1024;
const DECK_BUDGET = 320 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_PCM_BYTES = 128 * 1024 * 1024;

function audioBlob(track: Track, bytes: ArrayBuffer): Blob {
  return new Blob([bytes], { type: mimeFor(sourceFileName(track.source)) });
}

export class TrackLoader {
  private readonly warmTracks = new Map<Track, Prediction>();
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private clock?: { track: Track; version: string };
  private serial = 0;

  constructor(private readonly platform: Platform, private readonly cache = new TrackCache()) {}

  private stream?: AudioStream;
  private playbackRequest = 0;

  releasePlayback(): void {
    this.playbackRequest++;
    this.stream?.release();
    this.stream = undefined;
  }

  /** Use Chromium's range reader for ordinary local files. Keep the grant alive
   * through later seeks. A superseded load must never replace the new source. */
  async openPlayback(track: Track, engine: Pick<AudioEngine, 'load'>): Promise<{ url: string; bytes?: ArrayBuffer }> {
    const request = ++this.playbackRequest;
    const check = () => {
      if (request !== this.playbackRequest) throw new Error('Track selection changed.');
    };
    const blob = await this.takeBlob(track);
    check();
    let grant: AudioStream | null = null;
    if (!blob && this.platform.audioStream) {
      grant = await this.platform.audioStream(track.source).catch(() => null);
      if (request !== this.playbackRequest) grant?.release();
      check();
    }
    this.stream?.release();
    this.stream = grant ?? undefined;
    if (grant) {
      try {
        await engine.load(grant.url);
        check();
        return { url: grant.url };
      } catch {
        check();
        grant.release();
        this.stream = undefined;
        // Unsupported stream or codec. Try the original Blob path once.
      }
    }
    const bytes = blob ? undefined : await this.platform.readBytes(track.source);
    check();
    const url = URL.createObjectURL(blob ?? audioBlob(track, bytes!));
    await engine.load(url);
    check();
    return { url, bytes };
  }

  private async version(track: Track) {
    try { return await this.platform.trackVersion?.(track.source) ?? null; }
    catch { return null; }
  }

  private async unchanged(track: Track, version: string) {
    const file = await this.version(track);
    return !!file && cacheVersion(file.key) === version;
  }

  private async read(track: Track, entry: TrackEntry): Promise<ArrayBuffer> {
    const bytes = await this.platform.readBytes(track.source);
    if (entry.path && !await this.unchanged(track, entry.version)) {
      throw new Error('Track changed while loading. Select it again.');
    }
    return bytes;
  }

  private transient(track: Track): TrackEntry {
    return { version: 'session:' + (++this.serial), hint: track.meta?.bpm ?? null };
  }

  private entry(track: Track, key?: string): TrackEntry | Promise<TrackEntry> {
    if (!key || track.source.kind !== 'path') return this.transient(track);
    return this.cache.lookup(track.source.path, key, track.meta?.bpm ?? null);
  }

  /** One analysis job per file version. A new selection may adopt a prefetch already in flight. */
  private analyse(track: Track, entry: TrackEntry, bytes: ArrayBuffer, clock = false): Promise<TrackAnalysis> {
    if (entry.analysis) return Promise.resolve(entry.analysis);
    if (entry.working) return entry.working;
    entry.working = (async () => {
      const mono = await decodeToMono(bytes);
      const hint = track.meta?.bpm ?? entry.hint;
      const reference = clock && this.clock?.version === entry.version ? entry.version : undefined;
      const analysis = await analyseInWorker(mono, hint, reference);
      entry.hint = hint;
      entry.analysis = analysis;
      this.cache.save(entry);
      return analysis;
    })().finally(() => { entry.working = undefined; });
    return entry.working;
  }

  /** Only the regular player's current song may supply samples for clock correction. */
  async regular(track: Track, current: () => boolean, bytes?: ArrayBuffer): Promise<TrackAnalysis | undefined> {
    const entry = await this.entry(track, (await this.version(track))?.key);
    if (!current()) return;
    this.clock = { track, version: entry.version };
    if (entry.analysis || entry.working) return entry.analysis ?? entry.working;
    const cached = this.warmTracks.get(track);
    if (cached?.blob && cacheVersion(cached.key) === entry.version) bytes ??= await cached.blob.arrayBuffer();
    bytes ??= await this.read(track, entry);
    if (current()) return this.analyse(track, entry, bytes, true);
  }

  resetClock(): void { this.clock = undefined; }

  async locate(snippet: LiveSnippet, seconds: number): Promise<number | null> {
    const ref = this.clock;
    if (!ref) return null;
    return locateInWorker(ref.version, snippet, seconds, async () => {
      const stable = () => ref.version.startsWith('session:') || this.unchanged(ref.track, ref.version);
      if (!await stable()) return null;
      const bytes = await this.platform.readBytes(ref.track.source);
      if (this.clock !== ref || !await stable()) return null;
      const mono = await decodeToMono(bytes);
      return this.clock === ref ? mono : null;
    });
  }

  private pausePreload(): void {
    clearTimeout(this.timer);
    this.generation++;
    // An explicit load can adopt a pending decode. Never leave an abandoned
    // job in the pool where another request could mistake it for ready audio.
    for (const [track, item] of this.warmTracks) if (!item.bytes) this.warmTracks.delete(track);
  }

  cancelPreload(): void {
    this.pausePreload();
    this.warmTracks.clear();
  }

  /** Queue order is priority order. Keep completed work across selections and
   * release removed rows or buffers from the other playback mode immediately. */
  preload(tracks?: Track | Track[], ctx?: AudioContext): void {
    this.pausePreload();
    const queue = !tracks ? [] : Array.isArray(tracks) ? tracks : [tracks];
    const selected = new Set<Track>();
    const paths = new Set<string>();
    for (const track of queue) {
      if (track.source.kind !== 'path' || track.error || paths.has(track.source.path)) continue;
      const seconds = track.duration ?? track.meta?.duration;
      if (!seconds || seconds <= 0 || seconds > 480 || seconds * (ctx?.sampleRate ?? 22050) * 8 > MAX_PCM_BYTES) continue;
      paths.add(track.source.path);
      selected.add(track);
      if (selected.size === MAX_TRACKS) break;
    }
    for (const [track, item] of this.warmTracks) {
      if (!selected.has(track) || item.ctx !== ctx) this.warmTracks.delete(track);
    }
    if (!selected.size || !this.platform.trackVersion) return;
    const generation = this.generation;
    this.timer = setTimeout(() => { void this.fill([...selected], generation, ctx); }, 200);
  }

  private async fill(queue: Track[], generation: number, ctx?: AudioContext): Promise<void> {
    let room = ctx ? DECK_BUDGET : PLAYER_BUDGET;
    const active = () => this.generation === generation;
    // Only one speculative file read or decode at a time. Evict from the
    // far end so a newly selected row always gets first claim on the budget.
    for (const [index, track] of queue.entries()) {
      if (!active()) return;
      const saved = this.warmTracks.get(track);
      if (saved) {
        if (saved.bytes > room) break;
        room -= saved.bytes;
        continue;
      }
      const version = await this.version(track);
      if (!active()) return;
      if (!version || version.size <= 0 || version.size > MAX_FILE_BYTES) continue;
      const seconds = track.duration ?? track.meta?.duration ?? 0;
      const estimate = ctx ? Math.ceil(seconds * (ctx.sampleRate || 48000)) * 8 : version.size;
      if (estimate > room) break;
      let reserved = 0;
      for (let i = index + 1; i < queue.length; i++) {
        const later = this.warmTracks.get(queue[i]);
        if (!later) continue;
        if (reserved + later.bytes + estimate > room) this.warmTracks.delete(queue[i]);
        else reserved += later.bytes;
      }
      const item: Prediction = { key: version.key, ctx, bytes: 0 };
      this.warmTracks.set(track, item);
      try {
        const entry = await this.entry(track, version.key);
        if (!active()) return;
        if (ctx) {
          item.deck = this.decodeDeck(track, ctx, () => active() || !!item.adopted, entry, null);
          const prepared = await item.deck;
          if (!active()) return;
          if (!prepared) continue;
          const { buffer } = prepared;
          const actual = buffer.length * buffer.numberOfChannels * 4 || estimate;
          if (actual > room || actual > MAX_PCM_BYTES) break;
          item.bytes = actual;
          prepared.analysis = await prepared.ready;
        } else {
          const bytes = await this.read(track, entry);
          if (!active()) return;
          item.blob = audioBlob(track, bytes);
          item.bytes = item.blob.size;
        }
        room -= item.bytes;
      } catch {
        // A bad track must not prevent the rest of a folder from warming up.
      } finally {
        if (!item.bytes && this.warmTracks.get(track) === item) this.warmTracks.delete(track);
      }
    }
    // First make every short file playable. Waveforms can then follow in
    // the background without forcing a click to wait for earlier rows.
    if (!active() || ctx) return;
    for (const track of queue) {
      if (!active()) return;
      const item = this.warmTracks.get(track);
      if (!item?.blob || item.analysed) continue;
      try {
        const entry = await this.entry(track, item.key);
        if (!active()) return;
        if (!entry.analysis && !entry.working) {
          const bytes = await item.blob.arrayBuffer();
          if (!active()) return;
          await this.analyse(track, entry, bytes);
        } else if (entry.working) await entry.working;
        item.analysed = true;
      } catch { /* Retry on a real load. */ }
    }
  }

  async takeBlob(track: Track): Promise<Blob | undefined> {
    this.pausePreload();
    const item = this.warmTracks.get(track);
    if (!item?.blob) return;
    if ((await this.version(track))?.key === item.key) return item.blob;
    if (this.warmTracks.get(track) === item) this.warmTracks.delete(track);
  }

  async prepare(track: Track, ctx: AudioContext, current: () => boolean, analysis: TrackAnalysis | null = null): Promise<Prepared | undefined> {
    const next = this.warmTracks.get(track);
    if (next?.deck && next.ctx === ctx) next.adopted = true;
    this.warmTracks.delete(track);
    this.pausePreload();
    if (!this.platform.trackVersion) {
      return this.decodeDeck(track, ctx, current, this.transient(track), analysis);
    }
    const version = await this.version(track);
    if (!current()) return;
    if (next?.adopted && next.key === version?.key && next.deck) {
      // A failed speculative request must not poison an explicit load.
      const prepared = await next.deck.catch(() => undefined);
      if (!current()) return;
      if (prepared) return prepared;
    }
    const entry = await this.entry(track, version?.key);
    // A path can be overwritten while its old audio is still playing. The
    // versioned entry is authoritative even when the regular player has a grid.
    if (current()) return this.decodeDeck(track, ctx, current, entry, track.source.kind === 'file' ? analysis : null);
  }

  private async decodeDeck(
    track: Track, ctx: AudioContext, current: () => boolean, entry: TrackEntry, known: TrackAnalysis | null,
  ): Promise<Prepared | undefined> {
    const bytes = await this.read(track, entry);
    if (!current()) return;
    const existing = entry.analysis ?? known;
    // Let the native audio decoder start first. Only the cold path needs a separate
    // analysis decode. Neither a slow analysis nor an analyzer failure can block PLAY.
    const needsAnalysis = !existing && !entry.working;
    const playback = ctx.decodeAudioData(needsAnalysis ? bytes.slice(0) : bytes);
    const ready = existing ? Promise.resolve(existing) :
      (entry.working ?? this.analyse(track, entry, bytes)).catch(() => null);
    const buffer = await playback;
    if (!current()) return;
    const rate = buffer.sampleRate;
    let level = entry.level;
    if (!level || level.rate !== rate) {
      const gain = songGain(buffer.getChannelData(0), buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)), rate);
      entry.level = level = { rate, gain };
      // A concurrent analysis may still be running. It also saves once it has a result.
      this.cache.save(entry);
    }
    return { buffer, gain: level.gain, analysis: entry.analysis ?? existing, ready };
  }
}
