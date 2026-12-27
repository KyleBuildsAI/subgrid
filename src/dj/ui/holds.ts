import type { DjDeck } from '../dj-types';

// The wheel and strip move one platter. Only the last hand releases it.
const hands = new WeakMap<DjDeck, number>();

export function holdScratch(deck: DjDeck): () => void {
  const count = hands.get(deck) ?? 0;
  if (!count) deck.scratchStart();
  hands.set(deck, count + 1);
  return () => {
    const remaining = (hands.get(deck) ?? 1) - 1;
    if (remaining) hands.set(deck, remaining);
    else {
      hands.delete(deck);
      deck.scratchEnd();
    }
  };
}

// A detached capture target can lose its pointer without receiving lostpointercapture.
// Watch the document only while someone has a hand on a control.
const active = new Map<HTMLElement, () => void>();
let observer: MutationObserver | undefined;

export function watchHold(control: HTMLElement, release: () => void): void {
  if (!active.size) {
    observer = new MutationObserver(() => {
      for (const [element, end] of active) {
        if (!element.isConnected) end();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }
  active.set(control, release);
  window.addEventListener('blur', release);
}

export function finishHold(control: HTMLElement): boolean {
  const release = active.get(control);
  if (!release) return false;
  active.delete(control);
  window.removeEventListener('blur', release);
  if (!active.size) observer?.disconnect();
  return true;
}

export function releaseHolds(panel: HTMLElement): void {
  for (const [control, release] of active) {
    if (panel.contains(control)) release();
  }
}
