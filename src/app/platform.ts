/**
 * One interface over the Electron preload bridge and a plain-browser fallback
 * (used for development and in-browser checks).
 */

import type { ExpandedTrack } from '../../electron/file-scan.mjs';
import type { Rating, RatingChanges } from '../../electron/ratings.mjs';
import type { MilkLibraryStatus, MilkPresetBody, MilkPresetEntry, MilkPresetFailure, MilkTextureFile } from '../milk/milk-types';

export interface TrackMeta {
  title: string | null;
  artist: string | null;
  album: string | null;
  bpm: number | null;
  duration: number | null;
  codec: string | null;
  lossless: boolean | null;
  sampleRate: number | null;
  bitsPerSample: number | null;
}

export type TrackSource = ({ kind: 'path' } & ExpandedTrack) | { kind: 'url'; url: string } | { kind: 'file'; file: File };

export interface TrackVersion { key: string; size: number }
export interface AudioStream { url: string; release(): void }

export interface LaunchInfo<Source = TrackSource> {
  files: Source[];
  /** The page before this one crashed. Do not open its track again. */
  crashed: boolean;
  smoke: { outDir: string } | null;
  version: string;
}

/** What the shell knows about a newer version of the program. */
export interface UpdateStatus {
  /**
   * none: not checked yet. unreachable: the check got no answer.
   * failed: a download or install the owner asked for went wrong and can be tried again.
   */
  phase: 'none' | 'checking' | 'current' | 'unreachable' | 'available' | 'downloading' | 'ready' | 'failed';
  /** The newer version; empty while there is none. */
  version: string;
  /** The version that is running. */
  installed: string;
  /** Download progress, 0 to 100. */
  percent: number;
  /** The portable build cannot replace itself: its update opens the download page. */
  portable: boolean;
}

/** Exposed by electron/preload.cjs as window.subgrid. */
interface DesktopBridge {
  launchInfo(): Promise<LaunchInfo<ExpandedTrack>>;
  openFiles(): Promise<string[]>;
  openFolder(): Promise<ExpandedTrack[]>;
  expandPaths(paths: string[]): Promise<string[]>;
  expandTracks(paths: string[]): Promise<ExpandedTrack[]>;
  readRatings(folder: string): Promise<Record<string, Rating>>;
  writeRating(folder: string, track: string, changes: RatingChanges): Promise<Rating>;
  onRatingsFlush(callback: () => Promise<void>): void;
  pathForFile(file: File): string;
  readFile(path: string): Promise<Uint8Array>;
  trackVersion(path: string): Promise<TrackVersion | null>;
  audioStream(path: string): Promise<string | null>;
  releaseAudio(url: string): void;
  readMeta(path: string): Promise<TrackMeta | null>;
  loadState(): Promise<unknown>;
  saveState(state: unknown): Promise<void>;
  setFullscreen(on: boolean): Promise<void>;
  openOutput(): Promise<void>;
  closeOutput(): Promise<void>;
  outputReady(): void;
  onFilesOpened(callback: (tracks: ExpandedTrack[]) => void): void;
  onFullscreenChanged(callback: (on: boolean) => void): void;
  onOutputClosed(callback: () => void): void;
  /** Report the active check even if the renderer hangs before writing its report. */
  smokeStep(step: string): void;
  /** Dispatch a DOM event in the hidden output page during the desktop check. */
  smokeOutputKey(key: 'ArrowLeft' | 'ArrowRight'): Promise<boolean>;
  smokeCapture(name: string, target: 'main' | 'output'): Promise<string>;
  smokeFinish(report: unknown): Promise<void>;
  updateStatus(): Promise<UpdateStatus>;
  updateCheck(): Promise<void>;
  updateDownload(): Promise<void>;
  updateInstall(): Promise<void>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): void;
  milkStatus(): Promise<MilkLibraryStatus>;
  milkList(): Promise<MilkPresetEntry[]>;
  milkLoad(id: string): Promise<{ ok: true; body: MilkPresetBody } | { ok: false; message: string }>;
  milkTextures(names: string[]): Promise<{ name: string; bytes: Uint8Array; mime: string }[]>;
  milkChooseFolder(): Promise<MilkLibraryStatus | null>;
  milkResetFolder(): Promise<MilkLibraryStatus>;
  onMilkStatus(callback: (status: MilkLibraryStatus) => void): () => void;
  milkFailures(): Promise<MilkPresetFailure[]>;
  windowMinimize(): void;
  windowToggleMaximize(): void;
  windowClose(): void;
  onWindowMaximized(callback: (isMaximized: boolean) => void): () => void;
}

