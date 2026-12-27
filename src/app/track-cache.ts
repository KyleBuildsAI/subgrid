import { ANALYSIS_SAMPLE_RATE, HOP, type TrackAnalysis } from '../audio/analysis-core';

// Bump when the analyzer or gain algorithm changes. Only derived data goes on disk.
export const cacheVersion = (key: string) => '1:' + key;

interface CachedTrack {
  version: string;
  hint: number | null;
  analysis: TrackAnalysis;
  level?: { rate: number; gain: number };
}

export interface AnalysisStore {
  read(path: string): Promise<unknown>;
  write(path: string, value: CachedTrack): Promise<void>;
}

/** The desktop origin has its own IndexedDB in the application profile. Structured
 * cloning preserves typed arrays without JSON expansion or detaching the live waveform. */
function profileStore(): AnalysisStore {
  let connection: Promise<IDBDatabase> | undefined;
  function open() {
    return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('subgrid-track-analysis', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('tracks');
      request.onblocked = request.onerror = () => reject(new Error('Track cache unavailable'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
    });
  }
  return {
    async read(path) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction('tracks').objectStore('tracks').get(path);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    },
    async write(path, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('tracks', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('tracks').put(value, path);
      });
    },
  };
}

export interface TrackEntry {
  path?: string;
  version: string;
  hint: number | null;
  analysis?: TrackAnalysis;
  level?: CachedTrack['level'];
  working?: Promise<TrackAnalysis>;
}

function usable(value: unknown, version: string): value is CachedTrack {
  const stored = value as CachedTrack | undefined;
  const a = stored?.analysis;
  if (stored?.version !== version || !a || a.sampleRate !== ANALYSIS_SAMPLE_RATE || a.hop !== HOP ||
      !(a.duration > 0 && Number.isFinite(a.duration)) || !Number.isFinite(a.frameRate) ||
      (a.bpm !== null && !(a.bpm > 0 && Number.isFinite(a.bpm))) ||
      ![a.beatOffset, a.downbeat, a.tempoConfidence].every(Number.isFinite)) return false;
  const arrays = [a.kicks, a.kickStrength, a.snares, a.snareStrength, a.drops, a.intensity,
    a.wavePeak, a.waveLow, a.waveMid, a.waveHigh];
  return arrays.every(array => array instanceof Float32Array) &&
    a.kicks.length === a.kickStrength.length && a.snares.length === a.snareStrength.length &&
    a.wavePeak.length > 0 && [a.waveLow, a.waveMid, a.waveHigh].every(band => band.length === a.wavePeak.length);
}

export class TrackCache {
  private readonly recent = new Map<string, Promise<TrackEntry>>();

  constructor(private readonly store: AnalysisStore = profileStore()) {}

  async lookup(path: string, key: string, hint: number | null): Promise<TrackEntry> {
    const version = cacheVersion(key);
    const job = this.recent.get(version) ?? this.restore(path, version);
    this.recent.delete(version);
    this.recent.set(version, job);
    if (this.recent.size > 8) this.recent.delete(this.recent.keys().next().value!);
    const entry = await job;
    // Tags can still be loading. An unknown hint mustn't discard a known good result.
    if (hint !== null && entry.hint !== hint) {
      entry.hint = hint;
      entry.analysis = undefined;
    }
    return entry;
  }

  private async restore(path: string, version: string): Promise<TrackEntry> {
    const entry: TrackEntry = { path, version, hint: null };
    // Never hold up PLAY for a stalled profile or blocked database.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const data = await Promise.race([
        this.store.read(path),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 500); }),
      ]);
      if (usable(data, version)) {
        entry.analysis = data.analysis;
        entry.hint = data.hint;
        if (data.level && Number.isFinite(data.level.gain) && data.level.gain > 0 && data.level.gain <= 2) {
          entry.level = data.level;
        }
      }
    } catch { /* A missing or unavailable cache is a normal cold load. */ }
    finally { clearTimeout(timer); }
    return entry;
  }

  save({ path, version, hint, analysis, level }: TrackEntry): void {
    if (!path || !analysis) return;
    // Replacing the path's previous version prevents edits from growing the cache.
    void this.store.write(path, { version, hint, analysis, level }).catch(() => {
      // A full disk must never block playback. The session still has its recent entries.
    });
  }
}
