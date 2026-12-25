import '../styles/milk-ui.css';
import type { VisualEntry } from '../app/visual';
import type { MilkLibraryStatus, MilkPresetFailure } from '../milk/milk-types';
import { pillButton, setPressed } from './controls';
import { h } from './dom';
import { icon } from './icons';
import {
  centreRow,
  conversionProgress,
  formatCount,
  headerGroup,
  isHighlightKey,
  isRefinement,
  layoutRows,
  libraryCounts,
  listHeight,
  matchPosition,
  matchRanges,
  middleEllipsis,
  moveHighlight,
  passPanelArrow,
  PresetIndex,
  revealSpan,
  rowTop,
  searchTerms,
  visibleWindow,
  type RowLayout,
} from './preset-list';

/** The panel reports choices and dismissals to its well. */
export interface PresetPanelOptions {
  /** The owner chose a visual. A click leaves the panel open. */
  onPick(id: string): void;
  /** The panel closed itself: Escape, a click outside, Enter on a pick. Not called for close(). */
  onClose(): void;
}

/** Height of a list row in CSS px. Written to the panel as --pp-row, so the stylesheet cannot disagree. */
const ROW_HEIGHT = 26;
/** Extra height of the highlighted row of a failed visual, which shows the reason under the name (--pp-reason). */
const REASON_HEIGHT = 17;
/** Rows rendered above and below the visible ones, so a fast scroll does not show a gap. */
const OVERSCAN_ROWS = 6;
/** List height assumed while the panel has no layout (not mounted, or inside a hidden parent). */
const FALLBACK_VIEWPORT = 286;
/** Minimum digits of the visual's place in the list. */
const NUMBER_DIGITS = 4;
/** Longest folder path shown in the footer before its middle is cut out. */
const FOLDER_CHARS = 56;
/** Names longer than this may not fit the row, so they also become its tooltip. */
const TOOLTIP_NAME_CHARS = 80;
/** Space kept between a chip that was scrolled into view and the end of the chip row. */
const CHIP_REVEAL_MARGIN = 44;

let panelCount = 0;

interface RowView {
  el: HTMLElement;
  number: HTMLElement;
  name: HTMLElement;
  reason: HTMLElement;
  /** Row of the list this element shows, or -1 while it is parked. */
  row: number;
}

interface ChipView {
  button: HTMLButtonElement;
  count: HTMLElement;
  /** Group index, or -1 for the chip that shows every group. */
  group: number;
}

/**
 * Searchable list of scenes and presets that opens above the well. Mount `el` inside the well's group
 * (the element that holds the well and its two buttons): the panel positions itself above that
 * element, and a click inside it never counts as a click outside, so the well can toggle the panel.
 *
 * Only the rows in view exist as elements; they are recycled as the list scrolls. While the panel
 * is closed nothing in it is touched, and while it is open nothing in it moves by itself: it sits
 * over the visual canvas, where any animation would cost a composite on every presented frame.
 */
export class PresetPanel {
  readonly el: HTMLElement;

  private readonly options: PresetPanelOptions;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly list: HTMLElement;
  private readonly sizer: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly folder: HTMLElement;
  private readonly totalVisuals: HTMLElement;
  private readonly totalReady: HTMLElement;
  private readonly totalFailed: HTMLElement;
  private readonly progressBar: HTMLElement;
  private readonly rowIdPrefix: string;
  private readonly pool: RowView[] = [];
  private chipViews: ChipView[] = [];
  private chipsStale = true;
  /** Tells which ends of the chip row have chips scrolled out of sight, without reading layout. */
  private readonly chipEdges: IntersectionObserver;

  private index = new PresetIndex([]);
  private failures = new Map<string, string>();
  private status: MilkLibraryStatus | null = null;
  private currentId: string | null = null;
  private currentIndex = -1;
  private opened = false;

  private query = '';
  private terms: string[] = [];
  /** Search result before the group filter, as entry indices. */
  private found: Int32Array = new Int32Array(0);
  private foundByGroup: Int32Array = new Int32Array(0);
  /** Group to keep across library refreshes. Null shows every group. */
  private groupKey: string | null = null;
  /** Entries in the list, after search and group filter. */
  private matches: Int32Array = new Int32Array(0);
  private layout: RowLayout = layoutRows(new Int32Array(0), new Int32Array(0), false);
  /** Highlighted position in `matches`, or -1. */
  private highlight = -1;
  /** Row that is taller because it shows a reason, or -1. */
  private expandedRow = -1;
  private scrollTop = 0;
  private viewport = 0;
  private numberDigits = NUMBER_DIGITS;
  private shownFolder = '';
  private shownProgress = '';