declare global {
  interface Window {
    subgrid?: DesktopBridge;
  }
}

export interface Platform {
  readonly isDesktop: boolean;
  launchInfo(): Promise<LaunchInfo>;
  pickFiles(): Promise<TrackSource[]>;
  pickFolder(): Promise<TrackSource[]>;
  sourcesFromDrop(data: DataTransfer): Promise<TrackSource[]>;
  sourcesFromPaths(paths: string[]): Promise<TrackSource[]>;
  readRatings(folder: string): Promise<Record<string, Rating>>;
  writeRating(folder: string, track: string, changes: RatingChanges): Promise<Rating>;
  onRatingsFlush?(callback: () => Promise<void>): void;
  readBytes(source: TrackSource): Promise<ArrayBuffer>;
  /** Null when the source has no stable local file identity. */
  trackVersion?(source: TrackSource): Promise<TrackVersion | null>;
  /** Keep until the media element releases the track. Seeking can need a fresh byte range. */
  audioStream?(source: TrackSource): Promise<AudioStream | null>;
  readMeta(source: TrackSource): Promise<TrackMeta | null>;
  loadState(): Promise<unknown>;
  saveState(state: unknown): void;
  setFullscreen(on: boolean): Promise<void>;
  /** Returns false when a separate output window is not available (browser). */
  openOutput(): Promise<boolean>;
  closeOutput(): Promise<void>;
  /** Output window: tells the shell the page is listening for its feature channel. */
  outputReady(): void;
  onFilesOpened(callback: (sources: TrackSource[]) => void): void;
  onFullscreenChanged(callback: (on: boolean) => void): void;
  onOutputClosed(callback: () => void): void;
  smokeCapture(name: string, target: 'main' | 'output'): Promise<string>;
  smokeFinish(report: unknown): Promise<void>;
  /** The shell looks for a newer version once per start. In the browser there never is one. */
  updateStatus(): Promise<UpdateStatus>;
  /** Looks again now; the answer arrives through onUpdateStatus. */
  updateCheck(): Promise<void>;
  /** Downloads the newer version; progress arrives through onUpdateStatus. */
  updateDownload(): Promise<void>;
  /** Closes the program, installs the downloaded version and starts it. */
  updateInstall(): Promise<void>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): void;
  /** The MilkDrop preset folder the shell found or the owner chose. Empty in the browser. */
  milkStatus(): Promise<MilkLibraryStatus>;
  milkList(): Promise<MilkPresetEntry[]>;
  /** Converted preset for an id from milkList. Rejects with the converter's message when it does not convert. */
  milkLoad(id: string): Promise<MilkPresetBody>;
  /** Image files for the texture names of a preset; names without a file are left out. */
  milkTextures(names: string[]): Promise<MilkTextureFile[]>;
  /** Null when the folder dialog is cancelled. */
  milkChooseFolder(): Promise<MilkLibraryStatus | null>;
  /** Back to auto-detection. */
  milkResetFolder(): Promise<MilkLibraryStatus>;
  /** Scan and conversion progress. Returns a function that stops listening. */
  onMilkStatus(listener: (status: MilkLibraryStatus) => void): () => void;
  /** Presets of the current folder that did not convert, with ids from milkList. Empty in the browser. */
  milkFailures(): Promise<MilkPresetFailure[]>;
  /**
   * True when the page draws the minimise / maximise / close buttons itself and the window calls
   * below act on a real window (desktop shell). False in the browser, where they do nothing.
   */
  readonly hasWindowButtons: boolean;
  /** The three window calls act on the window whose page calls them (main or output). */
  windowMinimize(): void;
  /** Maximises the window, or restores it when it is maximised. */
  windowToggleMaximize(): void;
  windowClose(): void;
  /**
   * Reports whether this page's window is maximised: once right after subscribing (never before
   * this call returns) and then on every change. Returns a function that stops listening.
   */
  onWindowMaximized(listener: (isMaximized: boolean) => void): () => void;
}

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'weba', 'webm'];

const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  weba: 'audio/webm',
  webm: 'audio/webm',
};

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isAudioName(name: string): boolean {
  return AUDIO_EXTENSIONS.includes(extensionOf(name));
}

export function mimeFor(name: string): string {
  return MIME[extensionOf(name)] ?? 'audio/*';
}

