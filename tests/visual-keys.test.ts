import { describe, expect, it, vi } from 'vitest';
import { SCENE_COUNT, sceneShortcut, sceneSlot } from '../src/app/scene-order';
import { DEFAULT_SHOW_SETTINGS } from '../src/app/visual';
import { runShowKey, ShowKeys } from '../src/app/visual-keys';
import { NATIVE_SCENES } from '../src/viz/scene-info';

function key(key: string, timeStamp = 0, repeat = false, target: object | null = null) {
  return { key, timeStamp, repeat, target, shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
}

describe('the shared show shortcuts', () => {
  it('cycles every scene by bracket and reaches the first nine directly', () => {
    const ids = NATIVE_SCENES.map((scene) => 'scene:' + scene.slug);
    expect(SCENE_COUNT).toBe(ids.length);
    for (const [index, id] of ids.entries()) {
      expect(sceneSlot(id)).toBe(index);
      if (index < 9) expect(sceneShortcut(String(index + 1), ids[13])).toBe(id);
      expect(sceneShortcut(']', id)).toBe(ids[(index + 1) % ids.length]);
      expect(sceneShortcut('[', id)).toBe(ids[(index + ids.length - 1) % ids.length]);
    }
    expect(sceneSlot('missing')).toBe(0);
    expect(sceneShortcut('9', ids[0])).toBe('scene:city');
    expect(sceneShortcut('0', ids[1])).toBeNull();
    const broken = (id: string) => id === ids[1] || id === ids[2];
    expect(sceneShortcut(']', ids[0], broken)).toBe(ids[3]);
    expect(sceneShortcut('[', ids[3], broken)).toBe(ids[0]);
    expect(sceneShortcut(']', ids[0], () => true)).toBeNull();
    expect(sceneShortcut('2', ids[0], broken)).toBe(ids[1]);
    expect(sceneShortcut('ArrowLeft', ids[1])).toBeNull();
  });

  it('gives buttons, knobs and empty searches the same arrows as the stage', () => {
    const send = vi.fn();
    const keys = new ShowKeys(send);
    const input = (search: boolean, value: string) => ({ tagName: 'INPUT', value, classList: { contains: () => search } });
    for (const target of [null, { tagName: 'BUTTON' }, { tagName: 'DIV', role: 'slider' }, input(true, '')]) {
      const event = key('ArrowRight', 1, false, target);
      expect(keys.handle(event, true)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
    }
    for (const target of [input(true, ' '), input(false, ''), input(false, '10'), { tagName: 'TEXTAREA' }, { isContentEditable: true }]) {
      const event = key('ArrowLeft', 1, false, target);
      expect(keys.handle(event, true)).toBe(false);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('limits repeat to five per second without delaying a separate press', () => {
    const send = vi.fn();
    const keys = new ShowKeys(send);
    for (let ms = 0; ms < 1000; ms += 10) expect(keys.handle(key('ArrowRight', ms, ms > 0))).toBe(true);
    expect(send).toHaveBeenCalledTimes(5);
    keys.handle(key('ArrowRight', 990));
    keys.handle(key('ArrowLeft', 995));
    expect(send).toHaveBeenCalledTimes(7);
  });

  it('routes keys from either window and leaves Shift seeks out of the history', () => {
    const show = { next: vi.fn(), back: vi.fn(), settings: DEFAULT_SHOW_SETTINGS, setSettings: vi.fn() };
    const seek = vi.fn();
    const play = vi.fn();
    const keys = new ShowKeys((name, shift) => runShowKey(name, shift, show, seek, play));
    for (const name of ['ArrowLeft', 'ArrowRight', 'A', 'l', ' ']) keys.handle(key(name));
    for (const name of ['ArrowLeft', 'ArrowRight']) keys.handle(Object.assign(key(name), { shiftKey: true }));
    expect(keys.handle(key('ArrowUp'))).toBe(false);
    expect(keys.handle(key('a'), true)).toBe(false);
    expect(keys.handle(Object.assign(key('ArrowRight'), { altKey: true }))).toBe(false);
    expect(show.back).toHaveBeenCalledTimes(1);
    expect(show.next).toHaveBeenCalledTimes(1);
    expect(show.setSettings.mock.calls).toEqual([[{ auto: false }], [{ locked: true }]]);
    expect(seek.mock.calls).toEqual([[-5], [5]]);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
