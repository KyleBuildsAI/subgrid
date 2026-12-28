import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { VisualList, inMix } from '../src/app/visual-list';
import { SCENE_KEYS } from '../src/app/scene-order';
import { NATIVE_SCENES } from '../src/viz/scene-info';

describe('VisualList', () => {
  it('documents the native scene keys in the README', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toContain(`| 1 to ${SCENE_KEYS} | Pick one of the first nine 3D scenes |`);
  });

  it('uses unique, stable ids, names and one-based places for the full catalogue', () => {
    const list = new VisualList();
    expect(list.entries).toHaveLength(100);
    expect(new Set(list.entries.map((item) => item.name)).size).toBe(100);
    for (const [i, scene] of NATIVE_SCENES.entries()) {
      const id = 'scene:' + scene.slug;
      expect(scene.slug).toMatch(/^[a-z0-9-]+$/);
      expect(list.entry(id)).toBe(list.entries[i]);
      expect(list.entry(id)?.group).toBe(scene.group ?? 'ORIGINALS');
      expect(list.entry(id)?.energy).toBe(scene.energy);
      expect(list.positionOf(id)).toBe(i + 1);
      expect(scene.energy).toBeGreaterThanOrEqual(0);
      expect(scene.energy).toBeLessThanOrEqual(1);
    }
    expect(list.entry('scene:removed')).toBeNull();
    expect(list.positionOf('scene:removed')).toBe(0);
    expect(list.positionOf('scene:lightspeed')).toBe(100);
  });

  it('preserves the original 16 slots when adding new sections', () => {
    expect(NATIVE_SCENES.slice(0, 16).map((scene) => scene.slug)).toEqual([
      'magnetic', 'orbit', 'grid', 'pulse', 'tunnel', 'lasers', 'swarm', 'chrome', 'city',
      'singularity', 'shards', 'tempest', 'stacks', 'monolith', 'fractal', 'reactor',
    ]);
  });

  it('steps either way through a large catalogue without rebuilding it or returning the start', () => {
    const entries = Array.from({ length: 1500 }, (_, i) => ({ id: 'scene:' + i, group: 'Test', name: 'Scene ' + i }));
    const list = new VisualList(undefined, entries);
    for (const direction of [1, -1] as const) {
      let from = null as string | null;
      for (let i = 0; i < entries.length; i++) {
        const next = list.step(from, direction)!;
        expect(next).toBe(entries[direction === 1 ? i : entries.length - 1 - i]);
        from = next.id;
      }
      expect(list.step(from, direction)).toBe(list.step(null, direction));
      expect(list.step(from, direction, (entry) => entry.id === from)).toBeNull();
      expect(list.entries).toBe(entries);
    }
    expect(new VisualList(undefined, []).step(null, 1)).toBeNull();
  });

  it('applies inclusive speed ranges only when requested and wraps through the allowed subset', () => {
    const list = new VisualList();
    const base = list.entries[0];
    expect(inMix({ ...base, energy: 0.78 }, 'fast')).toBe(true);
    expect(inMix({ ...base, energy: 0.779 }, 'fast')).toBe(false);
    expect(inMix({ ...base, energy: 0.45 }, 'calm')).toBe(true);
    expect(inMix({ ...base, energy: 0.451 }, 'calm')).toBe(false);
    expect(inMix({ ...base, energy: undefined }, 'calm')).toBe(false);
    expect(list.step('scene:lightspeed', 1)?.id).toBe('scene:magnetic');
    expect(list.step('scene:lightspeed', 1, (entry) => list.allows(entry, 'fast'))?.id).toBe('scene:tunnel');
    expect(list.step('scene:magnetic', -1, (entry) => list.allows(entry, 'calm'))?.id).toBe('scene:eclipse');
    expect(list.allows({ ...base, id: 'missing' }, 'all')).toBe(false);
  });

  it('skips failed scenes, keeps a single useful failure message, and allows manual retries', () => {
    const changed = vi.fn();
    const list = new VisualList(changed);
    const id = 'scene:tunnel';
    list.markFailed('unknown', 'No such scene');
    list.markFailed(id, '  Timeout\nTrace omitted');
    list.markFailed(id, 'Timeout');
    expect(list.failures()).toEqual([{ id, message: 'Timeout' }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(list.step('scene:pulse', 1)?.id).toBe(id);
    expect(list.step('scene:pulse', 1, (entry) => list.allows(entry, 'fast'))?.id).toBe('scene:lasers');
    list.markFailed(id, '  ');
    expect(list.failures()[0].message).toBe('Scene unavailable');
    list.markFailed(id, 'x'.repeat(999));
    expect(list.failures()[0].message).toHaveLength(160);
    list.clearFailure(id);
    list.clearFailure(id);
    expect(changed).toHaveBeenCalledTimes(4);
    expect(list.allows(list.entry(id)!, 'fast')).toBe(true);
    expect(list.failures()).toEqual([]);
  });
});
