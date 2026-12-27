import type { PersistedState } from '../app/state';
import { h } from './dom';
import { icon } from './icons';

type Settings = Pick<PersistedState, 'rateSongs' | 'artistNames' | 'infoOnStage' | 'infoInOutput'>;

function setting(label: string, explanation: string, description: string): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: 'setting', role: 'switch', 'aria-label': label, 'aria-describedby': description },
    h('span', { class: 'setting-label' }, label),
    h('span', { class: 'menu-note', id: description }, explanation),
    h('i', { class: 'setting-switch', 'aria-hidden': 'true' }),
  );
}

export class SettingsMenu {
  readonly button = h('button', { type: 'button', class: 'pill gear', title: 'Settings', 'aria-label': 'Settings', 'aria-controls': 'settings' }, icon('gear'));
  private readonly switches = {
    rateSongs: setting('RATE SONGS', 'Save stars and notes in a Markdown file.', 'rate-info'),
    artistNames: setting('ARTIST NAMES', 'Show artists in the queue and on screen.', 'artist-info'),
    infoOnStage: setting('INFO ON STAGE', 'Show song, bar and dots on the full-screen stage.', 'stage-info'),
    infoInOutput: setting('INFO IN OUTPUT', 'Show song, bar and dots in the output window.', 'output-info'),
  };
  readonly panel = h('div', { class: 'menu-panel settings-panel', id: 'settings' },
    h('div', { class: 'menu-title' }, 'SETTINGS'), ...Object.values(this.switches));
  private readonly extra = h('div');
  readonly updateButton: HTMLButtonElement | null;
  private readonly version = h('span', { class: 'settings-version' });

  constructor(isDesktop: boolean) {
    this.panel.append(this.extra);
    this.updateButton = isDesktop ? h('button', { class: 'pill update', type: 'button' }, 'Check for updates') : null;
    if (this.updateButton) {
      this.panel.append(h('div', { class: 'settings-updates' }, h('div', { class: 'menu-title has-action' }, 'UPDATES', this.version), this.updateButton));
    }
  }

  setExtra(section: HTMLElement | null): void {
    this.extra.replaceChildren(...(section ? [section] : []));
  }

  bind(settings: Settings, change: (name: keyof Settings, on: boolean) => void): void {
    this.set(settings);
    for (const name of Object.keys(this.switches) as (keyof Settings)[]) {
      const button = this.switches[name];
      button.addEventListener('click', () => {
        const on = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(on));
        change(name, on);
      });
    }
  }

  set(settings: Settings): void {
    for (const name of Object.keys(this.switches) as (keyof Settings)[]) {
      this.switches[name].setAttribute('aria-checked', String(settings[name]));
    }
  }

  setVersion(version: string): void {
    this.version.textContent = 'SUBGRID ' + version;
  }

  setWaiting(waiting: boolean): void {
    this.button.classList.toggle('is-on', waiting);
    this.button.title = waiting ? 'Settings (update available)' : 'Settings';
  }
}

/** The operator and the lab share the top bar. A click inside a panel belongs to its controls. */
export function wireMenus(menus: [HTMLElement, HTMLButtonElement][]): (open: HTMLElement | null) => void {
  const show = (open: HTMLElement | null) => {
    for (const [menu, button] of menus) {
      menu.classList.toggle('is-open', menu === open);
      button.setAttribute('aria-expanded', String(menu === open));
    }
  };
  show(null);
  for (const [menu, button] of menus) {
    button.addEventListener('click', () => show(menu.classList.contains('is-open') ? null : menu));
    button.addEventListener('keydown', (event) => {
      if (event.key === ' ') event.stopPropagation();
    });
  }
  document.addEventListener('click', (event) => {
    if (menus.some(([menu]) => menu.classList.contains('is-open') && !menu.contains(event.target as Node))) show(null);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const open = menus.find(([menu]) => menu.classList.contains('is-open'));
    if (!open) return;
    event.preventDefault();
    event.stopPropagation();
    show(null);
    open[1].focus();
  });
  return show;
}
