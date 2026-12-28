import { nativeVisual } from './stage-logic';
import type { StageVisual, VisualId } from './visual';
import type { VisualList } from './visual-list';

/** Resolve a stable id to the same scene in both windows. */
export async function loadVisual(id: VisualId, list: VisualList): Promise<StageVisual> {
  const index = list.positionOf(id) - 1;
  if (index < 0) throw new Error('This visual is no longer in the list.');
  return nativeVisual(index);
}
