// Types for index.mjs, so TypeScript code (tests, type-checked scripts) can use the pipeline.
import type { MilkLibraryStatus, MilkPresetBody, MilkPresetEntry } from '../../src/milk/milk-types';

/** Pixel sizes of the textures a preset may ask for through texsize_<name>, by lower-case texture name. */
export type TextureSizes = Record<string, readonly [number, number]>;

export const MILK_CONVERTER_VERSION: number;

/** Converts the text of a .milk file (decoded as latin1). Throws an Error with a short message when it cannot. */
export function convertMilk(text: string, options?: { textureSizes?: TextureSizes }): Promise<MilkPresetBody>;

/** Converts one warp or composite shader; glsl is '' for an empty shader, samplers are the user samplers it declares. */
export function convertShader(shaderText: string, stage: 'warp' | 'comp', textureSizes?: TextureSizes): Promise<{ glsl: string; samplers: string[] }>;

/** Equation text with the calls the engine's EEL compiler lacks (memcpy) rewritten; other text is returned unchanged. */
export function shimEel(code: string): string;

/** True when the statements of a warp shader read the mesh-warped uv. */
export function readsMeshUv(shaderText: string): boolean;

/** Rewrites HLSL so every binary operation carries explicit parentheses; see hlsl-prepass.mjs. */
export function parenthesize(text: string, renames?: Record<string, string>): string;

/** Float literal that survives the six-decimal printing of the shader parser. */
export function preciseLiteral(literal: string): string;

export function presetId(relativePath: string): string;
export function presetCacheKey(text: string, textureSizes?: TextureSizes): string;
export function textureNameOf(samplerName: string): string;

/** [width, height] of a PNG, JPEG or BMP file, or null. */
export function imageSize(bytes: Uint8Array): [number, number] | null;

export interface MilkLibraryOptions {
  userDataDir: string;
  defaultFolder?: string | null;
  overrideFolder?: string | null;
  useSavedFolder?: boolean;
}

export class MilkLibrary {
  constructor(options: MilkLibraryOptions);
  start(): Promise<void>;
  status(): Promise<MilkLibraryStatus>;
  list(): Promise<MilkPresetEntry[]>;
  failures(): Promise<(MilkPresetEntry & { message: string })[]>;
  load(id: unknown): Promise<MilkPresetBody>;
  textures(names: unknown): Promise<{ name: string; bytes: Uint8Array; mime: string }[]>;
  chooseFolder(folder: string): Promise<MilkLibraryStatus>;
  resetFolder(): Promise<MilkLibraryStatus>;
  idle(): Promise<void>;
  dispose(): Promise<void>;
  on(event: 'status', listener: (status: MilkLibraryStatus) => void): this;
  off(event: 'status', listener: (status: MilkLibraryStatus) => void): this;
}

/** The reason a preset did not convert, as a single line of at most 160 characters. */
export function failureReason(message: unknown): string;

export interface MilkIpcOptions {
  /** The part of Electron's ipcMain the preset channels use. */
  ipcMain: { handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void };
  library: MilkLibrary;
  /** Shows the folder dialog; null when it was cancelled. */
  pickFolder: () => Promise<string | null>;
  /** Windows that receive status updates. */
  windows: () => { isDestroyed(): boolean; webContents: { send(channel: string, ...args: unknown[]): void } }[];
}

/** Registers the milk:* channels, among them milk:failures with the ids of milk:list. */
export function registerMilkIpc(options: MilkIpcOptions): void;
