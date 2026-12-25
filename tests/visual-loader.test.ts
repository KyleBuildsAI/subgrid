import { describe, expect, it, vi } from 'vitest';
import { Director } from '../src/app/director';
import { Show } from '../src/app/show';
import { CUT } from '../src/app/visual';
import { VisualList } from '../src/app/visual-list';
import { loadVisual, restoreVisual } from '../src/app/visual-loader';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import { NATIVE_SCENES } from '../src/viz/scene-info';

function setup() {
  const entries = BUILTIN_PRESETS.map((item) => item.entry);
  const library = {
    entries, isFailed: () => false, markFailed: (id: string, message: string) => ({ id, message }), clearFailure: vi.fn(),
    load: vi.fn(async (id: string) => ({ id, name: 'Preset', body: BUILTIN_PRESETS[0], textures: [] })),
  };
  const list = new VisualList(library);
  const stage = { cue: vi.fn(async () => null), show: vi.fn(async () => true) };
  let selected = false;
  const show = new Show({
    stage, list, director: new Director(() => 0), random: () => 0,
    load: (id) => loadVisual(id, list, library),
    onTarget: (value) => { selected = !!value; },
  });
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => { finish = resolve; });
  const restore = (id: string) => restoreVisual(id, ready, () => selected, (saved) => show.start(saved));
  return { library, list, stage, show, finish, restore };
}

describe('startup selection', () => {
  it('loads native slots and built-ins without waiting for a folder, and rejects unknown ids', async () => {
    const { list, library, restore, stage } = setup();
    for (const [scene, info] of NATIVE_SCENES.entries()) {
      const id = 'scene:' + info.slug;
      expect(await loadVisual(id, list, library)).toEqual({ id, name: info.name, kind: 'scene', scene });
    }
    expect(library.load).not.toHaveBeenCalled();
    await expect(loadVisual('lib:missing', list, library)).rejects.toThrow(/no longer/);
    const id = library.entries[0].id;
    await restore(id);
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledWith(expect.objectContaining({ id, kind: 'preset' }), CUT);
  });

  it.each([true, false])('waits for the folder scan before resolving a saved id (present %s)', async (present) => {
    const { list, library, stage, restore, finish } = setup();
    const saved = 'lib:slow';
    const restored = restore(saved);
    expect(stage.show).not.toHaveBeenCalled();
    if (present) library.entries = [...library.entries, { id: saved, name: 'Preset', group: '' }];
    finish();
    await restored;
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledWith(expect.objectContaining({ id: present ? saved : list.entries[0].id }), CUT);
  });

  it('leaves a newer manual choice alone when the scan finishes', async () => {
    const { stage, show, restore, finish } = setup();
    const restored = restore('lib:slow');
    show.pick('scene:orbit');
    finish();
    await restored;
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'scene:orbit' }), expect.objectContaining({ style: 'zoom' }));
  });
});