export function sourceName(source: TrackSource): string {
  const raw = source.kind === 'path' ? source.path : source.kind === 'url' ? decodeURIComponent(source.url.split('?')[0]) : source.file.name;
  const base = raw.split(/[\\/]/).pop() ?? raw;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Split a missing title out of the filename before hiding the artist in either window. */
export function trackNames(name: string, tags: Pick<TrackMeta, 'title' | 'artist'> | null, artistNames: boolean): { title: string; artist: string } {
  let title = tags?.title || name;
  let artist = tags?.artist || '';
  if (!tags?.title) {
    const split = name.search(/ [-\u2013] /);
    if (split >= 0) {
      const left = name.slice(0, split).trim();
      const right = name.slice(split + 3).trim();
      if (left && right) {
        artist ||= left;
        title = right;
      }
    }
  }
  return { title, artist: artistNames ? artist : '' };
}

export function sourceFileName(source: TrackSource): string {
  if (source.kind === 'file') return source.file.name;
  const raw = source.kind === 'path' ? source.path : source.url.split('?')[0];
  return raw.split(/[\\/]/).pop() ?? raw;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) return bytes.buffer;
  return bytes.slice().buffer as ArrayBuffer;
}

function fileStream(source: TrackSource): AudioStream | null {
  if (source.kind !== 'file') return null;
  const url = URL.createObjectURL(source.file);
  return { url, release: () => URL.revokeObjectURL(url) };
}

function desktopPlatform(bridge: DesktopBridge): Platform {
  const fromTracks = (tracks: ExpandedTrack[]): TrackSource[] => tracks.map((track) => ({ kind: 'path', ...track }));
  return {
    isDesktop: true,
    async launchInfo() {
      const launch = await bridge.launchInfo();
      return { ...launch, files: fromTracks(launch.files) };
    },
    pickFiles: async () => (await bridge.openFiles()).map((path) => ({ kind: 'path', path })),
    pickFolder: async () => fromTracks(await bridge.openFolder()),
    async sourcesFromDrop(data) {
      const paths = Array.from(data.files)
        .map((file) => bridge.pathForFile(file))
        .filter(Boolean);
      return fromTracks(await bridge.expandTracks(paths));
    },
    sourcesFromPaths: async (paths) => fromTracks(await bridge.expandTracks(paths)),
    readRatings: (folder) => bridge.readRatings(folder),
    writeRating: (folder, track, changes) => bridge.writeRating(folder, track, changes),
    onRatingsFlush: (callback) => bridge.onRatingsFlush(callback),
    trackVersion: async (source) => source.kind === 'path' ? bridge.trackVersion(source.path) : null,
    async audioStream(source) {
      if (source.kind !== 'path') return fileStream(source);
      const url = await bridge.audioStream(source.path);
      if (!url) return null;
      let released = false;
      return { url, release() {
        if (!released) bridge.releaseAudio(url);
        released = true;
      } };
    },
    async readBytes(source) {
      if (source.kind === 'path') return toArrayBuffer(await bridge.readFile(source.path));
      if (source.kind === 'file') return source.file.arrayBuffer();
      const response = await fetch(source.url);
      if (!response.ok) throw new Error(`Could not load ${source.url} (${response.status})`);
      return response.arrayBuffer();
    },
    readMeta: (source) => (source.kind === 'path' ? bridge.readMeta(source.path) : Promise.resolve(null)),
    loadState: () => bridge.loadState(),
    saveState: (state) => {
      bridge.saveState(state).catch((error: unknown) => console.error('[subgrid] could not save settings', error));
    },
    setFullscreen: (on) => bridge.setFullscreen(on),
    openOutput: async () => {
      await bridge.openOutput();
      return true;
    },
    closeOutput: () => bridge.closeOutput(),
    outputReady: () => bridge.outputReady(),
    onFilesOpened: (callback) => bridge.onFilesOpened((tracks) => callback(fromTracks(tracks))),
    onFullscreenChanged: (callback) => bridge.onFullscreenChanged(callback),
    onOutputClosed: (callback) => bridge.onOutputClosed(callback),
    smokeCapture: (name, target) => bridge.smokeCapture(name, target),
    smokeFinish: (report) => bridge.smokeFinish(report),
    updateStatus: () => bridge.updateStatus(),
    updateCheck: () => bridge.updateCheck(),
    updateDownload: () => bridge.updateDownload(),
    updateInstall: () => bridge.updateInstall(),
    onUpdateStatus: (callback) => bridge.onUpdateStatus(callback),
    milkStatus: () => bridge.milkStatus(),
    milkList: () => bridge.milkList(),
    async milkLoad(id) {
      const result = await bridge.milkLoad(id);
      if (!result.ok) throw new Error(result.message);
      return result.body;
    },
    milkTextures: async (names) => (await bridge.milkTextures(names)).map(({ name, bytes, mime }) => ({ name, bytes: toArrayBuffer(bytes), mime })),
    milkChooseFolder: () => bridge.milkChooseFolder(),
    milkResetFolder: () => bridge.milkResetFolder(),
    onMilkStatus: (listener) => bridge.onMilkStatus(listener),
    milkFailures: () => bridge.milkFailures(),
    hasWindowButtons: true,
    windowMinimize: () => bridge.windowMinimize(),
    windowToggleMaximize: () => bridge.windowToggleMaximize(),
    windowClose: () => bridge.windowClose(),
    onWindowMaximized: (listener) => bridge.onWindowMaximized(listener),
  };
}

