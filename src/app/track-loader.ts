import type { TrackAnalysis } from '../audio/analysis-core';
import { analyseInWorker, decodeToMono, locateInWorker } from '../audio/analyze-track';
import type { AudioEngine } from '../audio/engine';
import type { LiveSnippet } from '../audio/clock-check';
import type { DeckAudio, Recycle } from '../dj/dj-types';
import { songGain } from '../dj/loudness';
import type { Track } from './operator';
import { mimeFor, sourceFileName, type AudioStream, type Platform } from './platform';
import { cacheVersion, TrackCache, type TrackEntry } from './track-cache';

interface Prepared {
  buffer: DeckAudio;
  recycle?: Recycle;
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
  entry?: TrackEntry;
  promote?: () => void;
  /** Nonzero only for audio returned by the worklet. */
  recent?: number;
  demand?: boolean;
}

// Never speculate on a long mix. Returned channels and preloads share one budget.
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
  private order = 0;
  private deckPlan?: { queue: Track[]; ctx: AudioContext; started: boolean };
  private analysisLane: Promise<void> = Promise.resolve();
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

  private async read(track: Track, version: string): Promise<ArrayBuffer> {
    const bytes = await this.platform.readBytes(track.source);
    if (!version.startsWith('session:') && !await this.unchanged(track, version)) {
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
  private analyse(track: Track, entry: TrackEntry, bytes: ArrayBuffer, clock = false, prediction?: Prediction): Promise<TrackAnalysis> {
    if (entry.analysis) return Promise.resolve(entry.analysis);
    if (entry.working) return entry.working;
    const previous = this.analysisLane;
    entry.working = (async () => {
      const mono = await decodeToMono(bytes);
      // At most one speculative waveform ahead of a real selection on the worker.
      // Queue only mono samples. Neither the audio decode nor the deck waits.
      if (prediction && !prediction.adopted) {
        await Promise.race([previous, new Promise<void>(resolve => { prediction.promote = resolve; })]);
        prediction.promote = undefined;
        if (!prediction.adopted && this.warmTracks.get(track) !== prediction) throw new Error('Preload cancelled.');
      }
      const hint = track.meta?.bpm ?? entry.hint;
      const reference = clock && this.clock?.version === entry.version ? entry.version : undefined;
      const analysis = await analyseInWorker(mono, hint, reference);
      entry.hint = hint;
      entry.analysis = analysis;
      this.cache.save(entry);
      return analysis;
    })().finally(() => { entry.working = undefined; });
    if (prediction) {
      const settled = entry.working.then(() => {}, () => {});
      this.analysisLane = Promise.all([previous, settled]).then(() => {});
    }
    return entry.working;
  }

  /** Only the regular player's current song may supply samples for clock correction. */
  async regular(track: Track, current: () => boolean, bytes?: ArrayBuffer): Promise<TrackAnalysis | undefined> {
    const file = await this.version(track);
    const cached = this.warmTracks.get(track);
    const warm = cached?.key === file?.key ? cached?.entry : undefined;
    const entry = warm && (track.meta?.bpm == null || track.meta.bpm === warm.hint) ? warm : await this.entry(track, file?.key);
    if (!current()) return;
    this.clock = { track, version: entry.version };
    if (entry.analysis) return entry.analysis;
    try {
      if (entry.working) return await entry.working;
      if (cached?.blob && cacheVersion(cached.key) === entry.version) bytes ??= await cached.blob.arrayBuffer();
      bytes ??= await this.read(track, entry.version);
      if (current()) return await this.analyse(track, entry, bytes, true);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
      return this.retryAnalysis(track, entry, current, true);
    }
  }

  /** The worker owns the transferred mono samples. Re-read once after a lost
   * worker, only for a current selection and only with its original version. */
  private async retryAnalysis(track: Track, entry: TrackEntry, current: () => boolean, clock = false) {
    if (!current()) return;
    if (entry.analysis || entry.working) return entry.analysis ?? entry.working;
    const bytes = await this.read(track, entry.version);
    if (current()) return this.analyse(track, entry, bytes, clock);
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
    this.deckPlan = undefined;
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
    this.deckPlan = ctx ? { queue: [...selected], ctx, started: false } : undefined;
    const plan = this.deckPlan;
    this.timer = setTimeout(() => {
      if (plan) plan.started = true;
      void this.fill(plan ? this.priorities(plan.queue) : [...selected], generation, ctx);
    }, 75);
  }

  /** Keep the next row first. Protect expensive jumps before ordinary sequential
   * plays, newest first in each group. The other tracks stay in queue order. */
  private priorities(queue: Track[]): Track[] {
    const rest = queue.slice(1);
    const items = this.warmTracks;
    rest.sort((a, b) => {
      const left = items.get(a);
      const right = items.get(b);
      return Number(!!right?.demand) - Number(!!left?.demand) || (right?.recent ?? 0) - (left?.recent ?? 0);
    });
    return [queue[0], ...rest];
  }

  private trim(queue: Track[], index: number, room: number): void {
    for (let i = index; i < queue.length; i++) {
      const item = this.warmTracks.get(queue[i]);
      if (!item) continue;
      if (item.bytes > room) this.warmTracks.delete(queue[i]);
      else room -= item.bytes;
    }
  }

  private borrow(track: Track, ctx: AudioContext, key: string, prepared: Prepared, demand: boolean): Prepared {
    const { gain, ready, buffer: source } = prepared;
    if (source.duration > 480 || source.length * source.numberOfChannels * 4 > MAX_PCM_BYTES) return prepared;
    // Store metadata only. Playback transfers and detaches the original channels.
    return { ...prepared, recycle: (buffer) => {
      const plan = this.deckPlan;
      if (!plan || plan.ctx !== ctx || buffer.sampleRate !== ctx.sampleRate ||
          !plan.queue.includes(track) || this.warmTracks.has(track)) return;
      const bytes = buffer.length * buffer.numberOfChannels * 4;
      if (!(bytes > 0 && bytes <= MAX_PCM_BYTES) || buffer.duration > 480) return;
      const replay: Prepared = { buffer, gain, analysis: null, ready };
      void ready.then(analysis => { replay.analysis = analysis; });
      this.warmTracks.set(track, { key, ctx, bytes, recent: ++this.order, demand, deck: Promise.resolve(replay) });
      // Trim immediately, including on rapid deck changes that keep resetting
      // the 75 ms timer. The regular file-version check still runs on selection.
      this.trim(this.priorities(plan.queue), 0, DECK_BUDGET);
      // A late port reply can arrive after speculative work has started. Replan
      // so an in-flight decode cannot spend the old amount of available memory.
      if (plan.started) this.preload(plan.queue, ctx);
    } };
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
      this.trim(queue, index + 1, room - estimate);
      const item: Prediction = { key: version.key, ctx, bytes: 0 };
      this.warmTracks.set(track, item);
      try {
        if (ctx) {
          const entry = await this.entry(track, version.key);
          if (!active()) return;
          item.deck = this.decodeDeck(track, ctx, () => active() || !!item.adopted, entry, null, item);
          const prepared = await item.deck;
          if (!active()) return;
          if (!prepared) continue;
          const { buffer } = prepared;
          const actual = buffer.length * buffer.numberOfChannels * 4 || estimate;
          if (actual > room || actual > MAX_PCM_BYTES) break;
          item.bytes = actual;
          void prepared.ready.then(analysis => { prepared.analysis = analysis; });
        } else {
          // File identity is enough for playback. Look up the waveform only in pass two.
          const bytes = await this.read(track, cacheVersion(version.key));
          if (!active()) return;
          item.blob = audioBlob(track, bytes);
          item.bytes = item.blob.size;
        }
        if (item.bytes > estimate) this.trim(queue, index + 1, room - item.bytes);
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
        item.entry = entry;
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
    if (next?.deck && next.ctx === ctx) {
      next.adopted = true;
      next.promote?.();
    }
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
      if (prepared && version) {
        // A previous analysis can have failed while this audio was in the
        // preload pool or on a deck. It is still playable immediately.
        const ready = prepared.ready.then(async result => {
          if (result || !current()) return result;
          const entry = await this.entry(track, version.key);
          return await this.retryAnalysis(track, entry, current) ?? null;
        }).catch(() => null);
        return this.borrow(track, ctx, version.key, { ...prepared, ready }, !!next.recent);
      }
    }
    const entry = await this.entry(track, version?.key);
    // A path can be overwritten while its old audio is still playing. The
    // versioned entry is authoritative even when the regular player has a grid.
    if (!current()) return;
    const prepared = await this.decodeDeck(track, ctx, current, entry, track.source.kind === 'file' ? analysis : null);
    return prepared && version && version.size <= MAX_FILE_BYTES && track.source.kind === 'path'
      ? this.borrow(track, ctx, version.key, prepared, true) : prepared;
  }

  private async decodeDeck(
    track: Track, ctx: AudioContext, current: () => boolean, entry: TrackEntry, known: TrackAnalysis | null, prediction?: Prediction,
  ): Promise<Prepared | undefined> {
    const bytes = await this.read(track, entry.version);
    if (!current()) return;
    const existing = entry.analysis ?? known;
    // Let the native audio decoder start first. Only the cold path needs a separate
    // analysis decode. Neither a slow analysis nor an analyzer failure can block PLAY.
    const needsAnalysis = !existing && !entry.working;
    const playback = ctx.decodeAudioData(needsAnalysis ? bytes.slice(0) : bytes);
    const ready = existing ? Promise.resolve(existing) :
      (entry.working ?? this.analyse(track, entry, bytes, false, prediction)).catch(async error => {
        if (prediction || !(error instanceof DOMException && error.name === 'AbortError')) return null;
        return await this.retryAnalysis(track, entry, current).catch(() => null) ?? null;
      });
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
