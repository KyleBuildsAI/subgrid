import type { VisualEntry } from '../app/visual';
import { MILK_BUILTIN_GROUP, type MilkLibraryStatus } from '../milk/milk-types';

/**
 * The visual list's logic, kept free of the DOM so it runs under Node: search, group filter,
 * the flat row list with group headers, the visible window of a fixed-height list and highlight
 * movement. Indices are into the entry array handed to PresetIndex.
 */

/** Name shown for a group in headers and chips. */
export function groupLabel(group: string): string {
  if (group === MILK_BUILTIN_GROUP) return 'SUBGRID';
  if (group === '') return 'FOLDER';
  return group;
}

/** Lower-case words of a search query; an empty list matches everything. */
export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter((term) => term.length > 0);
}

/** True when every term occurs somewhere in the (lower-case) name. */
export function matchesTerms(lowerName: string, terms: readonly string[]): boolean {
  for (const term of terms) if (!lowerName.includes(term)) return false;
  return true;
}

/**
 * True when every name that matches `next` also matches `previous`, so the new search may run
 * over the previous result instead of the whole list. That holds when text was only appended.
 */
export function isRefinement(previous: string, next: string): boolean {
  return previous.length > 0 && next.length >= previous.length && next.toLowerCase().startsWith(previous.toLowerCase());
}

/**
 * Where the terms occur in a (lower-case) name, as merged, ascending [start, end) pairs laid flat:
 * the parts of a row's name to mark while a search is active.
 */
