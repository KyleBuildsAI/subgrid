import { pillButton, pillWell, roundButton, setPressed } from '../../ui/controls';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { finishHold, watchHold } from './holds';

export function action(label: string, title: string, run: () => void): HTMLButtonElement {
  const button = pillButton(label, title);
  button.addEventListener('click', run);
  return button;
}

function directPress(event: MouseEvent): boolean {
  return 'pointerType' in event && (event.pointerType === 'touch' || event.pointerType === 'pen');
}

// A second finger may never send a click. Mouse and keyboard keep native activation.
export function press(button: HTMLButtonElement, run: () => void): void {
  let pressed = false;
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pressed = directPress(event) && !button.disabled;
    if (pressed) run();
  });
  button.addEventListener('click', (event) => {
    // A compatibility click can lack pointerType. Keyboard clicks have no click count.
    const duplicate = directPress(event) || (pressed && event.detail > 0);
    pressed = false;
    if (!duplicate) run();
  });
}

export function light(button: HTMLButtonElement, on: boolean): void {
  if (button.getAttribute('aria-pressed') !== String(on)) setPressed(button, on);
}

/** The same transport cap carries either the flag or the printed name of its action. */
export function roundLegend(label: string, title: string): HTMLButtonElement {
  const button = roundButton('cue', title);
  button.classList.add('dj-round');
  button.replaceChild(h('span', null, label), button.lastElementChild!);
  return button;
}

/** Keep the native list and its keyboard commands inside the deck's recessed well. */
export function choice(title: string, labels: readonly string[], selected: number, choose: (index: number) => void): HTMLSelectElement {
  const select = h('select', { title, 'aria-label': title }, ...labels.map((label) => h('option', null, label)));
  select.selectedIndex = selected;
  select.addEventListener('keydown', (event) => event.stopPropagation());
  select.addEventListener('change', () => choose(select.selectedIndex));
  return select;
}

export function well(select: HTMLSelectElement): HTMLElement {
  return pillWell('div', 'dj-choice', select, icon('caret'));
}

/** Both the cue and a set pad play for the length of a press. A second finger
 * on a different button may take focus while the first one is still down. */
export function hold(button: HTMLButtonElement, down: () => void, up: () => void, clear?: () => void): void {
  let pointer: number | null = null;
  let key = '';
  const release = () => {
    if (!finishHold(button)) return;
    const captured = pointer;
    pointer = null;
    key = '';
    if (captured !== null && button.hasPointerCapture(captured)) button.releasePointerCapture(captured);
    up();
  };
  const begin = () => {
    watchHold(button, release);
    down();
  };
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || key || pointer !== null) return;
    if (clear && event.shiftKey) return clear();
    pointer = event.pointerId;
    button.setPointerCapture(pointer);
    begin();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    button.addEventListener(type, (event) => {
      if (pointer === event.pointerId) release();
    });
  }
  const handles = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter' || (clear && event.key === 'Delete');
  button.addEventListener('keydown', (event) => {
    if (!handles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key || pointer !== null || event.repeat) return;
    if (clear && (event.shiftKey || event.key === 'Delete')) return clear();
    key = event.key;
    begin();
  });
  button.addEventListener('keyup', (event) => {
    if (!handles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === event.key) release();
  });
  button.addEventListener('blur', () => {
    if (key) release();
  });
  // Assistive technology can send a click with no preceding pointer or key event.
  button.addEventListener('click', (event) => {
    if (directPress(event) || event.detail || key || pointer !== null) return;
    if (clear && event.shiftKey) return clear();
    down();
    up();
  });
  if (clear) button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    // A long touch previews the cue. Some screens also send a context menu for that hold.
    if (event instanceof PointerEvent && event.pointerType === 'touch') return;
    release();
    clear();
  });
}
