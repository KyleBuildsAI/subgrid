import type { DjDeck, Touch } from '../dj-types';

// The wheel and strip move one platter. Only the last hand releases it.
const hands = new WeakMap<DjDeck, Record<Touch, number>>();

export function holdScratch(deck: DjDeck, touch: Touch = 'ring'): () => void {
  const counts = hands.get(deck) ?? { ring: 0, lip: 0 };
  hands.set(deck, counts);
  if (!counts.ring && (touch === 'ring' || !counts.lip)) deck.scratchStart(touch);
  counts[touch]++;
  return () => {
    counts[touch]--;
    if (!counts.ring && !counts.lip) {
      hands.delete(deck);
      deck.scratchEnd();
    } else if (touch === 'ring' && !counts.ring) {
      deck.scratchEnd();
      deck.scratchStart('lip');
    }
  };
}

export function moveScratch(deck: DjDeck, touch: Touch, seconds: number, elapsed?: number): void {
  if (touch === 'lip' && hands.get(deck)?.ring) return;
  deck.scratchBy(seconds, elapsed);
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
