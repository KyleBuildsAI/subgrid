import { DELAY_DIVISIONS, type DelayDivision } from '../audio/engine';
import type { GridOverride } from '../audio/features';
import { MAX_BPM } from '../audio/tempo';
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
  /** Each queue entry can come from a different folder, even for the same song. */
  folders: (string | null)[];
  rateSongs: boolean;
  artistNames: boolean;
  infoOnStage: boolean;
  infoInOutput: boolean;
  current: number;
  volume: number;
  palette: string;
  visual: VisualId;
  /** The MilkDrop shortcut remembers the preset even while a scene is showing. */
  lastPreset: VisualId;
  show: ShowSettings;
  division: DelayDivision;
  /** Previous single calibration, consumed once when the playback endpoint is known. */
  avOffsetMs: number;
  avOffsetsByDevice: Record<string, number>;
  /** Manual BPM / grid corrections, keyed by file path. */
  grids: Record<string, GridOverride>;
  hotCues: Record<string, (number | null)[]>;
  phonesDevice: string | null;
  dj: unknown;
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

/** Enough for slow Bluetooth headphones. */
export const SYNC_MAX_MS = 400;

/** Fresh sessions start with AUTO on and the first native scene already in view. */
export const DEFAULT_STATE: PersistedState = {
  version: 1,
  queue: [],
  folders: [],
  rateSongs: false,
  artistNames: true,
  infoOnStage: true,
  infoInOutput: false,
  current: -1,
  volume: 0.85,
  palette: 'acid',
  visual: `scene:${NATIVE_SCENES[0].slug}`,
  lastPreset: DEFAULT_MILK_PRESET,
  show: DEFAULT_SHOW_SETTINGS,
  division: '1/8T',
  avOffsetMs: 0,
  avOffsetsByDevice: {},
  grids: {},
  hotCues: {},
  phonesDevice: null,
  dj: null,
  visuals: DEFAULT_VISUAL_SETTINGS,
};

export const MAX_DJ_SECONDS = 20 * 60;
const MAX_CUE_FILES = 2000;
/** Up to beta.11 a deck had eight pads. The points on E to H stay in the file although no pad shows them. */
const SAVED_CUES = 8;

function cuePads(value: unknown): (number | null)[] | null {
  if (!Array.isArray(value)) return null;
  const pads = Array.from({ length: SAVED_CUES }, (_, index) => {
    const time: unknown = value[index];
    return typeof time === 'number' && time >= 0 && time <= MAX_DJ_SECONDS ? time : null;
  });
  return pads.some((pad) => pad !== null) ? pads : null;
}

/**
 * File paths retain insertion order on disk. Move an edited song to the newest end. Only the edited pads are taken over:
 * the same song can lie on both decks, and the other one may know points that this one does not.
 */
export function rememberHotCues(files: PersistedState['hotCues'], path: string, cues: readonly (number | null)[], edited: readonly number[]): void {
  if (!path.trim() || path === '__proto__') return;
  const saved = files[path] ?? [];
  const pads = cuePads(Array.from({ length: SAVED_CUES }, (_, index) => edited.includes(index) ? cues[index] : saved[index]));
  delete files[path];
  if (!pads) return;
  files[path] = pads;
  const paths = Object.keys(files);
  if (paths.length > MAX_CUE_FILES) delete files[paths[0]];
}

function sanitizeCues(raw: unknown): PersistedState['hotCues'] {
  const files: PersistedState['hotCues'] = {};
  if (Array.isArray(raw)) return files;
  const entries = Object.entries(record(raw));
  let count = 0;
  for (let index = entries.length - 1; index >= 0 && count < MAX_CUE_FILES; index--) {
    const [path, value] = entries[index];
    const pads = cuePads(value);
    if (pads && path.trim() && path !== '__proto__') {
      files[path] = pads;
      count++;
    }
  }
  return Object.fromEntries(Object.entries(files).reverse());
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** The two system aliases can point to different equipment from one moment to the next. */
export function isPlaybackDeviceId(id: string): boolean {
  return !!id.trim() && id.length <= 512 && id !== 'default' && id !== 'communications' && !(id in Object.prototype);
}

function sanitizeOffsets(raw: unknown): Record<string, number> {
  const offsets: Record<string, number> = {};
  if (Array.isArray(raw)) return offsets;
  for (const [id, ms] of Object.entries(record(raw))) {
    if (isPlaybackDeviceId(id) && typeof ms === 'number' && Number.isFinite(ms)) offsets[id] = num(ms, 0, -100, SYNC_MAX_MS);
  }
  return offsets;
}

/** `value` when it is one of `allowed`, else `fallback`. */
function oneOf<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function isGrid(value: unknown): value is GridOverride {
  if (!value || typeof value !== 'object') return false;
  const g = value as Record<string, unknown>;
  return typeof g.bpm === 'number' && g.bpm > 20 && g.bpm <= MAX_BPM && typeof g.offset === 'number' && typeof g.downbeat === 'number';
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
  const paths: unknown[] = Array.isArray(r.queue) ? r.queue : [];
  const savedFolders: unknown[] = Array.isArray(r.folders) ? r.folders : [];
  const queue: string[] = [];
  const folders: (string | null)[] = [];
  let current = d.current;
  for (const [index, path] of paths.entries()) {
    if (typeof path !== 'string' || !path.trim()) continue;
    if (index === r.current) current = queue.length;
    const folder = savedFolders[index];
    queue.push(path);
    folders.push(typeof folder === 'string' && folder.trim() ? folder : null);
  }
  const grids: Record<string, GridOverride> = {};
  if (r.grids && typeof r.grids === 'object') {
    for (const [key, value] of Object.entries(r.grids as Record<string, unknown>)) if (isGrid(value)) grids[key] = value;
  }
  const avOffsetsByDevice = sanitizeOffsets(r.avOffsetsByDevice);
  return {
    version: 1,
    queue,
    folders,
    rateSongs: typeof r.rateSongs === 'boolean' ? r.rateSongs : d.rateSongs,
    artistNames: typeof r.artistNames === 'boolean' ? r.artistNames : d.artistNames,
    infoOnStage: typeof r.infoOnStage === 'boolean' ? r.infoOnStage : d.infoOnStage,
    infoInOutput: typeof r.infoInOutput === 'boolean' ? r.infoInOutput : d.infoInOutput,
    current,
    volume: num(r.volume, d.volume, 0, 1),
    palette: PALETTES.some((p) => p.id === r.palette) ? (r.palette as string) : d.palette,
    visual: visualId(r),
    lastPreset: presetId(r.lastPreset === undefined ? r.milkPreset : r.lastPreset, DEFAULT_MILK_PRESET),
    show: sanitizeShow(r.show),
    division: DELAY_DIVISIONS.includes(r.division as DelayDivision) ? (r.division as DelayDivision) : d.division,
    avOffsetMs: Object.keys(avOffsetsByDevice).length ? 0 : num(r.avOffsetMs, d.avOffsetMs, -100, SYNC_MAX_MS),
    avOffsetsByDevice,
    grids,
    hotCues: sanitizeCues(r.hotCues),
    phonesDevice: typeof r.phonesDevice === 'string' && r.phonesDevice.trim() && r.phonesDevice.length <= 512 ? r.phonesDevice : null,
    dj: r.dj && typeof r.dj === 'object' && !Array.isArray(r.dj) ? r.dj : null,
    visuals: sanitizeVisuals(r.visuals),
  };
}
