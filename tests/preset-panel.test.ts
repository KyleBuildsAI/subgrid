import { describe, expect, it } from 'vitest';
import type { VisualEntry } from '../src/app/visual';
import { VisualList } from '../src/app/visual-list';
import {
  centreRow,
  formatCount,
  groupLabel,
  headerGroup,
  isRefinement,
  layoutRows,
  speedLabel,
  listHeight,
  matchesTerms,
  matchPosition,
  matchRanges,
  middleEllipsis,
  moveHighlight,
  passPanelArrow,
  PresetIndex,
  revealRows,
  revealSpan,
  rowTop,
  searchTerms,
  visibleWindow,
} from '../src/ui/preset-list';

const entry = (id: string, name: string, group: string): VisualEntry => ({ id, name, group });

const SAMPLE: VisualEntry[] = [
  entry('scene:a', 'Acid Lattice', 'SUBGRID'),
  entry('scene:b', 'Ice Tunnel', 'SUBGRID'),
  entry('scene:1', 'Grove - Reaction Diffusion 2', ''),
  entry('scene:2', 'Flexi - mindblob mix', ''),
  entry('scene:3', 'Ronstad - Fractania (Space Mix)', ''),
  entry('scene:4', 'marlow - reaction to the tunnel', 'development'),
  entry('scene:5', 'Unchained - Rewop', 'misc'),
];

describe('search', () => {
  it('splits a query into lower-case words', () => {
    expect(searchTerms('  Reaction   DIFF ')).toEqual(['reaction', 'diff']);
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms(' \t ')).toEqual([]);
  });

  it('needs every word, anywhere in the name, in any order', () => {
    expect(matchesTerms('grove - reaction diffusion 2', ['diff', 'grove'])).toBe(true);
    expect(matchesTerms('grove - reaction diffusion 2', ['diff', 'felix'])).toBe(false);
    expect(matchesTerms('anything', [])).toBe(true);
  });

  it('is case-insensitive and keeps list order', () => {
    const index = new PresetIndex(SAMPLE);
    expect(Array.from(index.search(searchTerms('REACTION')))).toEqual([2, 5]);
    expect(Array.from(index.search(searchTerms('tunnel')))).toEqual([1, 5]);
    expect(Array.from(index.search(searchTerms('mix')))).toEqual([3, 4]);
    expect(Array.from(index.search(searchTerms('mix space')))).toEqual([4]);
    expect(index.search(searchTerms('nothing like this')).length).toBe(0);
    expect(index.search([]).length).toBe(SAMPLE.length);
  });

  it('may search only the previous result when text was appended', () => {
    expect(isRefinement('reac', 'reaction')).toBe(true);
    expect(isRefinement('reac', 'REACT')).toBe(true);
    expect(isRefinement('mix', 'mix sp')).toBe(true);
    expect(isRefinement('reaction', 'reac')).toBe(false);
    expect(isRefinement('mix ', 'mix')).toBe(false);
    expect(isRefinement('', 'a')).toBe(false);
    expect(isRefinement('ab', 'xab')).toBe(false);
  });

  it('gives the same result refined as searched from scratch', () => {
    const names = ['alpha beta', 'beta gamma', 'gamma delta', 'alpha gamma', 'delta alpha beta'];
    const index = new PresetIndex(names.map((name, i) => entry(`scene:${i}`, name, '')));
    const queries = ['a', 'al', 'alp', 'alpha', 'alpha ', 'alpha b', 'alpha be'];
    let previous = '';
    let result: Int32Array | null = null;
    for (const query of queries) {
      const within: Int32Array | null = result !== null && isRefinement(previous, query) ? result : null;
      result = index.search(searchTerms(query), within);
      expect(Array.from(result)).toEqual(Array.from(index.search(searchTerms(query))));
      previous = query;
    }
  });
});

