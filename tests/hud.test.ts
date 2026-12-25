import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hud } from '../src/ui/hud';

/** The few element parts the overlay touches. */
class Part {
  className = '';
  textContent = '';
  hidden = false;
  readonly children: Part[] = [];
  readonly classes = new Set<string>();
  readonly classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name), toggle: vi.fn() };
  setAttribute = vi.fn();
  appendChild(child: Part): void { this.children.push(child); }
  /** Icons are cloned from a template. */
  get content(): { firstElementChild: Part } { return { firstElementChild: new Part() }; }
  find(name: string): Part | null {
    if (this.className === name) return this;
    for (const child of this.children) {
      const hit = child instanceof Part ? child.find(name) : null;
      if (hit) return hit;
    }
    return null;
  }
}

describe('the LED row', () => {
  beforeEach(() => {
    const create = () => new Part();
    vi.stubGlobal('document', { createElement: create, createElementNS: create, createTextNode: (text: string) => text });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('moves one light per change in either direction, whatever kind of visual shows', () => {
    const hud = new Hud({ chip: false });
    const row = (hud.el as unknown as Part).find('scene-dots');
    const lit = () => row?.children.flatMap((dot, index) => (dot.classes.has('is-on') ? [index] : []));
    hud.setVisual('scene:chrome');
    expect(lit()).toEqual([0]);
    const seen = ['lib:a', 'scene:grid', 'builtin:ink-storm', 'lib:b'].map((id) => {
      hud.setVisual(id);
      return lit();
    });
    expect(seen).toEqual([[1], [2], [3], [4]]);
    hud.setVisual('lib:b');
    expect(lit()).toEqual([4]);
    hud.setVisual('builtin:ink-storm', null, -1);
    expect(lit()).toEqual([3]);
    for (let i = 0; i < 4; i++) hud.setVisual('lib:' + i, null, -1);
    expect(lit()).toEqual([8]);
    hud.setVisual('lib:again');
    expect(lit()).toEqual([0]);
    const follower = new Hud({ chip: false });
    hud.setVisual('lib:next');
    follower.lightDot(hud.litDot);
    const other = (follower.el as unknown as Part).find('scene-dots');
    expect(other?.children.flatMap((dot, index) => (dot.classes.has('is-on') ? [index] : []))).toEqual(lit());
  });
});
