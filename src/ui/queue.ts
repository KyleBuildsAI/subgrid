import { formatTime, h, trackNumber } from './dom';

export interface QueueRow {
  id: number;
  title: string;
  artist: string;
  duration: number | null;
  bpm: number | null;
  error: string | null;
}

export interface QueueHandlers {
  onPlay(id: number): void;
  onSelect(id: number): void;
  onRemove(id: number): void;
}

export class QueueView {
  private readonly list: HTMLElement;
  private readonly count: HTMLElement;

  constructor(
    list: HTMLElement,
    count: HTMLElement,
    private readonly handlers: QueueHandlers,
  ) {
    this.list = list;
    this.count = count;
  }

  render(rows: QueueRow[], activeId: number | null, selectedId: number | null): void {
    const total = rows.reduce((acc, r) => acc + (r.duration ?? 0), 0);
    this.count.textContent = rows.length ? `${rows.length} TRACKS · ${formatTime(total)}` : '';
    this.list.replaceChildren();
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
    rows.forEach((row, index) => {
      const side = h('div', { class: 'track-side' }, row.duration ? formatTime(row.duration) : '--:--', h('b', null, row.bpm ? `${row.bpm.toFixed(row.bpm % 1 ? 1 : 0)} BPM` : ''));
      const el = h(
        'div',
        {
          class: `track${row.id === activeId ? ' is-active' : ''}${row.id === selectedId ? ' is-selected' : ''}${row.error ? ' is-error' : ''}`,
          title: row.error ?? `${row.title}${row.artist ? ` — ${row.artist}` : ''}\nDouble-click to play`,
        },
        h('div', { class: 'track-num' }, trackNumber(index + 1)),
        h('div', { class: 'track-text' }, h('div', { class: 'track-title' }, row.title), h('div', { class: 'track-artist' }, row.error ?? row.artist)),
        side,
      );
      el.addEventListener('click', () => this.handlers.onSelect(row.id));
      el.addEventListener('dblclick', () => this.handlers.onPlay(row.id));
      el.addEventListener('auxclick', (event) => {
        if (event.button === 1) this.handlers.onRemove(row.id);
      });
      this.list.append(el);
    });
    this.list.querySelector('.track.is-active')?.scrollIntoView({ block: 'nearest' });
  }
}