describe('match marking', () => {
  it('finds every occurrence of every term', () => {
    expect(matchRanges('grove - reaction diffusion 2', ['reac'])).toEqual([8, 12]);
    expect(matchRanges('mix of a mix', ['mix'])).toEqual([0, 3, 9, 12]);
    expect(matchRanges('alpha beta', ['beta', 'alpha'])).toEqual([0, 5, 6, 10]);
  });

  it('merges ranges that touch or overlap', () => {
    expect(matchRanges('reaction', ['reac', 'action'])).toEqual([0, 8]);
    expect(matchRanges('abcdef', ['abc', 'def'])).toEqual([0, 6]);
    expect(matchRanges('aaaa', ['aa'])).toEqual([0, 4]);
  });

  it('marks nothing without terms or without a hit', () => {
    expect(matchRanges('anything', [])).toEqual([]);
    expect(matchRanges('anything', ['zz'])).toEqual([]);
    expect(matchRanges('anything', [''])).toEqual([]);
  });
});

describe('groups', () => {
  it('uses one-based numbers, group, speed and name together in catalogue order', () => {
    const index = new PresetIndex(new VisualList().entries);
    const ids = (query: string) => Array.from(index.search(searchTerms(query)), (i) => index.entries[i].id);
    expect(index.groups[0]).toMatchObject({ name: 'ORIGINALS', size: 16 });
    expect(index.groups.slice(1).map((g) => g.size)).toEqual(Array(12).fill(7));
    expect(ids('17')).toEqual(['scene:turbojet']);
    expect(ids('001')).toEqual(['scene:magnetic']);
    expect(ids('0')).toEqual([]);
    expect(ids('101')).toEqual([]);
    expect(ids('1 10')).toEqual([]);
    expect(ids('Fast Rush TURBO')).toEqual(['scene:turbojet']);
    expect(ids('ice calm finales')).toEqual([]);
    expect(ids('100 fast')).toEqual(['scene:lightspeed']);
    expect(ids('CALM originals')).toEqual(['scene:orbit', 'scene:chrome', 'scene:tempest', 'scene:fractal']);
    expect(ids('fast')).toHaveLength(56);
    expect(ids('calm')).toHaveLength(21);
    expect(ids('flow')).toContain('scene:magnetic');
    expect(speedLabel(entry('scene:unknown', 'No rating', ''))).toBe('FLOW');
  });

  it('restarts the numeric lookup as the user types 1 then 10 then 100', () => {
    const index = new PresetIndex(new VisualList().entries);
    let result: Int32Array | null = null;
    let previous = '';
    for (const query of ['1', '10', '100', '100 f', '100 fast']) {
      const scope: Int32Array | null = isRefinement(previous, query) ? result : null;
      result = index.search(searchTerms(query), scope);
      expect(Array.from(result)).toEqual([parseInt(query, 10) - 1]);
      previous = query;
    }
    expect(isRefinement('fast 1', 'fast 10')).toBe(false);
  });

  it('handles an absent group, and keeps repeated sections together', () => {
    const index = new PresetIndex([...SAMPLE, entry('scene:other', 'Reflections', 'SUBGRID')]);
    expect(Array.from(index.filterGroup(index.search([]), 0))).toEqual([0, 1, 7]);
    expect(groupLabel('SUBGRID')).toBe('SUBGRID');
    expect(groupLabel('')).toBe('OTHER');
  });

  it('lists groups in order of appearance with their sizes', () => {
    const index = new PresetIndex(SAMPLE);
    expect(index.groups.map((g) => [g.name, g.size])).toEqual([
      ['SUBGRID', 2],
      ['', 3],
      ['development', 1],
      ['misc', 1],
    ]);
    expect(index.indexOf('scene:3')).toBe(4);
    expect(index.indexOf('scene:missing')).toBe(-1);
    expect(index.indexOf(null)).toBe(-1);
  });

  it('counts matches per group and filters by group', () => {
    const index = new PresetIndex(SAMPLE);
    const matches = index.search(searchTerms('reaction'));
    expect(Array.from(index.countByGroup(matches))).toEqual([0, 1, 1, 0]);
    expect(Array.from(index.filterGroup(matches, 2))).toEqual([5]);
    expect(index.filterGroup(matches, -1)).toBe(matches);
    expect(index.filterGroup(matches, 3).length).toBe(0);
  });
});

