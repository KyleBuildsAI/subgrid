import type { StagePreset } from '../app/link';
import { BUILTIN_PRESETS } from './builtin';
import type { MilkLibraryStatus, MilkPresetBody, MilkPresetData, MilkPresetEntry, MilkPresetFailure, MilkTextureFile } from './milk-types';

/** The part of the Platform the library reads presets through. */
export interface PresetSource {
  milkStatus(): Promise<MilkLibraryStatus>;
  milkList(): Promise<MilkPresetEntry[]>;
  /** Rejects with a message that can be shown to the owner when the preset does not convert. */
  milkLoad(id: string): Promise<MilkPresetBody>;
  milkTextures(names: string[]): Promise<MilkTextureFile[]>;
  milkFailures(): Promise<MilkPresetFailure[]>;
  onMilkStatus(listener: (status: MilkLibraryStatus) => void): () => void;
}

/** Only the list, its failures and the folder scan belong to the library. */
export type LibraryChange = 'entries' | 'failures' | 'status';

/** Data source and callbacks for changes reported by the desktop shell. */
export interface PresetLibraryOptions {
  source: PresetSource;
  onChange(change: LibraryChange): void;
  /** The list could not be read again after the folder or its contents changed. */
  onError(error: Error): void;
  /** Tests can supply a smaller set of built-in presets. */
  builtins?: readonly MilkPresetData[];
}

/** Characters in one line of the preset list, including the ellipsis. */
const MAX_MESSAGE_LENGTH = 160;

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** A failure reason short enough for one line of the preset list: the first line of the message, trimmed. */
export function shortMessage(message: string): string {
  const line =
    message
      .split(/\r?\n/)
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .find((part) => part.length > 0) ?? '';
  if (line.length === 0) return 'Unknown error';
  return line.length > MAX_MESSAGE_LENGTH ? `${line.slice(0, MAX_MESSAGE_LENGTH - 1).trimEnd()}…` : line;
}

/** Loads built-in and folder presets with their textures. The show owns selection and playback. */
export class PresetLibrary {
  /** Settles once the list has been read for the first time, whether or not that worked. Never rejects. */
  readonly ready: Promise<void>;

  private readonly source: PresetSource;
  private readonly options: PresetLibraryOptions;
  private readonly builtins: readonly MilkPresetData[];
  private settleReady: () => void = () => undefined;
  private started = false;
  private stopListening: (() => void) | null = null;

  private list: MilkPresetEntry[];
  private indexById = new Map<string, number>();
  private libraryStatus: MilkLibraryStatus | null = null;
  /** Presets of the folder that did not convert, as the shell lists them. */
  private shellFailures = new Map<string, string>();
  /** Presets that failed in this window: a load that was rejected, or an engine that refused or stopped one. */
  private ownFailures = new Map<string, string>();
  private failureList: MilkPresetFailure[] | null = [];

  private readTicket = 0;
  /** The newest read of the list: a read that it overtook is over when this one is. */
  private reading: { ticket: number; done: Promise<void> } | null = null;

  constructor(options: PresetLibraryOptions) {
    this.options = options;
    this.source = options.source;
    this.builtins = options.builtins ?? BUILTIN_PRESETS;
    this.list = this.builtins.map((preset) => preset.entry);
    this.reindex();
    this.ready = new Promise((resolve) => {
      this.settleReady = resolve;
    });
  }

  // ---------- List ----------

  /**
   * Reads the list for the first time and follows the shell's status from then on. Rejects when
   * the first read fails; the built-in presets work regardless.
   */
  async start(): Promise<void> {
    if (this.started) return this.ready;
    this.started = true;
    this.stopListening = this.source.onMilkStatus((status) => this.onStatus(status));
    try {
      await this.refresh();
    } finally {
      this.settleReady();
    }
  }

  dispose(): void {
    this.stopListening?.();
    this.stopListening = null;
    this.readTicket++;
  }

  /**
   * Reads status, list and failures again; call it after the preset folder changed. What could be
   * read is applied even when another part could not; then the first error is thrown. When a
   * newer read overtakes this one, its answers are the ones that apply and this call settles as
   * that read does, so whoever waits for a read always finds the newest list.
   */
  refresh(): Promise<void> {
    const ticket = ++this.readTicket;
    const done = this.read(ticket);
    // A source that reports a status from inside a read has started a newer one already.
    if (ticket === this.readTicket) this.reading = { ticket, done };
    return done;
  }

