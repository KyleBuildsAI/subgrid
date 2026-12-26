import { DELAY_DIVISIONS, type DelayDivision } from '../audio/engine';
import type { GridOverride } from '../audio/features';
import { BUILTIN_PRESETS } from '../milk/builtin';
import {
  DEFAULT_VISUAL_SETTINGS,
  MILK_MESH_SIZES,
  type FpsCap,
  type MilkMesh,
  type MilkMotion,
  type MilkPrecision,
  type MilkQuality,
  type VisualSettings,
} from '../milk/milk-types';
import { PALETTES } from '../viz/palette';
import { NATIVE_SCENES } from '../viz/scene-info';
import { DEFAULT_SHOW_SETTINGS, SHOW_MIXES, SHOW_PACES, type ShowSettings, type VisualId } from './visual';

/** The session saved on disk. Visual ids survive changes in the order of the list. */
export interface PersistedState {
  version: 1;
  queue: string[];
  current: number;
  volume: number;
  palette: string;
  visual: VisualId;
  /** The MilkDrop shortcut remembers the preset even while a scene is showing. */
  lastPreset: VisualId;
  show: ShowSettings;
  division: DelayDivision;
  avOffsetMs: number;
  /** Manual BPM / grid corrections, keyed by file path. */
  grids: Record<string, GridOverride>;
  /** Picture quality and frame rate. */
  visuals: VisualSettings;
}

/** Preset shown when nothing else has been chosen: the signature built-in. */
export const DEFAULT_MILK_PRESET = BUILTIN_PRESETS[0]?.entry.id ?? 'builtin:acid-lattice';

const MOTIONS: readonly MilkMotion[] = ['smooth', 'native', 'classic'];
const PRECISIONS: readonly MilkPrecision[] = ['float16', 'rgba8'];
const MESHES = Object.keys(MILK_MESH_SIZES) as MilkMesh[];
const MAX_HEIGHTS: readonly MilkQuality['maxHeight'][] = [0, 1080, 1440, 2160];
const FPS_CAPS: readonly FpsCap[] = [0, 120, 60];
/** The order on disk in beta.3 is fixed even as the current scene list changes. */
const LEGACY_SCENES = ['scene:magnetic', 'scene:orbit', 'scene:grid', 'scene:pulse'];
/** Preset ids are short ('lib:' plus 16 hex digits); longer strings did not come from the app. */
const MAX_PRESET_ID_LENGTH = 200;

/** Fresh sessions start with AUTO on and the first native scene already in view. */
/** Enough for slow Bluetooth headphones. */
export const SYNC_MAX_MS = 400;

export const DEFAULT_STATE: PersistedState = {
  version: 1,
  queue: [],
  current: -1,
  volume: 0.85,
  palette: 'acid',
  visual: `scene:${NATIVE_SCENES[0].slug}`,
  lastPreset: DEFAULT_MILK_PRESET,
  show: DEFAULT_SHOW_SETTINGS,
  division: '1/8T',
  avOffsetMs: 0,
  grids: {},
  visuals: DEFAULT_VISUAL_SETTINGS,
};

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** `value` when it is one of `allowed`, else `fallback`. */
function oneOf<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function isGrid(value: unknown): value is GridOverride {
  if (!value || typeof value !== 'object') return false;
  const g = value as Record<string, unknown>;
  return typeof g.bpm === 'number' && g.bpm > 20 && g.bpm < 400 && typeof g.offset === 'number' && typeof g.downbeat === 'number';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Checks every field of the visual settings on its own; an unknown value falls back to its default. */
export function sanitizeVisuals(raw: unknown): VisualSettings {
  const d = DEFAULT_VISUAL_SETTINGS;
  const r = record(raw);
  const q = record(r.quality);
  return {
    quality: {
      motion: oneOf(q.motion, MOTIONS, d.quality.motion),
      maxHeight: oneOf(q.maxHeight, MAX_HEIGHTS, d.quality.maxHeight),
      precision: oneOf(q.precision, PRECISIONS, d.quality.precision),
      mesh: oneOf(q.mesh, MESHES, d.quality.mesh),
      fxaa: typeof q.fxaa === 'boolean' ? q.fxaa : d.quality.fxaa,
    },
    fpsCap: oneOf(r.fpsCap, FPS_CAPS, d.fpsCap),
  };
}

function sanitizeShow(raw: unknown): ShowSettings {
  const r = record(raw);
  const d = DEFAULT_SHOW_SETTINGS;
  return {
    auto: typeof r.auto === 'boolean' ? r.auto : d.auto,
    locked: false,
    pace: oneOf(r.pace, SHOW_PACES, d.pace),
    mix: oneOf(r.mix, SHOW_MIXES, d.mix),
  };
}

function presetId(value: unknown, fallback: VisualId): VisualId {
  if (typeof value !== 'string' || value.length > MAX_PRESET_ID_LENGTH) return fallback;
  // Only the window can check a folder id, once the first scan is in.
  if (value.startsWith('lib:') && value.length > 'lib:'.length) return value;
  return BUILTIN_PRESETS.some(({ entry }) => entry.id === value) ? value : fallback;
}

function visualId(r: Record<string, unknown>): VisualId {
  if (r.visual === undefined && typeof r.scene === 'number' && Number.isInteger(r.scene)) {
    if (r.scene === LEGACY_SCENES.length) return presetId(r.milkPreset, DEFAULT_STATE.visual);
    return LEGACY_SCENES[r.scene] ?? DEFAULT_STATE.visual;
  }
  if (typeof r.visual === 'string' && NATIVE_SCENES.some(({ slug }) => r.visual === `scene:${slug}`)) return r.visual;
  return presetId(r.visual, DEFAULT_STATE.visual);
}

/** Accepts whatever was on disk and returns a valid state, falling back field by field. */
export function sanitizeState(raw: unknown): PersistedState {
  const d = DEFAULT_STATE;
  const r = record(raw);
  const grids: Record<string, GridOverride> = {};
  if (r.grids && typeof r.grids === 'object') {
    for (const [key, value] of Object.entries(r.grids as Record<string, unknown>)) if (isGrid(value)) grids[key] = value;
  }
  return {
    version: 1,
    queue: Array.isArray(r.queue) ? r.queue.filter((p): p is string => typeof p === 'string') : [],
    current: num(r.current, d.current, -1, 1e6),
    volume: num(r.volume, d.volume, 0, 1),
    palette: PALETTES.some((p) => p.id === r.palette) ? (r.palette as string) : d.palette,
    visual: visualId(r),
    lastPreset: presetId(r.lastPreset === undefined ? r.milkPreset : r.lastPreset, DEFAULT_MILK_PRESET),
    show: sanitizeShow(r.show),
    division: DELAY_DIVISIONS.includes(r.division as DelayDivision) ? (r.division as DelayDivision) : d.division,
    avOffsetMs: num(r.avOffsetMs, d.avOffsetMs, -100, SYNC_MAX_MS),
    grids,
    visuals: sanitizeVisuals(r.visuals),
  };
}
