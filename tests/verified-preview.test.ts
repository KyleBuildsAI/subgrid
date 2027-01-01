import { afterEach, describe, expect, it, vi } from 'vitest';
import { Director } from '../src/app/director';
import { sceneShortcut } from '../src/app/scene-order';
import { Show } from '../src/app/show';
import { VisualList } from '../src/app/visual-list';
import { loadVisual } from '../src/app/visual-loader';
import { PresetIndex } from '../src/ui/preset-list';
import { NATIVE_SCENES } from '../src/viz/scene-info';

const slots = [...Array.from({ length: 16 }, (_, i) => i + 1), 73, 74, 78, 87, 88, 89, 90, 91, 92, 93, 95];
const ids = slots.map(n => 'scene:' + NATIVE_SCENES[n - 1].slug);

afterEach(() => vi.unstubAllEnvs());

function preview() {
  vi.stubEnv('VITE_VERIFIED_ONLY', '1');
  return new VisualList();
}

describe('verified portable build', () => {
  it('keeps all native addresses and exposes only the cleared scenes', async () => {
    const list = preview();
    expect(list.entries).toHaveLength(100);
    expect(list.available.map(e => e.id)).toEqual(ids);
    for (const [i, entry] of list.entries.entries()) {
      if (slots.includes(i + 1)) {
        expect(list.positionOf(entry.id)).toBe(i + 1);
        expect(await loadVisual(entry.id, list)).toMatchObject({ id: entry.id, scene: i, name: entry.name });
      } else {
        expect(list.entry(entry.id)).toBeNull();
        expect(list.positionOf(entry.id)).toBe(0);
        for (const mix of ['all', 'fast', 'calm'] as const) expect(list.allows(entry, mix)).toBe(false);
        await expect(loadVisual(entry.id, list)).rejects.toThrow(/no longer/);
      }
    }
    expect(list.failures()).toEqual([]);
  });

  it('uses the original numbers in searches and skips parked slots both ways', () => {
    const list = preview();
    const index = new PresetIndex(list.available);
    for (const [i, id] of ids.entries()) {
      expect([...index.search([String(slots[i]).padStart(3, '0')])]).toEqual([i]);
      for (const dir of [1, -1] as const) {
        const next = ids[(i + dir + ids.length) % ids.length];
        expect(list.step(id, dir)?.id).toBe(next);
        expect(sceneShortcut(dir === 1 ? ']' : '[', id)).toBe(next);
      }
    }
    for (const query of ['017', 'volume', 'prism', '075', '076', '100']) expect(index.search([query])).toHaveLength(0);
    expect(sceneShortcut(']', 'scene:reactor', id => id === 'scene:mainstage')).toBe('scene:searchlight');
  });

  it('restores a parked visual to the first original and never cues a parked scene', async () => {
    const list = preview();
    const stage = { cue: vi.fn(async () => null), show: vi.fn(async () => true) };
    const load = vi.fn((id: string) => loadVisual(id, list));
    const show = new Show({ stage, list, load, random: () => .999, director: new Director(() => .5) });
    show.start('scene:volume');
    await vi.waitFor(() => expect(show.current?.id).toBe('scene:magnetic'));
    show.pick('scene:prism');
    expect(show.current?.id).toBe('scene:magnetic');
    for (let n = 0; n < 60; n++) {
      show.next();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(load.mock.calls.length).toBeGreaterThan(54);
    expect(load.mock.calls.every(([id]) => ids.includes(id))).toBe(true);
  });

  it('leaves the full development catalogue available outside the portable preview', () => {
    vi.stubEnv('VITE_VERIFIED_ONLY', '');
    const list = new VisualList();
    expect(list.available).toEqual(list.entries);
    expect(sceneShortcut(']', 'scene:reactor')).toBe('scene:turbojet');
    expect(list.positionOf('scene:volume')).toBe(75);
  });
});