  private async read(ticket: number): Promise<void> {
    const read = <T>(call: () => Promise<T>): Promise<T> => {
      try {
        return call();
      } catch (error) {
        return Promise.reject(toError(error));
      }
    };
    const [status, list, failures] = await Promise.allSettled([read(() => this.source.milkStatus()), read(() => this.source.milkList()), read(() => this.source.milkFailures())]);
    if (ticket !== this.readTicket) {
      const newest = this.reading;
      if (newest && newest.ticket !== ticket) await newest.done;
      return;
    }
    if (list.status === 'fulfilled') this.setLibraryEntries(list.value);
    if (failures.status === 'fulfilled') this.setShellFailures(failures.value);
    if (status.status === 'fulfilled') this.setStatus(status.value);
    for (const result of [list, failures, status]) if (result.status === 'rejected') throw toError(result.reason);
  }

  /** The built-in presets, then the presets of the folder in the shell's order. */
  get entries(): readonly MilkPresetEntry[] {
    return this.list;
  }

  get status(): MilkLibraryStatus | null {
    return this.libraryStatus;
  }

  /** Every preset known to fail, with a short reason each. */
  get failures(): readonly MilkPresetFailure[] {
    if (!this.failureList) {
      const merged = new Map([...this.ownFailures, ...this.shellFailures]);
      this.failureList = Array.from(merged, ([id, message]) => ({ id, message }));
    }
    return this.failureList;
  }

  isFailed(id: string): boolean {
    return this.shellFailures.has(id) || this.ownFailures.has(id);
  }

  entry(id: string): MilkPresetEntry | null {
    const index = this.indexById.get(id);
    return index === undefined ? null : this.list[index];
  }

  /** Loads a preset with the image files its shaders sample. Rejects when it does not convert or is not in the list. */
  async load(id: string): Promise<StagePreset> {
    const builtin = this.builtins.find((preset) => preset.entry.id === id);
    if (builtin) {
      return { id, name: builtin.entry.name, body: { preset: builtin.preset, flags: builtin.flags, textures: builtin.textures }, textures: [] };
    }
    const entry = this.entry(id);
    if (!entry) throw new Error('This preset is not in the list any more.');
    const body = await this.source.milkLoad(id);
    // Asked for on every load: a random texture name stands for a different file each time.
    const textures = body.textures.length > 0 ? await this.source.milkTextures(body.textures) : [];
    return { id, name: entry.name, body, textures };
  }

  /** A stage can also discover a failure while warming a preset out of sight. */
  markFailed(id: string, message: string): MilkPresetFailure {
    const failure = { id, message: this.shellFailures.get(id) ?? shortMessage(message) };
    if (this.ownFailures.get(id) !== failure.message) {
      this.ownFailures.set(id, failure.message);
      this.failuresChanged();
    }
    return failure;
  }

  /** A successful retry clears this window's failure. The shell owns conversion failures. */
  clearFailure(id: string): void {
    if (this.ownFailures.delete(id)) this.failuresChanged();
  }

  private failuresChanged(): void {
    this.failureList = null;
    this.options.onChange('failures');
  }

  // ---------- Shell ----------

  private reindex(): void {
    this.indexById = new Map(this.list.map((entry, index) => [entry.id, index]));
  }

  private setLibraryEntries(entries: readonly MilkPresetEntry[]): void {
    this.list = [...this.builtins.map((preset) => preset.entry), ...entries];
    this.reindex();
    let forgot = false;
    for (const id of Array.from(this.ownFailures.keys())) {
      if (!this.indexById.has(id)) forgot = this.ownFailures.delete(id) || forgot;
    }
    this.options.onChange('entries');
    if (forgot) this.failuresChanged();
  }

  private setShellFailures(failures: readonly MilkPresetFailure[]): void {
    this.shellFailures = new Map(failures.map((failure) => [failure.id, shortMessage(failure.message)]));
    this.failuresChanged();
  }

  private setStatus(status: MilkLibraryStatus): void {
    this.libraryStatus = status;
    this.options.onChange('status');
  }

  /** The shell reports progress several times a second while it converts; the list is only read again when it can have changed. */
  private onStatus(status: MilkLibraryStatus): void {
    const previous = this.libraryStatus;
    this.setStatus(status);
    const listChanged = !previous || previous.folder !== status.folder || previous.source !== status.source || previous.total !== status.total;
    if (listChanged) {
      this.refresh().catch((error: unknown) => this.options.onError(toError(error)));
    } else if (previous.failed !== status.failed || previous.busy !== status.busy) {
      this.readFailures().catch((error: unknown) => this.options.onError(toError(error)));
    }
  }

  private async readFailures(): Promise<void> {
    const ticket = this.readTicket;
    const failures = await this.source.milkFailures();
    if (ticket === this.readTicket) this.setShellFailures(failures);
  }
}
