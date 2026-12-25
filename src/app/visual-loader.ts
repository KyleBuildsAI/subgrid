import type { PresetLibrary } from '../milk/preset-library';
import { nativeVisual, presetVisual } from './stage-logic';
import type { StageVisual, VisualId } from './visual';
import type { VisualList } from './visual-list';

/** Only folder presets have to wait for the first scan. A key pressed in the meantime wins. */
export async function restoreVisual(id: VisualId, ready: Promise<void>, selected: () => boolean, start: (id: VisualId) => void): Promise<void> {
  if (id.startsWith('lib:')) await ready;
  // Show.start resolves missing ids against the current list, falling back to its first entry.
  if (!selected()) start(id);
}

/** Load the same visual for both windows, including one choice of random textures. */
export async function loadVisual(id: VisualId, list: VisualList, library: Pick<PresetLibrary, 'load'>): Promise<StageVisual> {
  const entry = list.entry(id);
  if (!entry) throw new Error('This visual is no longer in the list.');
  if (entry.family === 'scene') return nativeVisual(list.positionOf(id) - 1);
  return presetVisual(await library.load(id));
}
