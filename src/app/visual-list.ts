import { NATIVE_SCENES } from '../viz/scene-info';
import { sceneEnabled } from './scene-order';
import type { SceneFailure, ShowMix, VisualEntry, VisualId } from './visual';

/** Both the browser and AUTO use the same speed ranges. */
export function inMix(entry: VisualEntry, mix: ShowMix): boolean {
  const energy = entry.energy ?? 0.5;
  return mix === 'all' || (mix === 'fast' ? energy >= 0.78 : energy <= 0.45);
}

/** The order is shared by the browser, rail, keyboard and output renderer. */
export class VisualList {
  /** Operator choices. The full list keeps its native stage and rail positions. */
  readonly available: readonly VisualEntry[];
  private readonly indexById = new Map<VisualId, number>();
  private readonly failedScenes = new Map<VisualId, string>();

  constructor(
    private readonly onSceneFailuresChanged?: () => void,
    readonly entries: readonly VisualEntry[] = NATIVE_SCENES.map(({ slug, name, energy, group }) => ({
      id: 'scene:' + slug, name, energy, group: group ?? 'ORIGINALS',
    })),
  ) {
    entries.forEach((entry, index) => {
      if (sceneEnabled(index)) this.indexById.set(entry.id, index);
    });
    this.available = this.indexById.size === entries.length ? entries :
      Array.from(this.indexById.values(), index => ({ ...entries[index], catalogueNumber: index + 1 }));
  }

  entry(id: VisualId): VisualEntry | null {
    const index = this.indexById.get(id);
    return index === undefined ? null : this.entries[index];
  }

  /** Places start at one. A missing id has no place and returns zero. */
  positionOf(id: VisualId): number {
    return (this.indexById.get(id) ?? -1) + 1;
  }

  /** Manual browsing may include groups that AUTO leaves out. Wrap at both ends. */
  step(from: VisualId | null, direction: 1 | -1, accept?: (entry: VisualEntry) => boolean): VisualEntry | null {
    const list = this.entries;
    const at = from === null ? -1 : (this.indexById.get(from) ?? -1);
    // With no starting point the first step lands at the near end of the list.
    let index = at < 0 && direction < 0 ? list.length : at;
    for (let tried = 0; tried < list.length; tried++) {
      index = (index + direction + list.length) % list.length;
      if (index !== at && this.indexById.has(list[index].id) && (!accept || accept(list[index]))) return list[index];
    }
    return null;
  }

  allows(entry: VisualEntry, mix: ShowMix): boolean {
    const current = this.entry(entry.id);
    return !!current && !this.isFailed(entry.id) && inMix(current, mix);
  }

  isFailed(id: VisualId): boolean {
    return this.failedScenes.has(id);
  }

  failures(): readonly SceneFailure[] {
    return Array.from(this.failedScenes, ([id, message]) => ({ id, message }));
  }

  markFailed(id: VisualId, message: string): void {
    if (!this.entry(id)) return;
    const reason = message.trim().split(/\r?\n/)[0].slice(0, 160) || 'Scene unavailable';
    if (this.failedScenes.get(id) === reason) return;
    this.failedScenes.set(id, reason);
    this.onSceneFailuresChanged?.();
  }

  clearFailure(id: VisualId): void {
    if (this.failedScenes.delete(id)) this.onSceneFailuresChanged?.();
  }
}
