import { VisualList } from '../app/visual-list';
import type { VisualEntry } from '../app/visual';
import { BUILTIN_PRESETS } from '../milk/builtin';
import type { MilkPresetFailure } from '../milk/milk-types';
import { NATIVE_SCENES } from '../viz/scene-info';

/** Small deterministic generator, so every run of the lab shows the same list. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AUTHORS = ['Kestrel', 'Novaline', 'Halcyon', 'Mirelle', 'Tessel', 'Quanta', 'Brinewave', 'Oxide', 'Vesper', 'Lumen', 'Fathom', 'Cinder', 'Marrow', 'Sable'];
const WORDS = ['reaction', 'diffusion', 'tunnel', 'lattice', 'bloom', 'spiral', 'cascade', 'membrane', 'aurora', 'static', 'prism', 'vortex', 'ember', 'glass', 'drift', 'pulse', 'ribbon', 'fractal', 'orbit', 'tide', 'mirror', 'filament', 'halo', 'quartz', 'nebula', 'circuit'];
const TAILS = ['', '', '', ' (bass mix)', ' (slow)', ' v2', ' (warp remix)', ' [tweaked]', ' - night edit', ' (4k)'];
const REASONS = [
  'This preset could not start.',
  'One of the images this preset needs is missing.',
  'This preset could not be read.',
  'The preset file is empty.',
];
const LAB_GROUPS: [name: string, share: number][] = [
  ['', 0.6],
  ['ambient', 0.075],
  ['fractal', 0.125],
  ['reactive', 0.15],
  ['tunnels', 0.05],
];
const LONGEST_NAME = 136;

/** A reproducible library using the production order, with synthetic folder entries. */
export function generateEntries(count: number): VisualEntry[] {
  const random = seededRandom(20240);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const entries = BUILTIN_PRESETS.map((preset) => preset.entry);
  const folderCount = Math.max(0, count - NATIVE_SCENES.length - entries.length);
  let made = 0;
  LAB_GROUPS.forEach(([group, share], groupIndex) => {
    const size = groupIndex === LAB_GROUPS.length - 1 ? folderCount - made : Math.floor(folderCount * share);
    for (let i = 0; i < size; i++) {
      const words = Array.from({ length: 2 + Math.floor(random() * 3) }, () => pick(WORDS));
      let name = `${pick(AUTHORS)}${random() < 0.2 ? ` + ${pick(AUTHORS)}` : ''} - ${words.join(' ')}${pick(TAILS)}`;
      // One name in forty is as long as the longest in a real library.
      if (made % 40 === 7) {
        while (name.length < LONGEST_NAME) name += ` ${pick(WORDS)}`;
        name = name.slice(0, LONGEST_NAME);
      }
      entries.push({ id: `lib:${made.toString(36)}`, name, group });
      made++;
    }
  });
  const list = new VisualList({
    entries,
    isFailed: () => false,
    markFailed: (id, message) => ({ id, message }),
    clearFailure: () => undefined,
  });
  return list.entries.slice(0, count);
}

/** Real group and list indices make failure rows testable without a preset folder. */
export function generateFailures(entries: readonly VisualEntry[]): MilkPresetFailure[] {
  const failures: MilkPresetFailure[] = [];
  entries.forEach((entry, i) => {
    if (entry.family === 'library' && (i - NATIVE_SCENES.length - BUILTIN_PRESETS.length) % 47 === 2) failures.push({ id: entry.id, message: REASONS[failures.length % REASONS.length] });
  });
  return failures;
}

/** Every page state the hidden screenshot driver checks, in review order. */
export const EXAMPLES = ['scene', 'preset', 'off', 'locked', 'long', 'warming', 'empty', 'list', 'failed', 'menu-flow', 'menu-calm', 'menu-wild', 'stage'] as const;

/** Named views are also available from the lab's own control strip. */
export type Example = (typeof EXAMPLES)[number];
