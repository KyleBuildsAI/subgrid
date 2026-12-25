import { describe, expect, it } from 'vitest';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import { PresetIndex, searchTerms } from '../src/ui/preset-list';
import { EXAMPLES, generateEntries, generateFailures } from '../src/ui/ui-lab-data';
import { NATIVE_SCENES } from '../src/viz/scene-info';

const script = new URL('../scripts/ui-shots.mjs', import.meta.url).href;
const { checkExample, inspectExample } = await import(/* @vite-ignore */ script) as {
  checkExample: (view: Record<string, unknown>) => void;
  inspectExample: (name: string) => Promise<unknown>;
};

describe('interface lab', () => {
  it('uses the complete scene and preset lists and provides both long and failed examples', () => {
    const entries = generateEntries(20000);
    const index = new PresetIndex(entries);
    expect(entries.length).toBe(20000);
    expect(index.groups.map((group) => group.label).slice(0, 3)).toEqual(['3D SCENES', 'SUBGRID', 'FOLDER']);
    expect(entries.slice(0, NATIVE_SCENES.length).map((entry) => entry.name)).toEqual(NATIVE_SCENES.map((scene) => scene.name));
    expect(entries.filter((entry) => entry.family === 'builtin').map((entry) => entry.id)).toEqual(BUILTIN_PRESETS.map((preset) => preset.entry.id));
    expect(entries.filter((entry) => entry.name.length > 100).length).toBeGreaterThan(1);
    const failed = generateFailures(entries)[0];
    const broken = entries.find((entry) => entry.id === failed.id)!;
    expect(broken.family).toBe('library');
    expect(entries[index.search(searchTerms(broken.name))[0]]).toBe(broken);
    expect(generateEntries(0)).toEqual([]);
  });

  it('serializes the browser function and validates all screenshot states without opening a window', () => {
    expect(new Function('return (' + inspectExample.toString() + ')')()).toBeTypeOf('function');
    for (const name of EXAMPLES) {
      const auto = name !== 'off';
      const locked = name === 'locked';
      const menu = name.startsWith('menu-');
      const view = {
        name, auto, locked, menu, pace: 'FLOW', menuPace: 'Flow', paceLit: auto, scenes: NATIVE_SCENES.length,
        dots: NATIVE_SCENES.length + 1, notchPx: 420, pipPx: 5, current: 'GRID', label: name === 'stage' ? 'GRID' : null,
        lit: !auto || locked ? null : name === 'scene' ? 8 : name === 'warming' ? 1 : 5,
        dim: name === 'empty' || name === 'warming', clipped: name === 'long',
        list: name === 'list' || name === 'failed', groups: ['3D SCENES', 'SUBGRID'], failure: 'This preset could not start.',
      };
      checkExample(view);
      expect(() => checkExample({ ...view, dots: 0 })).toThrow(name);
    }
  });
});
