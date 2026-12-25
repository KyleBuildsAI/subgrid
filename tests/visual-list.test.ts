import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { VisualList } from '../src/app/visual-list';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import type { MilkPresetEntry, MilkPresetFailure } from '../src/milk/milk-types';
import { PresetLibrary } from '../src/milk/preset-library';
import { SCENE_KEYS } from '../src/app/scene-order';
import { NATIVE_SCENES } from '../src/viz/scene-info';

function preset(name: string, group = ''): MilkPresetEntry {
  return { id: `lib:${name}`, name, group };
}

function setup(onSceneFailuresChanged?: () => void) {
  const folder = { entries: [preset('first'), preset('last')], failures: [] as MilkPresetFailure[] };
  const library = new PresetLibrary({
    source: {
      milkList: async () => folder.entries,
      milkFailures: async () => folder.failures,
      milkStatus: async () => ({ folder: null, source: 'none', total: 0, converted: 0, failed: 0, busy: false }),
      milkLoad: async () => { throw new Error('Browsing must not load presets'); },
      milkTextures: async () => [],
      onMilkStatus: () => () => undefined,
    },
    onChange: () => undefined,
    onError: (error) => { throw error; },
  });
  return { folder, library, list: new VisualList(library, onSceneFailuresChanged) };
}