function pickWithInput(options: { folder: boolean }): Promise<TrackSource[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = AUDIO_EXTENSIONS.map((e) => `.${e}`).join(',');
    if (options.folder) input.setAttribute('webkitdirectory', '');
    input.addEventListener('change', () => {
      resolve(
        Array.from(input.files ?? [])
          .filter((file) => isAudioName(file.name))
          .map((file) => ({ kind: 'file', file })),
      );
    });
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

const STORAGE_KEY = 'subgrid-state';

/** The browser has no preset folder: only the built-in presets exist there. */
const NO_MILK_LIBRARY: MilkLibraryStatus = { folder: null, source: 'none', total: 0, converted: 0, failed: 0, busy: false };

/**
 * A browser tab is never a maximised app window: the listener hears "not maximised" once, after
 * this call has returned as in the desktop shell, and nothing afterwards.
 */
function browserWindowMaximized(listener: (isMaximized: boolean) => void): () => void {
  let listening = true;
  queueMicrotask(() => {
    if (listening) listener(false);
  });
  return () => {
    listening = false;
  };
}

function browserPlatform(): Platform {
  const fullscreenListeners: ((on: boolean) => void)[] = [];
  document.addEventListener('fullscreenchange', () => {
    for (const listener of fullscreenListeners) listener(!!document.fullscreenElement);
  });
  return {
    isDesktop: false,
    launchInfo: async () => ({ files: [], crashed: false, smoke: null, version: 'browser' }),
    pickFiles: () => pickWithInput({ folder: false }),
    pickFolder: () => pickWithInput({ folder: true }),
    sourcesFromDrop: async (data) =>
      Array.from(data.files)
        .filter((file) => isAudioName(file.name))
        .map((file) => ({ kind: 'file', file })),
    sourcesFromPaths: async () => [],
    audioStream: async (source) => fileStream(source),
    readRatings: async () => ({}),
    writeRating: async () => { throw new Error('Saving ratings needs the desktop app.'); },
    async readBytes(source) {
      if (source.kind === 'file') return source.file.arrayBuffer();
      if (source.kind === 'url') {
        const response = await fetch(source.url);
        if (!response.ok) throw new Error(`Could not load ${source.url} (${response.status})`);
        return response.arrayBuffer();
      }
      throw new Error('Local file paths need the desktop app.');
    },
    readMeta: async () => null,
    async loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (error) {
        console.info('[subgrid] saved settings unavailable in this browser', error);
        return null;
      }
    },
    saveState(state) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (error) {
        console.info('[subgrid] could not store settings in this browser', error);
      }
    },
    async setFullscreen(on) {
      try {
        if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
        if (!on && document.fullscreenElement) await document.exitFullscreen();
      } catch (error) {
        console.info('[subgrid] fullscreen request was refused', error);
      }
    },
    openOutput: async () => false,
    closeOutput: async () => undefined,
    outputReady: () => undefined,
    onFilesOpened: () => undefined,
    onFullscreenChanged: (callback) => fullscreenListeners.push(callback),
    onOutputClosed: () => undefined,
    smokeCapture: async () => '',
    smokeFinish: async () => undefined,
    updateStatus: async () => ({ phase: 'none', version: '', installed: '', percent: 0, portable: false }),
    updateCheck: async () => undefined,
    updateDownload: async () => undefined,
    updateInstall: async () => undefined,
    onUpdateStatus: () => undefined,
    milkStatus: async () => ({ ...NO_MILK_LIBRARY }),
    milkList: async () => [],
    milkLoad: async () => {
      throw new Error('The preset folder needs the desktop app.');
    },
    milkTextures: async () => [],
    milkChooseFolder: async () => null,
    milkResetFolder: async () => ({ ...NO_MILK_LIBRARY }),
    onMilkStatus: () => () => undefined,
    milkFailures: async () => [],
    hasWindowButtons: false,
    windowMinimize: () => undefined,
    windowToggleMaximize: () => undefined,
    windowClose: () => undefined,
    onWindowMaximized: browserWindowMaximized,
  };
}

export function createPlatform(): Platform {
  return window.subgrid ? desktopPlatform(window.subgrid) : browserPlatform();
}
