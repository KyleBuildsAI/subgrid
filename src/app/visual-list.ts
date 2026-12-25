import type { MilkPresetEntry, MilkPresetFailure } from '../milk/milk-types';
import { shortMessage, type PresetLibrary } from '../milk/preset-library';
import { NATIVE_SCENES } from '../viz/scene-info';
import type { ShowMix, VisualEntry, VisualId } from './visual';

// Judged intensity from 0 to 1. Leave unrated presets neutral.
const BUILTIN_ENERGY: Readonly<Partial<Record<VisualId, number>>> = {
  'builtin:acid-lattice': 0.7,
  'builtin:aurora-veil': 0.2,
  'builtin:circuit-rush': 0.75,
  'builtin:coral-growth': 0.3,
  'builtin:ember-rain': 0.75,
  'builtin:glitch-mosh': 0.9,
  'builtin:honey-hive': 0.35,
  'builtin:ice-tunnel': 0.35,
  'builtin:ink-storm': 0.45,
  'builtin:jelly-bloom': 0.25,
  'builtin:julia-feather': 0.5,
  'builtin:liquid-chrome': 0.5,
  'builtin:magma-corona': 0.8,
  'builtin:magnet-goo': 0.55,
  'builtin:moire-pulse': 0.7,
  'builtin:neon-mandala': 0.65,
  'builtin:prism-gate': 0.6,
  'builtin:silk-ribbons': 0.3,
  'builtin:stained-voronoi': 0.45,
  'builtin:star-drive': 0.85,
  'builtin:thunder-web': 0.95,
  'builtin:toxic-smoke': 0.4,
  'builtin:violet-halo': 0.4,
};

// Authors set these subfolders aside for broken or unfinished work.
const AUTO_EXCLUDED_GROUPS = ['_broken_maybe', 'development'];

type Library = Pick<PresetLibrary, 'entries' | 'isFailed' | 'markFailed' | 'clearFailure'>;

/** One order for the list, the rail and both kinds of visual. */
export class VisualList {
  private presets: readonly MilkPresetEntry[] | null = null;
  private list: VisualEntry[] = [];
  private readonly indexById = new Map<VisualId, number>();
  private readonly excluded = new Set<VisualId>();
  private readonly failedScenes = new Map<VisualId, string>();

  constructor(private readonly library: Library, private readonly onSceneFailuresChanged?: () => void) {}

  /** Native scenes, built-ins, then the preset folder in its own order. */
  get entries(): readonly VisualEntry[] {
    this.refresh();
    return this.list;
  }

  // The library replaces its array on a refresh. Rebuild only when that happens.
  private refresh(): void {
    const presets = this.library.entries;
    if (presets === this.presets) return;
    this.presets = presets;
    this.list = NATIVE_SCENES.map(({ slug, name, energy }) => ({
      id: `scene:${slug}`, name, energy, group: '3D SCENES', family: 'scene',
    }));
    this.excluded.clear();
    for (const { id, name, group } of presets) {
      const family = id.startsWith('builtin:') ? 'builtin' : 'library';
      const entry: VisualEntry = { id, name, group, family };
      const energy = BUILTIN_ENERGY[id];
      if (energy !== undefined) entry.energy = energy;
      this.list.push(entry);
      if (group.toLowerCase().split('/').some((part) => AUTO_EXCLUDED_GROUPS.includes(part))) this.excluded.add(id);
    }
    this.indexById.clear();
    this.list.forEach((entry, index) => this.indexById.set(entry.id, index));
  }

  /** Null for an id that has gone away with a change of folder. */
  entry(id: VisualId): VisualEntry | null {
    this.refresh();
    const index = this.indexById.get(id);
    return index === undefined ? null : this.list[index];
  }

  /** Places start at one. A missing id has no place and returns zero. */
  positionOf(id: VisualId): number {
    this.refresh();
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
      if (index !== at && (!accept || accept(list[index]))) return list[index];
    }
    return null;
  }

  /** Draws obey the mix and skip failed, excluded and removed entries. */
  allows(entry: VisualEntry, mix: ShowMix): boolean {
    const current = this.entry(entry.id);
    if (!current || this.excluded.has(entry.id) || this.isFailed(entry.id)) return false;
    return current.family === 'scene' ? mix !== 'milkdrop' : mix !== 'scenes';
  }

  /** Scene failures stay local to this window. The library also knows about conversion failures. */
  isFailed(id: VisualId): boolean {
    return id.startsWith('scene:') ? this.failedScenes.has(id) : this.library.isFailed(id);
  }

  /** Show scene failures alongside preset failures without changing the library's records. */
  failures(presets: readonly MilkPresetFailure[]): readonly MilkPresetFailure[] {
    if (!this.failedScenes.size) return presets;
    const scenes = Array.from(this.failedScenes, ([id, message]) => ({ id, message }));
    return [...scenes, ...presets];
  }

  /** Keep a failed visual out of history and future draws. */
  markFailed(id: VisualId, message: string): void {
    if (!id.startsWith('scene:')) {
      this.library.markFailed(id, message);
      return;
    }
    const reason = shortMessage(message);
    if (this.failedScenes.get(id) === reason) return;
    this.failedScenes.set(id, reason);
    this.onSceneFailuresChanged?.();
  }

  /** A successful manual retry puts a visual back in the draw. */
  clearFailure(id: VisualId): void {
    if (!id.startsWith('scene:')) this.library.clearFailure(id);
    else if (this.failedScenes.delete(id)) this.onSceneFailuresChanged?.();
  }
}
