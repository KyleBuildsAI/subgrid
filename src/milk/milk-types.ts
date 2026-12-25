/**
 * Shared contracts between the MilkDrop engine, the preset pipeline in the desktop shell
 * and the app. See docs/design/milkdrop-engine-and-controls.md.
 */

/** Samples per channel handed to the engine on every frame. */
export const MILK_PCM_SAMPLES = 1024;

/** Most recent audio, after effects and before the volume control. Range -1..1, newest sample last. */
export interface MilkPcm {
  left: Float32Array;
  right: Float32Array;
}

/**
 * How simulation time maps to presented frames.
 * - smooth:  simulate at MILK_TICK_RATE exactly as MilkDrop does, synthesise the frames in
 *            between with a flow-compensated blend, present at the display rate.
 * - native:  simulate once per presented frame and scale motion, decay and draw opacity so
 *            speed matches the reference rate. Experimental: many presets change character.
 * - classic: simulate and present at MILK_TICK_RATE only. The reference look.
 */
export type MilkMotion = 'smooth' | 'native' | 'classic';

/** Feedback image precision. float16 removes banding and the 8-bit decay floor. */
export type MilkPrecision = 'float16' | 'rgba8';

export type MilkMesh = 'classic' | 'high' | 'ultra';

export interface MilkQuality {
  motion: MilkMotion;
  /** Cap on the feedback image height in pixels; 0 follows the canvas. */
  maxHeight: 0 | 1080 | 1440 | 2160;
  precision: MilkPrecision;
  mesh: MilkMesh;
  fxaa: boolean;
}

export const DEFAULT_MILK_QUALITY: MilkQuality = {
  motion: 'smooth',
  maxHeight: 0,
  precision: 'float16',
  mesh: 'high',
  fxaa: false,
};

/** Warp mesh size per setting. MilkDrop 2 shipped 48x36 and allowed up to 192x144. */
export const MILK_MESH_SIZES: Record<MilkMesh, readonly [number, number]> = {
  classic: [48, 36],
  high: [96, 54],
  ultra: [128, 72],
};

/** Simulation rate the presets are tuned against: the default frame limiter of MilkDrop 2 in WACUP. */
export const MILK_TICK_RATE = 60;

/** Group name of the presets that ship inside the app. */
export const MILK_BUILTIN_GROUP = 'SUBGRID';

export interface MilkPresetEntry {
  /** Stable id: 'builtin:<slug>' or 'lib:<hash of the path relative to the preset folder>'. */
  id: string;
  /** Display name: the file name without its extension. */
  name: string;
  /** MILK_BUILTIN_GROUP, a subfolder name, or '' for the root of the preset folder. */
  group: string;
}

/** Facts about a preset that change how the engine presents it. */
export interface MilkPresetFlags {
  hasWarpShader: boolean;
  hasCompShader: boolean;
  /** The warp shader builds its own coordinates and never reads the mesh uv, so flow interpolation must fall back to a crossfade. */
  warpIgnoresMeshUv: boolean;
}

/** Converted preset in butterchurn 3 raw-EEL form: version, baseVals, *_eqs_eel, waves, shapes, warp, comp. */
export type MilkPresetJson = Record<string, unknown>;

/** Everything about a converted preset except where it sits in the list. */
export interface MilkPresetBody {
  preset: MilkPresetJson;
  flags: MilkPresetFlags;
  /** Names of the image textures its shaders sample, lower case, without the fw_/fc_/pw_/pc_ prefix. */
  textures: string[];
}

export interface MilkPresetData extends MilkPresetBody {
  entry: MilkPresetEntry;
}

export interface MilkTextureFile {
  /** Lower-case name without extension, as shaders refer to it. */
  name: string;
  bytes: ArrayBuffer;
  mime: string;
}

export interface MilkLibraryStatus {
  /** Preset folder in use, or null when none was found or chosen. */
  folder: string | null;
  source: 'wacup' | 'custom' | 'none';
  /** Presets found in the folder. */
  total: number;
  /** Presets converted and cached so far. */
  converted: number;
  /** Presets that could not be converted. */
  failed: number;
  /** True while the background conversion is still running. */
  busy: boolean;
}

export interface MilkStats {
  /** Feedback image size in pixels. */
  width: number;
  height: number;
  meshWidth: number;
  meshHeight: number;
  /** Simulation ticks and presented frames over the last second. */
  ticksPerSecond: number;
  framesPerSecond: number;
  /** Mean main-thread cost of a tick and of a presented frame, in milliseconds. */
  tickMs: number;
  frameMs: number;
}

/** Limit on presented frames per second; 0 follows the display. */
export type FpsCap = 0 | 120 | 60;

/** Everything the VISUALS menu controls. Persisted with the rest of the app state. */
export interface VisualSettings {
  quality: MilkQuality;
  fpsCap: FpsCap;
}

export const DEFAULT_VISUAL_SETTINGS: VisualSettings = {
  quality: DEFAULT_MILK_QUALITY,
  fpsCap: 0,
};

/** A preset that could not be converted, or that the engine refused or stopped running. */
export interface MilkPresetFailure {
  /** Id of the entry in the preset list. */
  id: string;
  /** Short reason, fit to show to the owner. */
  message: string;
}
