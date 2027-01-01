import { afterEach, describe, expect, it, vi } from 'vitest';
import { sceneModel } from '../src/viz/scene-model';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('on-demand model preparation', () => {
  it('does nothing on import and only advances the selected generator in short tasks', async () => {
    const tasks: (() => void)[] = [];
    vi.stubGlobal('scheduler', { postTask: (fn: () => void) => tasks.push(fn) });
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    const work: number[] = [];
    const model = sceneModel(function* () {
      for (let i = 0; i < 5; i++) {
        work.push(i);
        time += 2;
        yield;
      }
      return { done: true };
    });
    expect(tasks).toHaveLength(0);
    const request = model.prepare();
    expect(model.prepare()).toBe(request);
    expect(work).toEqual([]);
    tasks.shift()!();
    expect(work).toEqual([0, 1]);
    tasks.shift()!();
    expect(work).toEqual([0, 1, 2, 3]);
    tasks.shift()!();
    await request;
    const saved = model.get();
    expect(saved).toEqual({ done: true });
    await model.prepare();
    expect(model.get()).toBe(saved);
    expect(work).toEqual([0, 1, 2, 3, 4]);
    expect(tasks).toHaveLength(0);
  });

  it('lets the synchronous inspector finish the same work between slices', async () => {
    const tasks: (() => void)[] = [];
    vi.stubGlobal('scheduler', { postTask: (fn: () => void) => tasks.push(fn) });
    let count = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => 4 * count);
    const model = sceneModel(function* () {
      count++;
      yield;
      return { count: ++count };
    });
    const request = model.prepare();
    tasks.shift()!();
    expect(count).toBe(1);
    expect(model.get().count).toBe(2);
    tasks.shift()!();
    await request;
    expect(count).toBe(2);
  });

  it('can retry after a failed slice without the priority scheduler', async () => {
    vi.stubGlobal('scheduler', undefined);
    let attempt = 0;
    const model = sceneModel(function* () {
      yield;
      if (++attempt === 1) throw Error('model failed');
      return { ok: true };
    });
    await expect(model.prepare()).rejects.toThrow('model failed');
    await model.prepare();
    expect(model.get().ok).toBe(true);
  });

  it('leaves the two trial builders dormant on import', async () => {
    const start = vi.fn();
    vi.stubGlobal('requestIdleCallback', start);
    vi.stubGlobal('scheduler', { postTask: start });
    const { onDemand } = await import('../src/viz/scene-list');
    expect(start).not.toHaveBeenCalled();
    expect(onDemand(77)).toBeTypeOf('function');
    expect(onDemand(94)).toBeTypeOf('function');
    expect(onDemand(0)).toBeUndefined();
  });
});