export function matchRanges(lowerName: string, terms: readonly string[]): number[] {
  const spans: [number, number][] = [];
  for (const term of terms) {
    if (term.length === 0) continue;
    for (let at = lowerName.indexOf(term); at >= 0; at = lowerName.indexOf(term, at + term.length)) spans.push([at, at + term.length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [start, end] of spans) {
    if (out.length > 0 && start <= out[out.length - 1]) out[out.length - 1] = Math.max(out[out.length - 1], end);
    else out.push(start, end);
  }
  return out;
}

/** A filter pill and the header for the same group in the list. */
export interface PresetGroupInfo {
  /** A folder can have the same name as one of the built-in groups. */
  key: string;
  /** Group name as it arrives in the entries. */
  name: string;
  label: string;
  /** Entries in the group. */
  size: number;
}

/** Search index over an ordered entry list. Entries of one group are expected to be adjacent but need not be. */
export class PresetIndex {
  readonly entries: readonly VisualEntry[];
  readonly groups: readonly PresetGroupInfo[];
  /** Group index of every entry. */
  readonly groupOf: Int32Array;
  private readonly lowerNames: string[];
  private readonly positions = new Map<string, number>();

  constructor(entries: readonly VisualEntry[]) {
    this.entries = entries;
    this.lowerNames = entries.map((entry) => entry.name.toLowerCase());
    this.groupOf = new Int32Array(entries.length);
    const groups: PresetGroupInfo[] = [];
    const groupIndex = new Map<string, number>();
    entries.forEach((entry, i) => {
      const key = `${entry.family}:${entry.group}`;
      let index = groupIndex.get(key);
      if (index === undefined) {
        index = groups.length;
        groupIndex.set(key, index);
        groups.push({ key, name: entry.group, label: groupLabel(entry.group), size: 0 });
      }
      groups[index].size++;
      this.groupOf[i] = index;
      this.positions.set(entry.id, i);
    });
    this.groups = groups;
  }

  /** Entry index of an id, or -1. */
  indexOf(id: string | null): number {
    return id === null ? -1 : (this.positions.get(id) ?? -1);
  }

  /** Entries whose names contain every term, in list order. `within` narrows the search to an earlier result. */
  search(terms: readonly string[], within: Int32Array | null = null): Int32Array {
    if (terms.length === 0 && within === null) return allIndices(this.entries.length);
    const source = within ?? allIndices(this.entries.length);
    const out = new Int32Array(source.length);
    let count = 0;
    for (let i = 0; i < source.length; i++) {
      const index = source[i];
      if (matchesTerms(this.lowerNames[index], terms)) out[count++] = index;
    }
    return out.slice(0, count);
  }

  /** Matches per group, for the chip counts. */
  countByGroup(matches: Int32Array): Int32Array {
    const counts = new Int32Array(this.groups.length);
    for (let i = 0; i < matches.length; i++) counts[this.groupOf[matches[i]]]++;
    return counts;
  }

  /** The matches that lie in one group; -1 keeps them all. */
  filterGroup(matches: Int32Array, group: number): Int32Array {
    if (group < 0) return matches;
    const out = new Int32Array(matches.length);
    let count = 0;
    for (let i = 0; i < matches.length; i++) if (this.groupOf[matches[i]] === group) out[count++] = matches[i];
    return out.slice(0, count);
  }
}

function allIndices(length: number): Int32Array {
  const out = new Int32Array(length);
  for (let i = 0; i < length; i++) out[i] = i;
  return out;
}

/** Rows of the list: entry rows and group header rows, all the same height. */
export interface RowLayout {
  /** Per row: an entry index (0 or more), or a header for group g stored as -(g + 1). */
  rows: Int32Array;
  /** Row of every match, by position in the match list. */
  rowOfMatch: Int32Array;
  /** Match position of every row; -1 for a header. */
  matchOfRow: Int32Array;
}

/** Lays out matches in rows, with a header row wherever the group changes when `withHeaders` is set. */
export function layoutRows(matches: Int32Array, groupOf: Int32Array, withHeaders: boolean): RowLayout {
  const capacity = withHeaders ? matches.length * 2 : matches.length;
  const rows = new Int32Array(capacity);
  const matchOfRow = new Int32Array(capacity);
  const rowOfMatch = new Int32Array(matches.length);
  let count = 0;
  let lastGroup = -1;
  for (let i = 0; i < matches.length; i++) {
    const group = groupOf[matches[i]];
    if (withHeaders && group !== lastGroup) {
      rows[count] = -(group + 1);
      matchOfRow[count] = -1;
      count++;
      lastGroup = group;
    }
    rowOfMatch[i] = count;
    rows[count] = matches[i];
    matchOfRow[count] = i;
    count++;
  }
  return { rows: rows.slice(0, count), rowOfMatch, matchOfRow: matchOfRow.slice(0, count) };
}

/** Group index of a header row value, or -1 for an entry row. */
export function headerGroup(rowValue: number): number {
  return rowValue < 0 ? -rowValue - 1 : -1;
}

/** The slice of rows needed to fill the scrolling list. */
export interface RowWindow {
  /** First row to render. */
  first: number;
  /** One past the last row to render. */
  end: number;
}

/** Rows to render for a scroll position: the ones in view plus `overscan` on each side. */
export function visibleWindow(scrollTop: number, viewportHeight: number, rowHeight: number, rowCount: number, overscan: number): RowWindow {
  const top = Math.max(0, scrollTop);
  const firstVisible = Math.floor(top / rowHeight);
  const endVisible = Math.ceil((top + viewportHeight) / rowHeight);
  return { first: Math.max(0, firstVisible - overscan), end: Math.min(rowCount, endVisible + overscan) };
}

/** Top edge of a row when one row (`expandedRow`, or -1 for none) is `extra` pixels taller than the rest. */
export function rowTop(row: number, rowHeight: number, expandedRow: number, extra: number): number {
  return row * rowHeight + (expandedRow >= 0 && row > expandedRow ? extra : 0);
}

/** Height of the whole list under the same rule. */
export function listHeight(rowCount: number, rowHeight: number, expandedRow: number, extra: number): number {
  return rowCount * rowHeight + (expandedRow >= 0 && expandedRow < rowCount ? extra : 0);
}

/** Scroll position that shows the pixels `top`..`bottom` with as little movement as possible; the top wins when they do not fit. */
export function revealSpan(top: number, bottom: number, scrollTop: number, viewportHeight: number): number {
  if (top < scrollTop || bottom - top >= viewportHeight) return Math.max(0, top);
  if (bottom > scrollTop + viewportHeight) return Math.max(0, bottom - viewportHeight);
  return scrollTop;
}

/** Position in the match list of an entry index, or -1. `matches` is ascending. */
export function matchPosition(matches: Int32Array, entryIndex: number): number {
  let low = 0;
  let high = matches.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (matches[mid] === entryIndex) return mid;
    if (matches[mid] < entryIndex) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

/** Navigation keys the list understands. */
export type HighlightKey = 'ArrowUp' | 'ArrowDown' | 'PageUp' | 'PageDown' | 'Home' | 'End';

/** Left and Right belong to the show unless there is a cursor to move in the search. */
export function passPanelArrow(key: string, inSearch: boolean, query: string): boolean {
  return (key === 'ArrowLeft' || key === 'ArrowRight') && (!inSearch || query.length === 0);
}

/** Which keys move the highlighted visual. */
export function isHighlightKey(key: string): key is HighlightKey {
  return key === 'ArrowUp' || key === 'ArrowDown' || key === 'PageUp' || key === 'PageDown' || key === 'Home' || key === 'End';
}

/** New highlighted match position after a key, clamped to the list; -1 when there is nothing to highlight. */
export function moveHighlight(current: number, key: HighlightKey, count: number, pageSize: number): number {
  if (count <= 0) return -1;
  const page = Math.max(1, pageSize);
  const from = current < 0 ? -1 : Math.min(current, count - 1);
  let next: number;
  switch (key) {
    case 'ArrowUp':
      next = from < 0 ? count - 1 : from - 1;
      break;
    case 'ArrowDown':
      next = from + 1;
      break;
    case 'PageUp':
      next = from - page;
      break;
    case 'PageDown':
      next = from < 0 ? page - 1 : from + page;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = count - 1;
      break;
  }
  return Math.max(0, Math.min(count - 1, next));
}

/**
 * Scroll position that shows rows `firstRow`..`lastRow` (inclusive) with as little movement as
 * possible. Returns `scrollTop` unchanged when they are already in view.
 */
export function revealRows(firstRow: number, lastRow: number, scrollTop: number, viewportHeight: number, rowHeight: number): number {
  const top = firstRow * rowHeight;
  const bottom = (lastRow + 1) * rowHeight;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewportHeight) return Math.max(0, bottom - viewportHeight);
  return scrollTop;
}

/** Scroll position that puts a row in the middle of the view, for opening the list on the current visual. */
export function centreRow(row: number, viewportHeight: number, rowHeight: number, rowCount: number): number {
  const max = Math.max(0, rowCount * rowHeight - viewportHeight);
  return Math.max(0, Math.min(max, row * rowHeight - (viewportHeight - rowHeight) / 2));
}

/** Shortens text to `maxChars` by cutting out its middle, so both the drive and the last folder stay readable. */
export function middleEllipsis(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars < 2) return '…'.slice(0, maxChars);
  const keep = maxChars - 1;
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

/** Totals for the footer, independent of the current search. */
export interface LibraryCounts {
  /** Entries in the list, scenes and built-ins included. */
  visuals: number;
  /** Entries that can be loaded now. */
  ready: number;
  failed: number;
  /** Folder presets not converted yet. */
  pending: number;
}

/**
 * Footer counts. The status counts the folder only, the list also holds scenes and built-ins, and the
 * failure list can name presets the engine refused after they converted.
 */
export function libraryCounts(entryCount: number, status: MilkLibraryStatus | null, failureCount: number): LibraryCounts {
  const failed = Math.max(status?.failed ?? 0, failureCount);
  const pending = status ? Math.max(0, status.total - status.converted - status.failed) : 0;
  return { visuals: entryCount, ready: Math.max(0, entryCount - failed - pending), failed, pending };
}

/** Fraction of the folder the background conversion has worked through, 0..1. */
export function conversionProgress(status: MilkLibraryStatus | null): number {
  if (!status || status.total <= 0) return 0;
  return Math.max(0, Math.min(1, (status.converted + status.failed) / status.total));
}

/** Thousands separated with a thin space, as on the deck's readout. */
export function formatCount(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
