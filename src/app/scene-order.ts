import { NATIVE_SCENES } from '../viz/scene-info';
import type { VisualId } from './visual';

/** The stage checks its compiled scene list against the same order as the keys. */
export const NATIVE_SCENE_COUNT = NATIVE_SCENES.length;

/** One slot per native scene and one shared by all MilkDrop presets. */
export const SCENE_COUNT = NATIVE_SCENE_COUNT + 1;

/** Scenes that have a number key: 1 to 8. 9 is MilkDrop. */
export const SCENE_KEYS = Math.min(8, NATIVE_SCENE_COUNT);

/** Where the bracket keys are. */
export function sceneSlot(id: VisualId): number {
  if (!id.startsWith('scene:')) return NATIVE_SCENE_COUNT;
  const slug = id.slice('scene:'.length);
  return Math.max(0, NATIVE_SCENES.findIndex((info) => info.slug === slug));
}

/** Brackets wrap through all slots and pass over what failed. Number keys reach the first scenes and MilkDrop. */
export function sceneShortcut(key: string, from: VisualId, lastPreset: VisualId, isFailed: (id: VisualId) => boolean = () => false): VisualId | null {
  const idAt = (slot: number): VisualId => (slot === NATIVE_SCENE_COUNT ? lastPreset : 'scene:' + NATIVE_SCENES[slot].slug);
  let index: number;
  if (key === '[' || key === ']') {
    const step = key === ']' ? 1 : -1;
    index = sceneSlot(from);
    for (let tries = 0; tries < SCENE_COUNT; tries++) {
      index = (index + step + SCENE_COUNT) % SCENE_COUNT;
      if (!isFailed(idAt(index))) break;
    }
  } else if (key === '9') {
    index = NATIVE_SCENE_COUNT;
  } else if (/^[1-8]$/.test(key) && Number(key) <= SCENE_KEYS) {
    index = Number(key) - 1;
  } else return null;
  return idAt(index);
}
