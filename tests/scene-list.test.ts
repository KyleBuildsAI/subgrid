import { describe, expect, it } from 'vitest';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { createScenes } from '../src/viz/scene-list';

describe('native scenes', () => {
  it('are built in the order the selector lists them, under the names it shows', () => {
    expect(createScenes().map((scene) => scene.name)).toEqual(NATIVE_SCENES.map((info) => info.name));
  });

  it('have distinct slugs and an energy between 0 and 1', () => {
    expect(new Set(NATIVE_SCENES.map((info) => info.slug)).size).toBe(NATIVE_SCENES.length);
    for (const { energy } of NATIVE_SCENES) {
      expect(energy).toBeGreaterThanOrEqual(0);
      expect(energy).toBeLessThanOrEqual(1);
    }
  });
});
