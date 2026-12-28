import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackNames, type UpdateStatus } from '../src/app/platform';
import { wireUpdateButton } from '../src/ui/update-button';
import { QueueView, type QueueRow } from '../src/ui/queue';

// Node has events but no document. Detaching a field must blur it, as it does in the player.
class Part extends EventTarget {
  className = '';
  title = '';
  style = { color: '' };
  value = '';
  selectionStart = 0;
  selectionEnd = 0;
  scrollTop = 0;
  parent: Part | null = null;
  children: Part[] = [];
  attributes = new Map<string, string>();
  classList = {
    contains: (name: string) => this.className.split(' ').includes(name),
    toggle: (name: string, on: boolean) => {
      const names = new Set(this.className.split(' '));
      if (on) names.add(name);
      else names.delete(name);
      this.className = [...names].join(' ');
    },
  };
  get content() { return { firstElementChild: new Part() }; }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  appendChild(child: Part) { this.append(child); }
  append(...children: (Part | string)[]) { for (const child of children) this.insertBefore(typeof child === 'string' ? new Part() : child, null); }
  insertBefore(child: Part, next: Part | null) {
    child.remove();
    child.parent = this;
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
  }
  get nextSibling(): Part | null { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
  remove() {
    if (!this.parent) return;
    if (this.contains(focused)) focused?.blur();
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  replaceChildren(...children: (Part | string)[]) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
    this.scrollTop = 0;
  }
  contains(target: Part | null): boolean { return this === target || this.children.some((child) => child.contains(target)); }
  find(name: string): Part[] {
    return [...(this.className.split(' ').includes(name) ? [this] : []), ...this.children.flatMap((child) => child.find(name))];
  }
  focus() { focused = this; }
  blur() { focused = null; this.dispatchEvent(new Event('blur')); }
  setRangeText(text: string) {
    this.value = this.value.slice(0, this.selectionStart) + text + this.value.slice(this.selectionEnd);
    this.selectionEnd = this.selectionStart += text.length;
  }
  scrollIntoView = vi.fn();
  click() { this.dispatchEvent(new Event('click')); }
}

let focused: Part | null;
const song: QueueRow = { id: 8, title: 'Echo', artist: '', duration: 92, bpm: 149, error: null, rating: { stars: 3, note: 'drop' } };

describe('queue ratings', () => {
  let list: Part;
  let view: QueueView;
  const handlers = { onPlay: vi.fn(), onLoad: vi.fn(), onSelect: vi.fn(), onRemove: vi.fn(), onRate: vi.fn(), position: () => 69.9 };
  beforeEach(() => {
    focused = null;
    vi.stubGlobal('window', new EventTarget());
    list = new Part();
    const create = () => new Part();
    vi.stubGlobal('document', { createElement: create, createTextNode: create, get activeElement() { return focused; } });
    view = new QueueView(list as unknown as HTMLElement, document.createElement('div'), handlers);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('hides the filename artist even if the artist alone has a tag', () => {
    const tags = { title: null, artist: 'Tag artist' };
    expect(trackNames('File artist - Song', tags, false)).toEqual({ title: 'Song', artist: '' });
    expect(trackNames('File artist - Song', tags, true)).toEqual({ title: 'Song', artist: 'Tag artist' });
  });

  it('marks the pencil with the save error and restores it on a successful retry', () => {
    view.render([song], null, null);
    view.updateRating(8, { stars: 3, note: 'Keep this', saveError: 'Folder locked' });
    const pencil = list.find('rating-pencil')[0];
    expect(pencil.title).toContain('Folder locked');
    expect(pencil.style.color).toBe('#ff7a6b');
    pencil.click();
    expect(list.find('rating-note')[0].value).toBe('Keep this');
    list.find('rating-note')[0].blur();
    view.updateRating(8, { stars: 3, note: 'Keep this' });
    expect(pencil.title).toBe('Keep this');
    expect(pencil.style.color).toBe('');
  });

  it('commits an open draft exactly once before unloading, including when the time button has focus', () => {
    view.render([song], 8, null);
    list.find('rating-pencil')[0].click();
    const field = list.find('rating-note')[0];
    field.value = 'Last note';
    list.find('rating-time')[0].focus();
    window.dispatchEvent(new Event('beforeunload'));
    expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith(8, { note: 'Last note' });
    field.blur();
    expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith(8, { note: 'Last note' });
  });

  it.each([true, false])('saves before restart with playback %s', (playing) => {
    const button = new Part();
    const status: UpdateStatus = { phase: 'downloading', installed: '1', version: '2', percent: 90, portable: false };
    let push!: (status: UpdateStatus) => void;
    const install = vi.fn(async () => undefined);
    wireUpdateButton(button as unknown as HTMLButtonElement, {
      source: {
        updateStatus: async () => status, updateCheck: vi.fn(), updateDownload: vi.fn(), updateInstall: install,
        onUpdateStatus: (listener) => { push = listener; },
      },
      isPlaying: () => playing, notify: vi.fn(),
    });
    view.render([song], null, null);
    list.find('rating-pencil')[0].click();
    list.find('rating-note')[0].value = 'Restart draft';
    push(status);
    push({ ...status, phase: 'ready', percent: 100 });
    if (playing) {
      expect(handlers.onRate).not.toHaveBeenCalled();
      button.click();
    }
    expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith(8, { note: 'Restart draft' });
    expect(handlers.onRate).toHaveBeenCalledBefore(install);
  });

  it('adds controls when ratings arrive, previews and clears stars without replacing the row', () => {
    view.render([{ ...song, rating: undefined }], null, null);
    const row = list.children[0];
    expect(list.find('rating-star')).toHaveLength(0);
    expect(list.find('track-artist')).toHaveLength(0);
    view.updateRating(song.id, song.rating!);
    const stars = list.find('rating-star');
    expect(stars).toHaveLength(5);
    expect(stars[2].attributes.get('aria-label')).toBe('3 stars');
    expect(list.find('rating-pencil')[0].title).toBe('drop');
    expect(list.find('is-on')).toHaveLength(4);
    stars[4].dispatchEvent(new Event('mouseenter'));
    expect(list.find('is-on')).toHaveLength(6);
    view.render([{ ...song, title: 'Echo (radio edit)' }], null, null);
    expect(list.find('is-on')).toHaveLength(6);
    list.find('rating-stars')[0].dispatchEvent(new Event('mouseleave'));
    expect(list.find('is-on')).toHaveLength(4);
    stars[2].dispatchEvent(new Event('mouseenter'));
    stars[2].click();
    expect(handlers.onRate).toHaveBeenCalledWith(8, { stars: 0 });
    view.updateRating(8, { stars: 0, note: 'drop' });
    expect(list.find('is-on')).toHaveLength(1);
    stars[2].click();
    expect(handlers.onRate).toHaveBeenLastCalledWith(8, { stars: 3 });
    expect(list.children[0]).toBe(row);
  });

  it('shows the returned note in an untouched editor without resending it on blur', () => {
    view.render([song], null, null);
    list.find('rating-pencil')[0].click();
    const field = list.find('rating-note')[0];
    view.updateRating(song.id, { stars: 4, note: 'Owner edit' });
    expect(field.value).toBe('Owner edit');
    field.blur();
    expect(handlers.onRate).not.toHaveBeenCalled();
    expect(list.find('rating-star')[3].attributes.get('aria-pressed')).toBe('true');
    expect(list.find('rating-pencil')[0].title).toBe('Owner edit');
  });

  it('follows the next song while a clicked star still has focus', () => {
    const rows = [song, { ...song, id: 9 }];
    view.render(rows, song.id, null);
    const star = list.find('rating-star')[1];
    star.focus();
    star.click();
    view.render(rows, 9, null);
    expect(focused).toBe(star);
    expect(list.children[1].scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
  });

  it('keeps a draft, focus, selection and scroll through metadata and playback changes', () => {
    view.render([song], null, null);
    list.find('rating-pencil')[0].click();
    expect(list.find('rating-time')).toHaveLength(0);
    const field = list.find('rating-note')[0];
    expect(field.attributes.get('maxlength')).toBe('500');
    expect(field.value).toBe('drop');
    field.value = 'big drop';
    field.selectionStart = 0;
    field.selectionEnd = 4;
    list.scrollTop = 87;
    view.render([{ ...song, id: 3 }, { ...song, artist: 'Sky' }], 8, 3);
    view.render([song, { ...song, id: 3 }], 3, 3);
    expect(list.find('rating-time')).toHaveLength(0);
    view.render([{ ...song, id: 3 }, song], 8, 3);
    expect(handlers.onRate).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(87);
    expect(list.children[1].scrollIntoView).not.toHaveBeenCalled();
    expect(focused).toBe(list.find('rating-note')[0]);
    list.find('rating-time')[0].click();
    expect(focused?.value).toBe('1:09 drop');
    focused?.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
    expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith(8, { note: '1:09 drop' });
    expect(list.find('rating-note')).toHaveLength(0);
  });

  it('keeps control clicks out of track selection, playback and removal, while still allowing outside clicks', () => {
    view.render([song], 8, null);
    const row = list.children[0];
    const controls = list.find('track-rating')[0];
    // A second click in the same place as the pencil is now on the input. Both paths still go through the strip.
    const star = list.find('rating-star')[2];
    const pencil = list.find('rating-pencil')[0];
    pencil.click();
    const field = list.find('rating-note')[0];
    const clock = list.find('rating-time')[0];
    for (const target of [star, pencil, field, clock]) {
      for (const type of ['click', 'dblclick', 'auxclick']) {
        const event = Object.assign(new Event(type), { button: 1, composedPath: () => [target, controls, row, list] });
        const stopped = vi.spyOn(event, 'stopPropagation');
        row.dispatchEvent(event);
        expect(stopped).not.toHaveBeenCalled();
      }
    }
    expect(handlers.onPlay).not.toHaveBeenCalled();
    expect(handlers.onSelect).not.toHaveBeenCalled();
    expect(handlers.onRemove).not.toHaveBeenCalled();
    row.click();
    expect(handlers.onPlay).toHaveBeenCalledWith(8);
    expect(handlers.onSelect).not.toHaveBeenCalled();
  });

  it('prevents one double-click from confirming a live replacement on either deck', () => {
    view.render([song], null, null, { a: 2, b: 3 });
    const buttons = list.find('track-load');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      button.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
      button.dispatchEvent(Object.assign(new Event('click'), { detail: 2 }));
      button.dispatchEvent(new Event('dblclick'));
    }
    expect(handlers.onLoad.mock.calls).toEqual([['a', song.id], ['b', song.id]]);
    expect(handlers.onPlay).not.toHaveBeenCalled();
  });

  it('plays one click once, ignores the second click and allows selection without play', () => {
    view.render([song], null, null);
    const row = list.find('track')[0];
    row.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
    row.dispatchEvent(Object.assign(new Event('click'), { detail: 2 }));
    row.dispatchEvent(new Event('dblclick'));
    expect(handlers.onPlay).toHaveBeenCalledExactlyOnceWith(8);
    row.dispatchEvent(Object.assign(new Event('click'), { shiftKey: true }));
    expect(handlers.onSelect).toHaveBeenCalledExactlyOnceWith(8);
    expect(handlers.onPlay).toHaveBeenCalledTimes(1);
  });

  it('keeps note shortcuts local and leaves an external edit intact if the draft did not change', () => {
    view.render([song], 8, null);
    list.find('rating-pencil')[0].click();
    const field = list.find('rating-note')[0];
    const event = Object.assign(new Event('keydown'), { key: 'a' });
    const stopped = vi.spyOn(event, 'stopPropagation');
    field.dispatchEvent(event);
    expect(stopped).toHaveBeenCalledOnce();
    view.updateRating(8, { stars: 1, note: 'new note' });
    field.blur();
    expect(handlers.onRate).not.toHaveBeenCalled();
    expect(list.find('rating-pencil')[0].title).toBe('new note');
  });

  it('cancels on Escape, saves on blur and never inserts a partial timestamp', () => {
    view.render([song], 8, null);
    list.find('rating-pencil')[0].click();
    const field = list.find('rating-note')[0];
    field.value = 'x'.repeat(499);
    list.find('rating-time')[0].click();
    expect(field.value).toBe('x'.repeat(499));
    field.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    expect(handlers.onRate).not.toHaveBeenCalled();
    list.find('rating-pencil')[0].click();
    const next = list.find('rating-note')[0];
    next.value = '';
    next.blur();
    expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith(8, { note: '' });
  });
});
