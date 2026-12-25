import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHOW_SETTINGS, type ShowSettings } from '../src/app/visual';
import { Knob } from '../src/ui/knob';
import { VisualsMenu } from '../src/ui/visuals-menu';

/** Just the parts of a control needed to test real click and key listeners without a window. */
class Control extends EventTarget {
  readonly attributes = new Map<string, string>();
  readonly classList = { add: vi.fn(), toggle: vi.fn() };
  textContent = '';
  append = vi.fn();
  replaceChildren = vi.fn();

  appendChild(child: Control | string): void {
    if (typeof child === 'string') this.textContent += child;
  }

  setAttribute(key: string, value: string): void {
    this.attributes.set(key, value);
  }
}

describe('visual controls', () => {
  let elements: Control[];
  beforeEach(() => {
    elements = [];
    const create = () => {
      const element = new Control();
      elements.push(element);
      return element;
    };
    vi.stubGlobal('document', { createElement: create, createElementNS: create, createTextNode: (text: string) => text });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lights the two AUTO choices from the show and only changes the clicked setting', () => {
    let settings = { ...DEFAULT_SHOW_SETTINGS };
    const changes: Partial<ShowSettings>[] = [];
    const onChange = vi.fn();
    const menu = new VisualsMenu(document.createElement('div'), {
      isDesktop: false,
      onChange,
      onShowChange: (patch) => {
        changes.push(patch);
        settings = { ...settings, ...patch };
        menu.setShow(settings);
      },
      onChooseFolder: vi.fn(),
      onResetFolder: vi.fn(),
    });
    const control = (text: string) => {
      const el = elements.find((item) => item.textContent === text);
      if (!el) throw new Error(`Missing control: ${text}`);
      return el;
    };
    expect(control('Flow').attributes.get('aria-pressed')).toBe('true');
    expect(control('All').attributes.get('aria-pressed')).toBe('true');
    expect(changes).toEqual([]);
    control('Wild').dispatchEvent(new Event('click'));
    control('3D scenes').dispatchEvent(new Event('click'));
    expect(changes).toEqual([{ pace: 'wild' }, { mix: 'scenes' }]);
    expect(control('Flow').attributes.get('aria-pressed')).toBe('false');
    expect(control('Wild').attributes.get('aria-pressed')).toBe('true');
    expect(control('3D scenes').attributes.get('aria-pressed')).toBe('true');
    expect(elements.some((el) => el.textContent === 'Changes about every 6 seconds, and on every drop.')).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lets either horizontal arrow reach the show and keeps vertical adjustment and reset', () => {
    const onInput = vi.fn();
    const knob = new Knob({ label: 'Trim', value: 0.5, defaultValue: 0.5, format: String, onInput });
    const press = (key: string, shiftKey = false) => knob.el.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, shiftKey }));
    expect(press('ArrowLeft')).toBe(true);
    expect(press('ArrowRight', true)).toBe(true);
    expect(onInput).not.toHaveBeenCalled();
    expect(press('ArrowUp')).toBe(false);
    expect(knob.current).toBeCloseTo(0.525);
    expect(press('ArrowDown', true)).toBe(false);
    expect(knob.current).toBeCloseTo(0.52);
    expect(press('Home')).toBe(false);
    expect(knob.current).toBe(0.5);
    expect(press('Delete')).toBe(false);
  });
});