  constructor(options: PresetPanelOptions) {
    this.options = options;
    const id = ++panelCount;
    const listId = `preset-list-${id}`;
    this.rowIdPrefix = `preset-row-${id}-`;

    this.input = h('input', {
      class: 'pp-input',
      type: 'text',
      placeholder: 'Search visuals',
      spellcheck: 'false',
      autocomplete: 'off',
      role: 'combobox',
      'aria-label': 'Search visuals',
      'aria-expanded': 'true',
      'aria-controls': listId,
      'aria-autocomplete': 'list',
    });
    this.count = h('span', { class: 'pp-count', 'aria-live': 'polite' });
    this.chips = h('div', { class: 'pp-chips', role: 'group', 'aria-label': 'Visual group' });
    this.sizer = h('div', { class: 'pp-sizer' });
    this.empty = h('p', { class: 'pp-empty' });
    this.empty.hidden = true;
    this.list = h('div', { class: 'pp-list', id: listId, role: 'listbox', 'aria-label': 'Visuals' }, this.sizer, this.empty);
    this.folder = h('span', { class: 'pp-folder' });
    this.totalVisuals = h('b');
    this.totalReady = h('b');
    this.totalFailed = h('b');
    this.progressBar = h('i');
    this.foot = h(
      'div',
      { class: 'pp-foot' },
      h('i', { class: 'pp-progress' }, this.progressBar),
      this.folder,
      h('span', { class: 'pp-totals' }, this.totalVisuals, ' visuals', h('i', null, '·'), this.totalReady, ' ready', h('i', null, '·'), this.totalFailed, ' failed'),
    );
    this.el = h(
      'div',
      { class: 'preset-panel', role: 'dialog', 'aria-label': 'Visuals' },
      h('label', { class: 'pp-search' }, icon('search'), this.input, this.count),
      this.chips,
      this.list,
      this.foot,
    );
    // Set once, here: the row geometry the script positions by is the one the stylesheet draws.
    this.el.style.setProperty('--pp-row', `${ROW_HEIGHT}px`);
    this.el.style.setProperty('--pp-reason', `${REASON_HEIGHT}px`);

    this.chipEdges = new IntersectionObserver((changes) => this.onChipEdges(changes), { root: this.chips, threshold: 0.98 });

    this.input.addEventListener('input', () => this.onQuery());
    this.list.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.list.addEventListener('click', (event) => this.onRowClick(event));
    this.chips.addEventListener('wheel', (event) => this.onChipWheel(event), { passive: false });
    this.el.addEventListener('keydown', (event) => this.onKeyDown(event));
    for (const type of ['keyup', 'keypress'] as const) this.el.addEventListener(type, (event) => event.stopPropagation());
    this.el.addEventListener('mousedown', (event) => {
      // The search field keeps the focus whatever is clicked, so typing always lands in it.
      if (event.target !== this.input) event.preventDefault();
    });
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Opens on every group with the current visual highlighted and the empty search field focused. */
  open(): void {
    if (!this.opened) {
      this.opened = true;
      // Read before anything is written, while the layout is still clean. The panel has a fixed size.
      if (this.viewport === 0) this.viewport = this.list.clientHeight;
      this.input.value = '';
      this.query = '';
      this.groupKey = null;
      if (this.chipsStale) this.buildChips();
      this.chips.scrollLeft = 0;
      this.search(false);
      this.showList(this.currentIndex);
      this.showStatus();
      this.el.classList.add('is-open');
      document.addEventListener('pointerdown', this.onPointerDown, true);
    }
    this.input.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.el.classList.remove('is-open');
    document.removeEventListener('pointerdown', this.onPointerDown, true);
    // Hand the keyboard back to the app's own shortcuts.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.el.contains(focused)) focused.blur();
  }

  /** The whole ordered list. Entries of one group are expected to be adjacent. */
  setEntries(entries: readonly VisualEntry[]): void {
    const keep = this.highlightedEntry();
    const keepId = keep >= 0 ? this.index.entries[keep].id : null;
    this.index = new PresetIndex(entries);
    this.numberDigits = Math.max(NUMBER_DIGITS, String(entries.length).length);
    this.currentIndex = this.index.indexOf(this.currentId);
    this.chipsStale = true;
    if (!this.opened) {
      // What the last search found points into the list that was just replaced; open() searches again.
      this.matches = new Int32Array(0);
      this.highlight = -1;
      return;
    }
    this.buildChips();
    this.search(false);
    this.showList(this.index.indexOf(keepId));
    this.showStatus();
  }

  setCurrent(id: string | null): void {
    this.currentId = id;
    const index = this.index.indexOf(id);
    if (index === this.currentIndex) return;
    this.currentIndex = index;
    if (this.opened) this.renderRows(true);
  }

  /** Failed visuals stay pickable and show the reason when highlighted. */
  setFailures(failures: readonly MilkPresetFailure[]): void {
    this.failures = new Map(failures.map((failure) => [failure.id, failure.message]));
    if (!this.opened) return;
    this.setExpandedRow(this.expandedFor(this.highlight));
    this.renderRows(true);
    this.showStatus();
  }

  setStatus(status: MilkLibraryStatus): void {
    this.status = status;
    if (this.opened) this.showStatus();
  }

  // ---------- search and filter ----------

  private onQuery(): void {
    const previous = this.query;
    this.query = this.input.value;
    this.search(isRefinement(previous, this.query));
    // While searching, Enter should take the best hit. Clearing the search goes back to the current visual.
    this.showList(this.terms.length > 0 ? -1 : this.currentIndex);
  }

  /** Runs the search; `refine` reuses the previous result when the new query can only narrow it. */
  private search(refine: boolean): void {
    this.terms = searchTerms(this.query);
    this.found = this.index.search(this.terms, refine ? this.found : null);
    this.foundByGroup = this.index.countByGroup(this.found);
  }

  private groupIndex(): number {
    if (this.groupKey === null) return -1;
    return this.index.groups.findIndex((group) => group.key === this.groupKey);
  }

  private setGroup(group: number): void {
    const keep = this.highlightedEntry();
    this.groupKey = group < 0 ? null : this.index.groups[group].key;
    this.showList(keep >= 0 ? keep : this.currentIndex);
    this.revealChip(group);
  }

  /** Scrolls the chip row so the chosen chip is whole, with a little of its neighbour showing. */
  private revealChip(group: number): void {
    const button = this.chipViews.find((view) => view.group === group)?.button;
    if (!button) return;
    const left = button.offsetLeft - CHIP_REVEAL_MARGIN;
    const right = button.offsetLeft + button.offsetWidth + CHIP_REVEAL_MARGIN;
    if (left < this.chips.scrollLeft) this.chips.scrollLeft = left;
    else if (right > this.chips.scrollLeft + this.chips.clientWidth) this.chips.scrollLeft = right - this.chips.clientWidth;
  }

  /**
   * Applies the group filter to the search result and redraws everything that depends on it.
   * `preferEntry` is the entry to highlight when it is still in the list; otherwise the first row is.
   */
  private showList(preferEntry: number): void {
    const group = this.groupIndex();
    if (group < 0) this.groupKey = null;
    this.matches = this.index.filterGroup(this.found, group);
    this.layout = layoutRows(this.matches, this.index.groupOf, group < 0 && this.index.groups.length > 1);
    const preferred = preferEntry >= 0 ? matchPosition(this.matches, preferEntry) : -1;
    this.highlight = preferred >= 0 ? preferred : this.matches.length > 0 ? 0 : -1;
    this.expandedRow = this.expandedFor(this.highlight);
    const rowCount = this.layout.rows.length;
    this.sizer.style.height = `${listHeight(rowCount, ROW_HEIGHT, this.expandedRow, REASON_HEIGHT)}px`;
    this.scrollTop = this.highlight > 0 ? this.clampScroll(centreRow(this.layout.rowOfMatch[this.highlight], this.viewportHeight(), ROW_HEIGHT, rowCount)) : 0;
    this.showCount();
    this.showChips(group);
    this.showEmpty(group);
    this.renderRows(true);
    this.list.scrollTop = this.scrollTop;
  }

  private showCount(): void {
    const count = this.matches.length;
    const noun = this.terms.length > 0 ? (count === 1 ? 'match' : 'matches') : count === 1 ? 'visual' : 'visuals';
    this.count.textContent = count === 0 && this.terms.length > 0 ? 'no matches' : `${formatCount(count)} ${noun}`;
  }

  private showEmpty(group: number): void {
    const isEmpty = this.matches.length === 0;
    this.empty.hidden = !isEmpty;
    if (!isEmpty) return;
    const query = this.query.trim();
    if (this.index.entries.length === 0) this.empty.textContent = 'No visuals to show.';
    else if (group >= 0 && this.found.length > 0) this.empty.textContent = `No visual in ${this.index.groups[group].label} matches “${query}”. ${formatCount(this.found.length)} in other groups.`;
    else this.empty.textContent = `No visual name contains “${query}”.`;
  }

  // ---------- group chips ----------

  private buildChips(): void {
    this.chipsStale = false;
    const chip = (label: string, group: number): ChipView => {
      const count = h('b');
      const button = pillButton(label, label);
      button.classList.add('pp-chip');
      button.append(count);
      button.addEventListener('click', () => this.setGroup(group));
      return { button, count, group };
    };
    this.chipViews = [chip('All', -1), ...this.index.groups.map((group, i) => chip(group.label, i))];
    this.chips.replaceChildren(...this.chipViews.map((view) => view.button));
    this.chips.classList.remove('has-before', 'has-after');
    this.chipEdges.disconnect();
    this.chipEdges.observe(this.chipViews[0].button);
    this.chipEdges.observe(this.chipViews[this.chipViews.length - 1].button);
  }

  /** The row fades at an end while its first or last chip is not fully in view. */
  private onChipEdges(changes: IntersectionObserverEntry[]): void {
    const first = this.chipViews[0]?.button;
    for (const change of changes) this.chips.classList.toggle(change.target === first ? 'has-before' : 'has-after', !change.isIntersecting);
  }

  private showChips(activeGroup: number): void {
    for (const view of this.chipViews) {
      const count = view.group < 0 ? this.found.length : this.foundByGroup[view.group];
      view.count.textContent = formatCount(count);
      setPressed(view.button, view.group === activeGroup);
      view.button.classList.toggle('is-none', count === 0);
    }
  }

  private onChipWheel(event: WheelEvent): void {
    // One row of chips: a vertical wheel moves along it.
    if (this.chips.scrollWidth <= this.chips.clientWidth) return;
    this.chips.scrollLeft += event.deltaY !== 0 ? event.deltaY : event.deltaX;
    event.preventDefault();
  }

  // ---------- rows ----------

  private viewportHeight(): number {
    return this.viewport > 0 ? this.viewport : FALLBACK_VIEWPORT;
  }

  private clampScroll(top: number): number {
    const max = listHeight(this.layout.rows.length, ROW_HEIGHT, this.expandedRow, REASON_HEIGHT) - this.viewportHeight();
    return Math.max(0, Math.min(max, top));
  }

  /** Entry index of the highlighted row, or -1. */
  private highlightedEntry(): number {
    return this.highlight >= 0 && this.highlight < this.matches.length ? this.matches[this.highlight] : -1;
  }

  /** A highlighted failure needs room for the reason. */
  private expandedFor(position: number): number {
    if (position < 0 || position >= this.matches.length) return -1;
    return this.failures.has(this.index.entries[this.matches[position]].id) ? this.layout.rowOfMatch[position] : -1;
  }

  private setExpandedRow(row: number): void {
    if (row === this.expandedRow) return;
    this.expandedRow = row;
    this.sizer.style.height = `${listHeight(this.layout.rows.length, ROW_HEIGHT, row, REASON_HEIGHT)}px`;
  }

  private ensurePool(): void {
    const wanted = Math.ceil(this.viewportHeight() / ROW_HEIGHT) + 2 * OVERSCAN_ROWS + 1;
    while (this.pool.length < wanted) {
      const number = h('span', { class: 'pp-number' });
      const name = h('span', { class: 'pp-name' });
      const reason = h('span', { class: 'pp-reason' });
      const el = h('div', { class: 'pp-row', id: `${this.rowIdPrefix}${this.pool.length}` }, h('i', { class: 'pp-led' }), number, name, reason);
      el.hidden = true;
      this.pool.push({ el, number, name, reason, row: -1 });
      this.sizer.append(el);
    }
  }

  /** Binds the pooled elements to the rows around the scroll position. `force` rewrites rows that are already bound. */
  private renderRows(force: boolean): void {
    this.ensurePool();
    const size = this.pool.length;
    const { first, end } = visibleWindow(this.scrollTop, this.viewportHeight(), ROW_HEIGHT, this.layout.rows.length, OVERSCAN_ROWS);
    for (let slot = 0; slot < size; slot++) {
      const view = this.pool[slot];
      // A row always lives in the slot `row % size`, so scrolling by one row rewrites one element.
      const row = first + ((((slot - first) % size) + size) % size);
      if (row >= end) {
        if (view.row !== -1) {
          view.row = -1;
          view.el.hidden = true;
        }
      } else if (force || view.row !== row) {
        this.bindRow(view, row);
      }
    }
    this.showActiveDescendant();
  }

  private bindRow(view: RowView, row: number): void {
    const value = this.layout.rows[row];
    const group = headerGroup(value);
    const el = view.el;
    view.row = row;
    el.hidden = false;
    el.style.top = `${rowTop(row, ROW_HEIGHT, this.expandedRow, REASON_HEIGHT)}px`;
    if (group >= 0) {
      el.className = 'pp-row is-head';
      el.setAttribute('role', 'presentation');
      el.removeAttribute('aria-selected');
      el.removeAttribute('title');
      view.number.textContent = formatCount(this.foundByGroup[group]);
      view.name.textContent = this.index.groups[group].label;
      view.reason.textContent = '';
      return;
    }
    const entry = this.index.entries[value];
    const failure = this.failures.get(entry.id);
    const isHighlighted = this.layout.matchOfRow[row] === this.highlight;
    el.className = `pp-row${value === this.currentIndex ? ' is-current' : ''}${failure === undefined ? '' : ' is-failed'}${isHighlighted ? ' is-highlight' : ''}`;
    el.setAttribute('role', 'option');
    el.setAttribute('aria-selected', String(isHighlighted));
    if (failure !== undefined) el.title = `${entry.name}\n${failure}`;
    else if (entry.name.length > TOOLTIP_NAME_CHARS) el.title = entry.name;
    else el.removeAttribute('title');
    view.number.textContent = String(value + 1).padStart(this.numberDigits, '0');
    this.writeName(view.name, entry.name);
    view.reason.textContent = failure ?? '';
  }

  /** Writes a name with the parts that match the search marked. */
  private writeName(el: HTMLElement, name: string): void {
    const lower = this.terms.length > 0 ? name.toLowerCase() : '';
    // Lower-casing changes the length of a few characters; then the positions would not line up.
    const ranges = lower.length === name.length ? matchRanges(lower, this.terms) : [];
    if (ranges.length === 0) {
      el.textContent = name;
      return;
    }
    const parts: (Node | string)[] = [];
    let at = 0;
    for (let i = 0; i < ranges.length; i += 2) {
      if (ranges[i] > at) parts.push(name.slice(at, ranges[i]));
      parts.push(h('b', null, name.slice(ranges[i], ranges[i + 1])));
      at = ranges[i + 1];
    }
    if (at < name.length) parts.push(name.slice(at));
    el.replaceChildren(...parts);
  }

  private viewOfRow(row: number): RowView | null {
    if (row < 0 || this.pool.length === 0) return null;
    const view = this.pool[row % this.pool.length];
    return view.row === row ? view : null;
  }

  private showActiveDescendant(): void {
    const view = this.highlight >= 0 ? this.viewOfRow(this.layout.rowOfMatch[this.highlight]) : null;
    if (view) this.input.setAttribute('aria-activedescendant', view.el.id);
    else this.input.removeAttribute('aria-activedescendant');
  }

  /** Moves the highlight to a position in the match list and scrolls it into view. */
  private moveHighlightTo(position: number): void {
    const previousRow = this.highlight >= 0 ? this.layout.rowOfMatch[this.highlight] : -1;
    this.highlight = position;
    const row = position >= 0 ? this.layout.rowOfMatch[position] : -1;
    const expanded = this.expandedFor(position);
    const wasExpanded = this.expandedRow;
    let target = this.scrollTop;
    if (expanded !== wasExpanded && row >= 0) {
      // The taller row changes: keep the newly highlighted row where it is on screen.
      target += rowTop(row, ROW_HEIGHT, expanded, REASON_HEIGHT) - rowTop(row, ROW_HEIGHT, wasExpanded, REASON_HEIGHT);
    }
    this.setExpandedRow(expanded);
    if (row >= 0) {
      const top = rowTop(row, ROW_HEIGHT, expanded, REASON_HEIGHT);
      // The first visual of a group brings its header along.
      const headed = row > 0 && headerGroup(this.layout.rows[row - 1]) >= 0;
      const bottom = top + ROW_HEIGHT + (row === expanded ? REASON_HEIGHT : 0);
      target = revealSpan(headed ? top - ROW_HEIGHT : top, bottom, target, this.viewportHeight());
    }
    const scrolled = this.clampScroll(target);
    const moved = scrolled !== this.scrollTop;
    this.scrollTop = scrolled;
    if (expanded !== wasExpanded) {
      this.renderRows(true);
    } else {
      this.renderRows(false);
      for (const changed of [previousRow, row]) {
        const view = this.viewOfRow(changed);
        if (view) this.bindRow(view, changed);
      }
      this.showActiveDescendant();
    }
    if (moved || expanded !== wasExpanded) this.list.scrollTop = scrolled;
  }

  private onScroll(): void {
    const top = this.list.scrollTop;
    if (top === this.scrollTop) return;
    this.scrollTop = top;
    this.renderRows(false);
  }

  // ---------- footer ----------

  private showStatus(): void {
    const status = this.status;
    const counts = libraryCounts(this.index.entries.length, status, this.failures.size);
    const folder = status === null ? '' : (status.folder ?? 'No preset folder');
    if (folder !== this.shownFolder) {
      this.shownFolder = folder;
      this.folder.textContent = middleEllipsis(folder, FOLDER_CHARS);
      this.folder.title = status?.folder ?? '';
    }
    this.writeTotal(this.totalVisuals, counts.visuals);
    this.writeTotal(this.totalReady, counts.ready);
    this.writeTotal(this.totalFailed, counts.failed);
    this.totalFailed.classList.toggle('is-bad', counts.failed > 0);
    const progress = status?.busy ? `${(conversionProgress(status) * 100).toFixed(1)}%` : '';
    if (progress !== this.shownProgress) {
      this.shownProgress = progress;
      this.foot.classList.toggle('is-busy', progress !== '');
      if (progress !== '') this.progressBar.style.width = progress;
    }
  }

  private writeTotal(el: HTMLElement, value: number): void {
    const text = formatCount(value);
    if (el.textContent !== text) el.textContent = text;
  }

  // ---------- input ----------

  private onRowClick(event: MouseEvent): void {
    const rowEl = event.target instanceof Element ? event.target.closest('.pp-row') : null;
    const view = this.pool.find((candidate) => candidate.el === rowEl);
    if (!view || view.row < 0) return;
    const position = this.layout.matchOfRow[view.row];
    if (position < 0) return;
    this.moveHighlightTo(position);
    this.options.onPick(this.index.entries[this.matches[position]].id);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (passPanelArrow(event.key, event.target === this.input, this.input.value)) return;
    // Typed characters belong to the search even when a pill has the focus.
    event.stopPropagation();
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key;
    const onChip = event.target instanceof HTMLButtonElement;
    if (key === 'Escape') {
      event.preventDefault();
      this.dismiss();
    } else if (key === 'Enter') {
      // On a chip, Enter presses the chip.
      if (onChip) return;
      event.preventDefault();
      this.pickHighlighted();
    } else if (isHighlightKey(key)) {
      // Shift with Home or End selects text in the field, as everywhere else.
      if (event.shiftKey && (key === 'Home' || key === 'End')) return;
      event.preventDefault();
      const pageSize = Math.max(1, Math.floor(this.viewportHeight() / ROW_HEIGHT) - 1);
      const next = moveHighlight(this.highlight, key, this.matches.length, pageSize);
      if (next >= 0) this.moveHighlightTo(next);
    } else if (key === 'Tab') {
      this.cycleFocus(event);
    } else if (key.length === 1 && event.target !== this.input && !(onChip && key === ' ')) {
      // A character typed while a chip has the focus belongs to the search.
      this.input.focus({ preventScroll: true });
    }
  }

  /** Tab stays inside the panel: the search field, then the chips, then the field again. */
  private cycleFocus(event: KeyboardEvent): void {
    const stops: HTMLElement[] = [this.input, ...this.chipViews.map((view) => view.button)];
    const at = stops.indexOf(event.target as HTMLElement);
    const next = stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length];
    event.preventDefault();
    next.focus({ preventScroll: false });
  }

  private pickHighlighted(): void {
    const entry = this.highlightedEntry();
    if (entry < 0) return;
    this.options.onPick(this.index.entries[entry].id);
    this.dismiss();
  }

  private dismiss(): void {
    this.close();
    this.options.onClose();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Whatever shares the panel's parent (the well and its buttons) belongs to it.
    const home = this.el.parentElement ?? this.el;
    if (event.target instanceof Node && home.contains(event.target)) return;
    this.dismiss();
  };
}
