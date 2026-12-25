import type { Show } from './show';

/** The shortcuts shared by the operator and the clean output. */
export type ShowKey = 'ArrowLeft' | 'ArrowRight' | 'a' | 'l' | ' ';

// Milliseconds between repeat events. Separate taps still act immediately.
const REPEAT_MS = 200;
// Track seconds per shifted arrow.
const SEEK_SECONDS = 5;

/** The list search gives arrows back only when its caret has nowhere to go. */
export function keepsArrow(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (target.tagName === 'INPUT') {
    const field = target as HTMLInputElement;
    return !field.classList.contains('pp-input') || field.value !== '';
  }
  return target.tagName === 'TEXTAREA' || !!target.isContentEditable;
}

/** Consume recognised keys even when a held key was too early to step again. */
export class ShowKeys {
  private lastArrow = -Infinity;

  constructor(private readonly send: (key: ShowKey, shift: boolean) => void) {}

  handle(event: KeyboardEvent, arrowsOnly = false): boolean {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return false;
    const key = event.key;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (keepsArrow(event.target as HTMLElement | null)) return false;
      event.preventDefault();
      if (!event.repeat || event.timeStamp - this.lastArrow >= REPEAT_MS) {
        this.lastArrow = event.timeStamp;
        this.send(key, event.shiftKey);
      }
      return true;
    }
    const letter = key.toLowerCase();
    if (arrowsOnly || (letter !== 'a' && letter !== 'l' && letter !== ' ')) return false;
    event.preventDefault();
    if (!event.repeat) this.send(letter, false);
    return true;
  }
}

/** Run both windows' requests against the same transport and history. */
export function runShowKey(key: ShowKey, shift: boolean, show: Pick<Show, 'back' | 'next' | 'setSettings' | 'settings'>, seek: (delta: number) => void, play: () => void): void {
  switch (key) {
    case 'a': show.setSettings({ auto: !show.settings.auto }); break;
    case 'l': show.setSettings({ locked: !show.settings.locked }); break;
    case ' ': play(); break;
    case 'ArrowLeft':
    case 'ArrowRight':
      if (shift) seek(key === 'ArrowLeft' ? -SEEK_SECONDS : SEEK_SECONDS);
      else if (key === 'ArrowLeft') show.back();
      else show.next();
      break;
  }
}