describe('rows', () => {
  const index = new PresetIndex(SAMPLE);
  const all = index.search([]);

  it('puts a header row before every group', () => {
    const layout = layoutRows(all, index.groupOf, true);
    expect(Array.from(layout.rows)).toEqual([-1, 0, 1, -2, 2, 3, 4, -3, 5, -4, 6]);
    expect(Array.from(layout.rowOfMatch)).toEqual([1, 2, 4, 5, 6, 8, 10]);
    expect(Array.from(layout.matchOfRow)).toEqual([-1, 0, 1, -1, 2, 3, 4, -1, 5, -1, 6]);
    expect(headerGroup(layout.rows[3])).toBe(1);
    expect(headerGroup(layout.rows[4])).toBe(-1);
  });

  it('has no headers when asked for none', () => {
    const layout = layoutRows(all, index.groupOf, false);
    expect(Array.from(layout.rows)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(Array.from(layout.rowOfMatch)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('is empty for no matches', () => {
    const layout = layoutRows(new Int32Array(0), index.groupOf, true);
    expect(layout.rows.length).toBe(0);
    expect(layout.rowOfMatch.length).toBe(0);
  });

  it('handles 20000 entries in under 50 ms', () => {
    const many = Array.from({ length: 20000 }, (_, i) => entry(`scene:${i}`, `Author-${i % 97} - scene number ${i} with a long name`, `group ${Math.floor(i / 2500)}`));
    const big = new PresetIndex(many);
    let fastest = Infinity;
    // Other programs can hold up any single run, so the best of five is what the code itself needs.
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      const matches = big.search(searchTerms('author-5 long'));
      const layout = layoutRows(matches, big.groupOf, true);
      fastest = Math.min(fastest, performance.now() - started);
      expect(matches.length).toBeGreaterThan(0);
      expect(layout.rows.length).toBe(matches.length + 8);
    }
    expect(fastest).toBeLessThan(50);
  });
});

describe('visible window', () => {
  it('covers the rows in view plus the overscan', () => {
    expect(visibleWindow(0, 300, 30, 1000, 4)).toEqual({ first: 0, end: 14 });
    expect(visibleWindow(301, 300, 30, 1000, 4)).toEqual({ first: 6, end: 25 });
    expect(visibleWindow(29_700, 300, 30, 1000, 4)).toEqual({ first: 986, end: 1000 });
  });

  it('never leaves the list', () => {
    expect(visibleWindow(-50, 300, 30, 1000, 4)).toEqual({ first: 0, end: 14 });
    expect(visibleWindow(0, 300, 30, 3, 4)).toEqual({ first: 0, end: 3 });
    expect(visibleWindow(0, 300, 30, 0, 4)).toEqual({ first: 0, end: 0 });
  });

  it('reveals a row with the least movement', () => {
    expect(revealRows(5, 5, 0, 300, 30)).toBe(0);
    expect(revealRows(10, 10, 0, 300, 30)).toBe(30);
    expect(revealRows(2, 3, 150, 300, 30)).toBe(60);
    expect(revealRows(0, 0, 150, 300, 30)).toBe(0);
  });

  it('centres a row within the scroll range', () => {
    expect(centreRow(50, 300, 30, 1000)).toBe(1365);
    expect(centreRow(1, 300, 30, 1000)).toBe(0);
    expect(centreRow(999, 300, 30, 1000)).toBe(29_700);
    expect(centreRow(2, 300, 30, 5)).toBe(0);
  });
});

describe('one taller row', () => {
  it('pushes the rows after it down', () => {
    expect(rowTop(4, 26, -1, 16)).toBe(104);
    expect(rowTop(4, 26, 4, 16)).toBe(104);
    expect(rowTop(5, 26, 4, 16)).toBe(146);
    expect(rowTop(3, 26, 4, 16)).toBe(78);
  });

  it('adds its extra height to the list once', () => {
    expect(listHeight(100, 26, -1, 16)).toBe(2600);
    expect(listHeight(100, 26, 40, 16)).toBe(2616);
    expect(listHeight(100, 26, 100, 16)).toBe(2600);
    expect(listHeight(0, 26, -1, 16)).toBe(0);
  });

  it('reveals a span of pixels with the least movement', () => {
    expect(revealSpan(100, 142, 0, 300)).toBe(0);
    expect(revealSpan(290, 332, 0, 300)).toBe(32);
    expect(revealSpan(52, 78, 100, 300)).toBe(52);
    expect(revealSpan(0, 400, 50, 300)).toBe(0);
  });
});

describe('match position', () => {
  it('finds an entry in an ascending match list', () => {
    const matches = Int32Array.from([2, 5, 9, 14, 20]);
    expect(matchPosition(matches, 2)).toBe(0);
    expect(matchPosition(matches, 14)).toBe(3);
    expect(matchPosition(matches, 20)).toBe(4);
    expect(matchPosition(matches, 10)).toBe(-1);
    expect(matchPosition(new Int32Array(0), 3)).toBe(-1);
  });
});

describe('highlight', () => {
  it.each(['ArrowLeft', 'ArrowRight'])('sends %s to the show unless editing a nonempty query', (key) => {
    expect(passPanelArrow(key, true, '')).toBe(true);
    expect(passPanelArrow(key, true, 'x')).toBe(false);
    expect(passPanelArrow(key, true, ' ')).toBe(false);
    expect(passPanelArrow(key, false, 'x')).toBe(true);
    expect(passPanelArrow(key, false, '')).toBe(true);
  });

  it.each(['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'a'])('keeps %s inside the panel', (key) => {
    expect(passPanelArrow(key, true, '')).toBe(false);
    expect(passPanelArrow(key, false, 'x')).toBe(false);
  });

  it('steps, pages and jumps within the list', () => {
    expect(moveHighlight(5, 'ArrowDown', 100, 10)).toBe(6);
    expect(moveHighlight(5, 'ArrowUp', 100, 10)).toBe(4);
    expect(moveHighlight(5, 'PageDown', 100, 10)).toBe(15);
    expect(moveHighlight(15, 'PageUp', 100, 10)).toBe(5);
    expect(moveHighlight(50, 'Home', 100, 10)).toBe(0);
    expect(moveHighlight(50, 'End', 100, 10)).toBe(99);
  });

  it('stops at both ends', () => {
    expect(moveHighlight(0, 'ArrowUp', 100, 10)).toBe(0);
    expect(moveHighlight(99, 'ArrowDown', 100, 10)).toBe(99);
    expect(moveHighlight(3, 'PageUp', 100, 10)).toBe(0);
    expect(moveHighlight(95, 'PageDown', 100, 10)).toBe(99);
  });

  it('starts from nothing and copes with an empty or shrunken list', () => {
    expect(moveHighlight(-1, 'ArrowDown', 100, 10)).toBe(0);
    expect(moveHighlight(-1, 'ArrowUp', 100, 10)).toBe(99);
    expect(moveHighlight(-1, 'PageDown', 100, 10)).toBe(9);
    expect(moveHighlight(4, 'ArrowDown', 0, 10)).toBe(-1);
    expect(moveHighlight(40, 'ArrowDown', 10, 10)).toBe(9);
  });
});

describe('footer', () => {
  it('shortens a path in the middle', () => {
    const path = 'C:\\Users\\Someone\\AppData\\Roaming\\SUBGRID\\Playback\\Scene\\settings';
    const short = middleEllipsis(path, 36);
    expect(short).toHaveLength(36);
    expect(short.startsWith('C:\\Users\\')).toBe(true);
    expect(short.endsWith('Scene\\settings')).toBe(true);
    expect(short).toContain('…');
    expect(middleEllipsis('short', 30)).toBe('short');
    expect(middleEllipsis('abcdef', 1)).toBe('…');
  });

  it('separates thousands', () => {
    expect(formatCount(20000)).toBe('20\u2009000');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1521)).toBe('1\u2009521');
  });
});
