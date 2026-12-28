import type { Rating, RatingChanges } from '../../electron/ratings.mjs';
import { songKey, type Platform, type TrackSource } from './platform';

export const SAVE_NOTE_EVENT = 'subgrid:save-note';

export function saveOpenNote(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SAVE_NOTE_EVENT));
}

type Song = Extract<TrackSource, { kind: 'path' }>;
type PageRating = Rating & { saveError?: string };

interface FailedEdit {
  source: Song;
  folder: string;
  changes: RatingChanges;
  reason: string;
}

interface Folder {
  rows?: Map<string, Rating>;
  readError?: string;
  failed: Map<string, FailedEdit>;
  pending: Map<string, RatingChanges[]>;
  tail: Promise<void>;
}

const UNRATED: Rating = { stars: 0, note: '', bpm: null };

/** Single files and old sessions have no recorded root. Keep the slash on a drive root. */
function ratingPath(source: TrackSource) {
  if (source.kind !== 'path') return;
  const last = source.path.startsWith('/') && !source.path.startsWith('//')
    ? source.path.lastIndexOf('/') : Math.max(source.path.lastIndexOf('/'), source.path.lastIndexOf('\\'));
  if (last < 0) return;
  const isRoot = last === 0 || (last === 2 && source.path[1] === ':');
  const folder = source.folder || source.path.slice(0, isRoot ? last + 1 : last);
  const root = songKey(folder).replace(/\/+$/, '') + '/';
  const path = songKey(source.path);
  if (!path.startsWith(root)) return;
  return { folder, root, track: path.slice(root.length) };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Queue focus reads with edits in each folder so a slow read cannot undo a save. */
export class Ratings {
  private readonly folders = new Map<string, Folder>();

  constructor(
    private readonly platform: Pick<Platform, 'readRatings' | 'writeRating' | 'onRatingsFlush'>,
    private readonly changed: (source?: TrackSource) => void,
    private readonly report: (message: string) => void,
  ) {
    platform.onRatingsFlush?.(() => this.flush());
  }

  async flush(): Promise<void> {
    saveOpenNote();
    // Another edit can join a folder while its earlier save is still running.
    for (;;) {
      const folders = Array.from(this.folders.values());
      const work = folders.map((cache) => cache.tail);
      await Promise.all(work);
      saveOpenNote();
      if (folders.length === this.folders.size && folders.every((cache, index) => cache.tail === work[index])) return;
    }
  }

  private async read(folder: string, cache: Folder): Promise<void> {
    try {
      const rows = await this.platform.readRatings(folder);
      cache.rows = new Map(Object.entries(rows).map(([path, rating]) => [songKey(path, folder), rating]));
      cache.readError = undefined;
    } catch (error) {
      const reason = message(error);
      // A folder that cannot be opened also fails every retry. Keep the warning on the row.
      if (!cache.failed.size && cache.readError !== reason) this.report('Could not read ratings in ' + folder + ': ' + reason);
      cache.readError = reason;
    }
  }

  private async save(cache: Folder, track: string, folder: string, source: Song, changes: RatingChanges, silent: boolean): Promise<void> {
    try {
      // Only the file knows what the owner changed since the last read.
      const rating = await this.platform.writeRating(folder, source.path, changes);
      cache.rows!.set(track, rating);
      cache.failed.delete(track);
    } catch (error) {
      const reason = 'Could not save rating: ' + message(error);
      cache.failed.set(track, { source, folder, changes, reason });
      if (!silent) this.report(reason);
    }
  }

  private async retry(cache: Folder, except?: string): Promise<void> {
    for (const [track, failed] of cache.failed) {
      if (track === except) continue;
      await this.save(cache, track, failed.folder, failed.source, failed.changes, true);
      this.changed(failed.source);
    }
  }

  async load(sources: readonly TrackSource[], refresh = false): Promise<void> {
    const reads = new Map<string, Promise<void>>();
    for (const source of sources) {
      const place = ratingPath(source);
      if (!place || reads.has(place.root)) continue;
      const { root, folder } = place;
      const known = this.folders.get(root);
      const cache: Folder = known ?? { pending: new Map(), failed: new Map(), tail: Promise.resolve() };
      if (!known || refresh || cache.readError !== undefined) {
        this.folders.set(root, cache);
        cache.tail = cache.tail.then(async () => {
          await this.read(folder, cache);
          if (refresh) await this.retry(cache);
        });
      }
      reads.set(root, cache.tail);
    }
    // A track removed from the queue can still have an unsaved note.
    if (refresh) {
      for (const [root, cache] of this.folders) {
        if (reads.has(root) || !cache.failed.size) continue;
        cache.tail = cache.tail.then(() => this.retry(cache));
        reads.set(root, cache.tail);
      }
    }
    await Promise.all(reads.values());
  }

  /** Leave the controls out until the first read, so a star click cannot overwrite an unseen note. */
  get(source: TrackSource): PageRating | undefined {
    const place = ratingPath(source);
    if (!place) return;
    const cache = this.folders.get(place.root);
    if (!cache?.rows) return;
    let rating: PageRating = cache.rows.get(place.track) ?? UNRATED;
    const failed = cache.failed.get(place.track);
    if (failed) rating = { ...rating, ...failed.changes, saveError: failed.reason };
    for (const edit of cache.pending.get(place.track) ?? []) rating = { ...rating, ...edit };
    return rating;
  }

  async set(source: TrackSource, changes: Partial<Pick<Rating, 'stars' | 'note'>>, bpm: number | null): Promise<void> {
    const place = ratingPath(source);
    if (!place || source.kind !== 'path') return;
    const cache = this.folders.get(place.root);
    if (!cache?.rows) return;
    const { track, folder } = place;
    const edits = cache.pending.get(track) ?? [];
    const edit: RatingChanges = { ...changes };
    if (bpm !== null && Number.isFinite(bpm) && bpm > 0 && bpm !== this.get(source)?.bpm) edit.bpm = bpm;
    if (edit.note !== undefined) edit.note = edit.note.trim();
    edits.push(edit);
    cache.pending.set(track, edits);
    this.changed(source);
    cache.tail = cache.tail.then(async () => {
      const refresh = cache.readError !== undefined;
      if (refresh) await this.read(folder, cache);
      // Combine a failed edit with its replacement so an older value never wins a retry.
      const combined = { ...cache.failed.get(track)?.changes, ...edit };
      await this.save(cache, track, folder, source, combined, false);
      edits.shift();
      if (!edits.length) cache.pending.delete(track);
      this.changed(refresh ? undefined : source);
      await this.retry(cache, track);
    });
    await cache.tail;
  }
}
