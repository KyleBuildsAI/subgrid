import { DECK_IDS, type DeckId } from '../dj/dj-types';
import { SAVE_NOTE_EVENT } from '../app/ratings';
import { formatTime, h, trackNumber } from './dom';
import { icon } from './icons';

export const QUEUE_DRAG = 'application/x-subgrid-track';
export type LoadedTracks = Record<DeckId, number | null>;

interface Rating {
  stars: number;
  note: string;
  saveError?: string;
}

export interface QueueRow {
  id: number;
  title: string;
  artist: string;
  duration: number | null;
  bpm: number | null;
  error: string | null;
  rating?: Rating;
}

export interface QueueHandlers {
  onPlay(id: number): void;
  onLoad?(deck: DeckId, id: number): void;
  onSelect(id: number): void;
  onRemove(id: number): void;
  onRate?(id: number, changes: Partial<Pick<Rating, 'stars' | 'note'>>): void;
  position?(): number;
}

type WheelStep = Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'shiftKey' | 'ctrlKey'> & { wheelDeltaY?: number };

/** A wheel reports three lines or about 100 pixels per notch. Prefer its tick count when available. */
export function queueWheel(event: WheelStep, height: number, current: number, pending: number, limit: number, reduced: boolean) {
  if (event.shiftKey || event.ctrlKey || event.deltaX || !event.deltaY) return null;
  const lines = event.deltaMode === 1;
  const pages = event.deltaMode === 2;
  const ticks = Math.abs(event.wheelDeltaY ?? 0) / 120;
  const steps = Math.abs(event.deltaY) / (pages ? 1 : lines ? 3 : 100);
  const notches = ticks >= 1 && Number.isInteger(ticks) ? ticks : steps >= 1 ? Math.round(steps) : 0;
  const distance = notches ? notches * height : Math.min(steps * height, Math.abs(event.deltaY) * (lines ? 16 : 1));
  const target = (notches ? pending : current) + Math.sign(event.deltaY) * distance;
  return { target: Math.max(0, Math.min(limit, target)), glide: !!notches && !reduced };
}

const GLIDE_MS = 120;