describe('VisualList', () => {
  it('documents the native scene keys and the following MilkDrop key in the README', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toContain(`| 1 to ${SCENE_KEYS} | Pick one of the first eight 3D scenes |`);
    expect(readme).toContain('| 9 | Return to the last MilkDrop preset |');
  });

  it('uses stable ids and one-based places across scene, built-in and folder boundaries', async () => {
    const { library, list, folder } = setup();
    const original = list.entries;
    await library.start();
    expect(list.entries).not.toBe(original);
    expect(list.entries.slice(0, NATIVE_SCENES.length)).toEqual(NATIVE_SCENES.map(({ slug, name, energy }) => ({
      id: `scene:${slug}`, name, energy, group: '3D SCENES', family: 'scene',
    })));
    expect(list.entries.slice(NATIVE_SCENES.length).map((entry) => entry.id)).toEqual([
      ...BUILTIN_PRESETS.map(({ entry }) => entry.id), ...folder.entries.map((entry) => entry.id),
    ]);
    list.entries.forEach((entry, index) => {
      expect(list.entry(entry.id)).toBe(entry);
      expect(list.positionOf(entry.id)).toBe(index + 1);
    });

    const old = list.entries;
    folder.entries = [preset('other')];
    await library.refresh();
    expect(list.positionOf('lib:other')).toBe(list.entries.length);
    expect(list.positionOf('lib:first')).toBe(0);
    expect(list.entry('lib:last')).toBeNull();
    expect(list.allows(old[old.length - 1], 'all')).toBe(false);
  });

  it('gives every built-in preset an energy between 0 and 1', () => {
    const { list } = setup();
    for (const { entry } of BUILTIN_PRESETS) {
      const energy = list.entry(entry.id)?.energy;
      expect(energy, entry.id).toBeGreaterThanOrEqual(0);
      expect(energy, entry.id).toBeLessThanOrEqual(1);
    }
  });

  it('uses the judged energies and leaves folder entries neutral even in a folder named SUBGRID', async () => {
    const { library, list, folder } = setup();
    folder.entries = [preset('ice-tunnel', 'SUBGRID')];
    await library.start();
    expect(list.entry('builtin:acid-lattice')?.energy).toBe(0.7);
    expect(list.entry('builtin:aurora-veil')?.energy).toBe(0.2);
    expect(list.entry('builtin:coral-growth')?.energy).toBe(0.3);
    expect(list.entry('builtin:ice-tunnel')?.energy).toBe(0.35);
    expect(list.entry('builtin:ink-storm')?.energy).toBe(0.45);
    expect(list.entry('builtin:liquid-chrome')?.energy).toBe(0.5);
    expect(list.entry('builtin:magma-corona')?.energy).toBe(0.8);
    expect(list.entry('builtin:neon-mandala')?.energy).toBe(0.65);
    expect(list.entry('builtin:prism-gate')?.energy).toBe(0.6);
    expect(list.entry('builtin:star-drive')?.energy).toBe(0.85);
    expect(list.entry('builtin:violet-halo')?.energy).toBe(0.4);
    expect(list.entry('lib:ice-tunnel')?.family).toBe('library');
    expect(list.entry('lib:ice-tunnel')?.energy).toBeUndefined();
  });

  it('steps either way through 1500 presets without rebuilding the list or returning the start', async () => {
    const { library, list, folder } = setup();
    folder.entries = Array.from({ length: 1500 }, (_, index) => preset(String(index)));
    await library.start();
    const entries = list.entries;
    const first = entries[0];
    const last = entries[entries.length - 1];
    expect(list.step(null, 1)).toBe(first);
    expect(list.step('lib:gone', -1)).toBe(last);
    expect(list.step(first.id, -1)).toBe(last);
    expect(list.step(last.id, 1)).toBe(first);
    expect(list.step('lib:0', 1, (entry) => entry.family === 'scene')).toBe(first);
    expect(list.step(first.id, -1, (entry) => entry.family === 'builtin')?.id).toBe(BUILTIN_PRESETS[BUILTIN_PRESETS.length - 1].entry.id);
    expect(list.step(first.id, 1, (entry) => entry.id === first.id)).toBeNull();
    expect(list.step(null, -1, () => false)).toBeNull();
    expect(list.entries).toBe(entries);
  });

  it('applies mixes and nested group exclusions only to draws', async () => {
    const { library, list, folder } = setup();
    folder.entries.push(preset('test', 'Stuff/DEVELOPMENT/wip'), preset('broken', '_broken_maybe'), preset('safe', 'developmental'));
    await library.start();
    const allowed = list.entries.filter((entry) => list.allows(entry, 'all'));
    expect(allowed.filter((entry) => entry.family === 'library').map((entry) => entry.name)).toEqual(['first', 'last', 'safe']);
    expect(list.step('lib:last', 1)?.id).toBe('lib:test');
    expect(list.step('lib:safe', -1)?.id).toBe('lib:broken');
    for (const entry of allowed) {
      expect(list.allows(entry, 'scenes')).toBe(entry.family === 'scene');
      expect(list.allows(entry, 'milkdrop')).toBe(entry.family !== 'scene');
    }
  });

  it('shares preset failures with the library, keeping scene failures local and shell failures intact', async () => {
    const changed = vi.fn();
    const { library, list, folder } = setup(changed);
    folder.failures = [{ id: 'lib:last', message: 'Could not convert' }];
    await library.start();
    const entries = list.entries;
    const scene = entries[0];
    const first = entries[entries.length - 2];
    list.markFailed(scene.id, 'Could not start\nMore detail');
    list.markFailed(scene.id, 'Could not start');
    list.markFailed(first.id, 'Could not load\nMore detail');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(library.failures).toEqual([{ id: first.id, message: 'Could not load' }, ...folder.failures]);
    expect(list.failures(library.failures)).toEqual([{ id: scene.id, message: 'Could not start' }, ...library.failures]);
    expect(list.allows(scene, 'scenes')).toBe(false);
    expect(list.allows(first, 'all')).toBe(false);
    list.clearFailure('lib:last');
    expect(list.isFailed('lib:last')).toBe(true);
    list.clearFailure(first.id);
    list.clearFailure(scene.id);
    list.clearFailure(scene.id);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(list.failures(library.failures)).toBe(library.failures);
    expect(library.failures).toEqual(folder.failures);
    expect(list.allows(scene, 'scenes')).toBe(true);
    expect(list.allows(first, 'milkdrop')).toBe(true);
    expect(list.entries).toBe(entries);
  });
});
