import { describe, expect, it, vi } from 'vitest';
import { Director } from '../src/app/director';
import { Show } from '../src/app/show';
import { CUT } from '../src/app/visual';
import { VisualList } from '../src/app/visual-list';
import { loadVisual } from '../src/app/visual-loader';
import { NATIVE_SCENES } from '../src/viz/scene-info';

function setup() {
  const list = new VisualList();
  const stage = { cue: vi.fn(async () => null), show: vi.fn(async () => true) };
  const show = new Show({
    stage, list, director: new Director(() => 0), random: () => 0,
    load: (id) => loadVisual(id, list),
  });
  return { list, stage, show };
}

describe('startup selection', () => {
  it('resolves every stable id to the corresponding renderer slot and rejects unknown ids', async () => {
    const { list } = setup();
    for (const [scene, info] of NATIVE_SCENES.entries()) {
      const id = 'scene:' + info.slug;
      expect(await loadVisual(id, list)).toEqual({ id, name: info.name, kind: 'scene', scene });
    }
    await expect(loadVisual('scene:missing', list)).rejects.toThrow(/no longer/);
  });

  it.each(['scene:lightspeed', 'scene:magnetic', 'scene:city', 'lib:obsolete'])('starts directly on %s with fallback', async (id) => {
    const { stage, show } = setup();
    show.start(id);
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: id === 'lib:obsolete' ? 'scene:magnetic' : id, kind: 'scene',
    }), CUT);
  });

  it('lets a newer manual choice take precedence over restoring a selection', async () => {
    const { stage, show } = setup();
    show.start('scene:lightspeed');
    show.pick('scene:orbit');
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'scene:orbit' }), expect.objectContaining({ style: 'zoom' }));
  });
});
