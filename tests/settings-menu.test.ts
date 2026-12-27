import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SettingsMenu, wireMenus } from '../src/ui/settings-menu';

class Part extends EventTarget {
  className = '';
  textContent = '';
  title = '';
  readonly children: Part[] = [];
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, on: boolean) => on ? this.classes.add(name) : this.classes.delete(name),
  };
  get content() { return { firstElementChild: new Part() }; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name); }
  appendChild(child: Part) { this.children.push(child); }
  append(...children: Part[]) { this.children.push(...children); }
  replaceChildren(...children: Part[]) { this.children.splice(0, this.children.length, ...children); }
  click() { this.dispatchEvent(new Event('click')); }
  focus = vi.fn();
  contains(target: Part): boolean { return this === target || this.children.some((child) => child.contains(target)); }
  all(): Part[] { return [this, ...this.children.flatMap((child) => child.all())]; }
}

beforeEach(() => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    createElement: () => new Part(),
    createTextNode: (text: string) => Object.assign(new Part(), { textContent: text }),
  }));
});
afterEach(() => vi.unstubAllGlobals());

it('uses native switch buttons, mirrors their values, and omits the updates section without a shell', () => {
  const settings = new SettingsMenu(false);
  const change = vi.fn();
  settings.bind({ rateSongs: false, artistNames: true, infoOnStage: true, infoInOutput: false }, change);
  const parts = (settings.panel as unknown as Part).all();
  const switches = parts.filter((part) => part.getAttribute('role') === 'switch');
  expect(settings.button.getAttribute('aria-label')).toBe('Settings');
  expect(switches.map((part) => part.getAttribute('aria-checked'))).toEqual(['false', 'true', 'true', 'false']);
  switches.forEach((part) => part.click());
  expect(switches.map((part) => part.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'true']);
  expect(change.mock.calls).toEqual([['rateSongs', true], ['artistNames', false], ['infoOnStage', false], ['infoInOutput', true]]);
  expect(parts.some((part) => part.textContent === 'UPDATES')).toBe(false);
  expect(settings.updateButton).toBeNull();
});

it('shows the installed version and keeps Settings open for updates, with only one top menu open', () => {
  const settings = new SettingsMenu(true);
  settings.setVersion('2.3');
  settings.setWaiting(true);
  expect(settings.button.classList.contains('is-on')).toBe(true);
  expect(settings.button.title).toMatch(/update/i);
  expect((settings.panel as unknown as Part).all().some((part) => part.textContent === 'SUBGRID 2.3')).toBe(true);
  settings.setWaiting(false);
  expect(settings.button.classList.contains('is-on')).toBe(false);
  const menu = new Part();
  menu.append(settings.button as unknown as Part, settings.panel as unknown as Part);
  const other = new Part();
  const button = new Part();
  other.append(button);
  wireMenus([[menu as unknown as HTMLElement, settings.button], [other as unknown as HTMLElement, button as unknown as HTMLButtonElement]]);
  settings.button.click();
  const click = new Event('click');
  Object.defineProperty(click, 'target', { value: settings.updateButton });
  document.dispatchEvent(click);
  expect(menu.classes.has('is-open')).toBe(true);
  button.click();
  expect(menu.classes.has('is-open')).toBe(false);
  expect(other.classes.has('is-open')).toBe(true);
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  expect(button.focus).toHaveBeenCalled();
  expect(other.classes.has('is-open')).toBe(false);
  settings.button.click();
  document.dispatchEvent(new Event('click'));
  expect(menu.classes.has('is-open')).toBe(false);
});

it.each([true, false])('inserts, replaces and removes the deck before updates (desktop %s)', (desktop) => {
  const settings = new SettingsMenu(desktop);
  const first = document.createElement('section');
  const second = document.createElement('section');
  const order = () => (settings.panel as unknown as Part).all() as unknown as HTMLElement[];
  settings.setExtra(first);
  expect(order()).toContain(first);
  if (settings.updateButton) expect(order().indexOf(first)).toBeLessThan(order().indexOf(settings.updateButton));
  settings.setExtra(second);
  expect(order()).not.toContain(first);
  expect(order()).toContain(second);
  settings.setExtra(null);
  expect(order()).not.toContain(second);
});