function wireQueueWheel(list: HTMLElement): void {
  let frame = 0;
  let target = 0;
  let lastScroll = 0;
  // Some displays round scrollTop to whole pixels. Keep the fraction for the next small step.
  let remainder = 0;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    remainder = 0;
  };
  list.addEventListener('pointerdown', stop);
  list.addEventListener('keydown', stop);
  list.addEventListener('wheel', (event) => {
    const current = list.scrollTop;
    if (current !== lastScroll) stop();
    const height = list.querySelector<HTMLElement>('.track')?.offsetHeight ?? 0;
    const step = queueWheel(event, height, current + remainder, frame ? target : current,
      list.scrollHeight - list.clientHeight, window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    stop();
    if (!step) return;
    event.preventDefault();
    target = step.target;
    if (!step.glide || target === current) {
      list.scrollTop = target;
      lastScroll = list.scrollTop;
      remainder = target - lastScroll;
      return;
    }
    lastScroll = current;
    const start = performance.now();
    const move = (now: number) => {
      frame = 0;
      // Let a scrollbar drag, a key or the newly playing song take over immediately.
      if (list.scrollTop !== lastScroll) return;
      const progress = Math.max(0, Math.min(1, (now - start) / GLIDE_MS));
      list.scrollTop = current + (target - current) * (1 - (1 - progress) ** 3);
      lastScroll = list.scrollTop;
      if (progress < 1) frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
  }, { passive: false });
}

const NOTE_LIMIT = 500;

class RatingControls {
  private readonly stars = h('div', { class: 'rating-stars' });
  private readonly pencil = h('button', { type: 'button', class: 'rating-pencil', 'aria-label': 'Edit note' }, icon('pencil'));
  readonly el = h('div', { class: 'track-rating', title: '' }, this.stars, this.pencil);
  private readonly buttons: HTMLButtonElement[] = [];
  private rating: Rating = { stars: 0, note: '' };
  private active = false;
  private hovered: number | null = null;
  private editor: { original: string; panel: HTMLElement; field: HTMLInputElement; time: HTMLButtonElement } | null = null;

  constructor(private readonly id: number, private readonly handlers: QueueHandlers) {
    for (let count = 1; count <= 5; count++) {
      const label = count === 1 ? '1 star' : `${count} stars`;
      const button = h('button', { type: 'button', class: 'rating-star', title: label, 'aria-label': label }, icon('star'));
      button.addEventListener('mouseenter', () => this.preview(count));
      button.addEventListener('click', () => {
        this.preview(null);
        handlers.onRate?.(id, { stars: count === this.rating.stars ? 0 : count });
      });
      this.stars.append(button);
      this.buttons.push(button);
    }
    this.stars.addEventListener('mouseleave', () => this.preview(null));
    this.pencil.addEventListener('click', () => this.edit());
    this.el.addEventListener('keydown', (event) => {
      // Let Space press a focused star or pencil without toggling playback.
      if (event.key === ' ') event.stopPropagation();
    });
  }

  private preview(hovered: number | null): void {
    this.hovered = hovered;
    const stars = hovered ?? this.rating.stars;
    this.buttons.forEach((button, index) => button.classList.toggle('is-on', index < stars));
  }

  update(rating: Rating, active: boolean): void {
    // A save can bring back a newer note while the pencil is open. Keep any draft.
    if (this.editor && this.editor.field.value === this.editor.original && rating.note !== this.editor.original) {
      this.editor.original = rating.note;
      this.editor.field.value = rating.note;
    }
    this.rating = rating;
    this.preview(this.hovered);
    this.buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(index + 1 === rating.stars)));
    this.pencil.classList.toggle('is-on', !!rating.note);
    this.pencil.style.color = rating.saveError ? '#ff7a6b' : '';
    this.pencil.title = rating.saveError || rating.note || 'Add note';
    if (this.active !== active && this.editor) {
      const { panel, field, time } = this.editor;
      if (active) panel.append(time);
      else {
        if (document.activeElement === time) field.focus({ preventScroll: true });
        time.remove();
      }
    }
    this.active = active;
  }

  private edit(): void {
    this.preview(null);
    const original = this.rating.note;
    const field = h('input', { type: 'text', class: 'rating-note', maxlength: NOTE_LIMIT, 'aria-label': 'Song note' });
    field.value = original;
    const label = 'Insert playing time';
    const time = h('button', { type: 'button', class: 'rating-time', title: label, 'aria-label': label }, icon('clock'));
    const panel = h('div', { class: 'rating-editor' }, field, this.active && time);
    this.editor = { original, panel, field, time };

    const finish = (save: boolean, returnFocus: boolean) => {
      // Removing a focused input can itself send blur.
      if (this.editor?.field !== field) return;
      const changed = field.value !== this.editor.original;
      window.removeEventListener('beforeunload', saveNote);
      window.removeEventListener(SAVE_NOTE_EVENT, saveNote);
      this.editor = null;
      this.el.replaceChildren(this.stars, this.pencil);
      if (returnFocus) this.pencil.focus({ preventScroll: true });
      if (save && changed) this.handlers.onRate?.(this.id, { note: field.value });
    };
    const saveNote = () => finish(true, false);
    window.addEventListener('beforeunload', saveNote);
    window.addEventListener(SAVE_NOTE_EVENT, saveNote);
    const controls: HTMLElement[] = [field, time];
    for (const control of controls) {
      control.addEventListener('blur', (event) => {
        if (event.relatedTarget !== field && event.relatedTarget !== time) finish(true, false);
      });
      control.addEventListener('keyup', (event) => event.stopPropagation());
      control.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (event.key === 'Escape' || (control === field && event.key === 'Enter')) {
          event.preventDefault();
          finish(event.key === 'Enter', true);
        }
      });
    }
    time.addEventListener('mousedown', (event) => event.preventDefault());
    time.addEventListener('click', () => {
      const stamp = `${formatTime(this.handlers.position?.() ?? 0)} `;
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? start;
      // setRangeText ignores maxlength. Either insert the whole stamp or keep the text intact.
      if (field.value.length - (end - start) + stamp.length <= NOTE_LIMIT) field.setRangeText(stamp, start, end, 'end');
      field.focus({ preventScroll: true });
    });
    this.el.replaceChildren(panel);
    field.focus({ preventScroll: true });
  }
}

class TrackView {
  private readonly number = h('div', { class: 'track-num' });
  private readonly text = h('div', { class: 'track-text' });
  private readonly side = h('div', { class: 'track-side' });
  readonly el = h('div', null, this.number, this.text, this.side);
  private controls?: RatingControls;
  private loads?: HTMLElement;
  private previous?: QueueRow;

  constructor(private readonly id: number, private readonly handlers: QueueHandlers) {
    // Keep clicks visible to the menus' outside-click listener, even when the pencil swaps in the field.
    const onControl = (event: Event) => (this.controls && event.composedPath().includes(this.controls.el))
      || (this.loads && event.composedPath().includes(this.loads));
    this.el.addEventListener('dragstart', (event) => {
      if (!this.loads || !event.dataTransfer || onControl(event)) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(QUEUE_DRAG, String(id));
      event.dataTransfer.effectAllowed = 'copy';
    });
    this.el.addEventListener('click', (event) => {
      // The second click must not restart playback or confirm a live deck replacement.
      if (event.detail > 1 || onControl(event)) return;
      if (event.shiftKey) handlers.onSelect(id);
      else handlers.onPlay(id);
    });
    this.el.addEventListener('auxclick', (event) => {
      if (event.button === 1 && !onControl(event)) handlers.onRemove(id);
    });
  }

