import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hud, wireOutputBar } from '../src/ui/hud';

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

it('keeps the output bar asleep until movement and resets its two-second timer', () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    const shell = new Part();
    wireOutputBar(shell as unknown as HTMLElement);
    expect(shell.classes.has('is-awake')).toBe(false);
    window.dispatchEvent(new Event('mousemove'));
    expect(shell.classes.has('is-awake')).toBe(true);
    vi.advanceTimersByTime(1500);
    window.dispatchEvent(new Event('mousemove'));
    vi.advanceTimersByTime(1999);
    expect(shell.classes.has('is-awake')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shell.classes.has('is-awake')).toBe(false);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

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
    const seen = ['scene:turbojet', 'scene:grid', 'scene:lightspeed', 'scene:stardust'].map((id) => {
      hud.setVisual(id);
      return lit();
    });
    expect(seen).toEqual([[1], [2], [3], [4]]);
    hud.setVisual('scene:stardust');
    expect(lit()).toEqual([4]);
    hud.setVisual('scene:lightspeed', null, -1);
    expect(lit()).toEqual([3]);
    for (let i = 0; i < 4; i++) hud.setVisual('scene:test-' + i, null, -1);
    expect(lit()).toEqual([8]);
    hud.setVisual('scene:waterfall');
    expect(lit()).toEqual([0]);
    const follower = new Hud({ chip: false });
    hud.setVisual('scene:daybreak');
    follower.lightDot(hud.litDot);
    const other = (follower.el as unknown as Part).find('scene-dots');
    expect(other?.children.flatMap((dot, index) => (dot.classes.has('is-on') ? [index] : []))).toEqual(lit());
  });
});
