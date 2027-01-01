import { NATIVE_SCENES } from '../viz/scene-info';
import type { VisualId } from './visual';

/** The stage checks its compiled scene list against the same order as the keys. */
export const NATIVE_SCENE_COUNT = NATIVE_SCENES.length;

export const SCENE_COUNT = NATIVE_SCENE_COUNT;
export const SCENE_KEYS = Math.min(9, NATIVE_SCENE_COUNT);

// The portable review build keeps the 100 native addresses. Only entries
// cleared for that build can be selected, cued or warmed in either window.
const VERIFIED_REBUILDS = new Set([
  'daybreak', 'platter', 'black-ice',
  'oscilloscope', 'bassline', 'vu-wall', 'twins', 'waterfall',
  'drumline', 'mainstage', 'searchlight',
]);

export function sceneEnabled(slot: number): boolean {
  if (import.meta.env.VITE_VERIFIED_ONLY !== '1') return true;
  const scene = NATIVE_SCENES[slot];
  return !!scene && (slot < 16 || VERIFIED_REBUILDS.has(scene.slug));
}

/** Where the bracket keys are. */
export function sceneSlot(id: VisualId): number {
  const slug = id.slice('scene:'.length);
  return Math.max(0, NATIVE_SCENES.findIndex((info) => info.slug === slug));
}

/** Brackets wrap through all slots and pass over what failed. */
export function sceneShortcut(key: string, from: VisualId, isFailed: (id: VisualId) => boolean = () => false): VisualId | null {
  const idAt = (slot: number): VisualId => 'scene:' + NATIVE_SCENES[slot].slug;
  let index: number;
  if (key === '[' || key === ']') {
    const step = key === ']' ? 1 : -1;
    index = sceneSlot(from);
    for (let tries = 0; tries < SCENE_COUNT; tries++) {
      index = (index + step + SCENE_COUNT) % SCENE_COUNT;
      if (sceneEnabled(index) && !isFailed(idAt(index))) return idAt(index);
    }
    return null;
  } else if (/^[1-9]$/.test(key) && Number(key) <= SCENE_KEYS) {
    index = Number(key) - 1;
  } else return null;
  return idAt(index);
}