  private updateLoads(loaded?: LoadedTracks): void {
    if (!loaded) {
      if (this.loads) {
        this.el.draggable = false;
        this.loads.remove();
        this.loads = undefined;
      }
      return;
    }
    if (!this.loads) {
      this.el.draggable = true;
      this.loads = h('div', { class: 'track-loads' });
      for (const deck of DECK_IDS) {
        const letter = deck.toUpperCase();
        const label = 'Load on deck ' + letter;
        const button = h('button', { type: 'button', class: 'track-load', 'data-deck': deck, title: label, 'aria-label': label }, letter);
        button.addEventListener('click', (event) => {
          // A double-click is a single request, never a live-deck confirmation.
          if (event.detail > 1) return;
          this.handlers.onLoad?.(deck, this.id);
        });
        this.loads.append(button);
      }
      this.el.append(this.loads);
    }
    const buttons = this.loads.children;
    DECK_IDS.forEach((deck, index) => {
      const button = buttons[index];
      const on = loaded[deck] === this.id;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  update(row: QueueRow, index: number, active: boolean, selected: boolean, loaded?: LoadedTracks): void {
    this.updateLoads(loaded);
    const classes = `track${active ? ' is-active' : ''}${selected ? ' is-selected' : ''}${row.error ? ' is-error' : ''}`;
    if (this.el.className !== classes) this.el.className = classes;
    const hint = loaded ? 'Click to load the other deck' : 'Click to play';
    const title = row.error ?? `${row.title}${row.artist ? ` - ${row.artist}` : ''}\n${hint} · Shift-click to select`;
    if (this.el.title !== title) this.el.title = title;
    const number = trackNumber(index + 1);
    if (this.number.textContent !== number) this.number.textContent = number;
    // Keep the actual click targets and expensive text layout for unchanged rows.
    const last = this.previous;
    if (!last || row.title !== last.title || row.artist !== last.artist || row.error !== last.error) {
      this.text.replaceChildren(h('div', { class: 'track-title' }, row.title));
      const detail = row.error ?? row.artist;
      if (detail) this.text.append(h('div', { class: 'track-artist' }, detail));
    }
    if (!last || row.duration !== last.duration || row.bpm !== last.bpm) {
      this.side.replaceChildren(row.duration ? formatTime(row.duration) : '--:--', h('b', null, row.bpm ? `${row.bpm.toFixed(row.bpm % 1 ? 1 : 0)} BPM` : ''));
    }
    this.previous = row;
    if (row.rating) this.updateRating(row.rating, active);
    else if (this.controls) {
      this.controls.el.remove();
      this.controls = undefined;
    }
  }

  updateRating(rating: Rating, active: boolean): void {
    if (!this.controls) {
      this.controls = new RatingControls(this.id, this.handlers);
      this.el.append(this.controls.el);
    }
    this.controls.update(rating, active);
  }
}

export class QueueView {
  private readonly tracks = new Map<number, TrackView>();
  private activeId: number | null = null;

  constructor(
    private readonly list: HTMLElement,
    private readonly count: HTMLElement,
    private readonly handlers: QueueHandlers,
  ) {
    wireQueueWheel(list);
  }

  updateRating(id: number, rating: Rating): void {
    this.tracks.get(id)?.updateRating(rating, id === this.activeId);
  }

  render(rows: QueueRow[], activeId: number | null, selectedId: number | null, loaded?: LoadedTracks): void {
    const total = rows.reduce((sum, row) => sum + (row.duration ?? 0), 0);
    this.count.textContent = rows.length ? `${rows.length} TRACKS · ${formatTime(total)}` : '';
    const scroll = this.list.scrollTop;
    const focused = document.activeElement;
    const editingNote = this.list.contains(focused) && focused?.classList.contains('rating-note');
    const follow = activeId !== null && activeId !== this.activeId && !editingNote;
    this.activeId = activeId;
    const ids = new Set(rows.map((row) => row.id));
    for (const [id, view] of this.tracks) {
      if (!ids.has(id)) {
        this.tracks.delete(id);
        view.el.remove();
      }
    }
    if (!this.tracks.size) this.list.replaceChildren();
    if (rows.length === 0) {
      this.list.append(
        h(
          'div',
          { class: 'queue-empty' },
          h('strong', null, 'NO TRACKS'),
          'Drag audio files or folders onto the window, or use ADD. MP3, WAV, FLAC, OGG, OPUS, M4A.',
        ),
      );
      return;
    }
    // Move siblings around the focused row. Detaching that row would commit the note and lose the caret.
    let next: HTMLElement | null = null;
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      let view = this.tracks.get(row.id);
      if (!view) {
        view = new TrackView(row.id, this.handlers);
        this.tracks.set(row.id, view);
        this.list.insertBefore(view.el, next);
      } else if (view.el.nextSibling !== next && !view.el.contains(focused)) {
        this.list.insertBefore(view.el, next);
      }
      view.update(row, index, row.id === activeId, row.id === selectedId, loaded);
      next = view.el;
    }
    this.list.scrollTop = scroll;
    if (follow) this.tracks.get(activeId)?.el.scrollIntoView({ block: 'nearest' });
  }
}
