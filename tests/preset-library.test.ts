import { describe, expect, it } from 'vitest';
import type { MilkLibraryStatus, MilkPresetBody, MilkPresetData, MilkPresetEntry, MilkPresetFailure, MilkTextureFile } from '../src/milk/milk-types';
import { PresetLibrary, shortMessage, type LibraryChange, type PresetSource } from '../src/milk/preset-library';

const FLAGS = { hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false };

function body(textures: string[] = []): MilkPresetBody {
  return { preset: { version: 2 }, flags: FLAGS, textures };
}

function builtin(slug: string): MilkPresetData {
  return { entry: { id: `builtin:${slug}`, name: slug, group: 'SUBGRID' }, ...body() };
}

const BUILTINS = [builtin('one'), builtin('two')];

function entry(name: string, group = ''): MilkPresetEntry {
  return { id: `lib:${name}`, name, group };
}

function status(total: number, overrides: Partial<MilkLibraryStatus> = {}): MilkLibraryStatus {
  return { folder: 'C:\\presets', source: 'custom', total, converted: total, failed: 0, busy: false, ...overrides };
}

/** A preset folder as the shell presents it, with the calls the library made. */
class FakeSource implements PresetSource {
  entries: MilkPresetEntry[] = [];
  failures: MilkPresetFailure[] = [];
  /** Ids whose load is rejected, with the converter's message. */
  rejected = new Map<string, string>();
  textureNames = new Map<string, string[]>();
  loads: string[] = [];
  textureCalls: string[][] = [];
  listCalls = 0;
  failureCalls = 0;
  /** While true, the answers to status, list and failures wait for releaseReads(). */
  holdReads = false;
  private readonly heldReads: (() => void)[] = [];
  private listener: ((status: MilkLibraryStatus) => void) | null = null;

  private answer(): Promise<void> {
    return this.holdReads ? new Promise((resolve) => this.heldReads.push(resolve)) : Promise.resolve();
  }

  /** Lets the oldest `count` held answers through, in the order they were asked for. */
  releaseReads(count: number): void {
    for (const release of this.heldReads.splice(0, count)) release();
  }

  milkStatus = async (): Promise<MilkLibraryStatus> => {
    await this.answer();
    return status(this.entries.length, { failed: this.failures.length });
  };

  milkList = async (): Promise<MilkPresetEntry[]> => {
    this.listCalls++;
    await this.answer();
    return this.entries.slice();
  };

  milkLoad = async (id: string): Promise<MilkPresetBody> => {
    this.loads.push(id);
    const message = this.rejected.get(id);
    if (message !== undefined) throw new Error(message);
    return body(this.textureNames.get(id) ?? []);
  };

  milkTextures = async (names: string[]): Promise<MilkTextureFile[]> => {
    this.textureCalls.push(names);
    return names.map((name) => ({ name, bytes: new ArrayBuffer(4), mime: 'image/png' }));
  };

  milkFailures = async (): Promise<MilkPresetFailure[]> => {
    this.failureCalls++;
    await this.answer();
    return this.failures.slice();
  };

  onMilkStatus = (listener: (status: MilkLibraryStatus) => void): (() => void) => {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  };

  emit(next: MilkLibraryStatus): void {
    this.listener?.(next);
  }
}

function rig(entries: MilkPresetEntry[] = []) {
  const source = new FakeSource();
  source.entries = entries;
  const changes: LibraryChange[] = [];
  const errors: string[] = [];
  const library = new PresetLibrary({
    source,
    builtins: BUILTINS,
    onChange: (change) => changes.push(change),
    onError: (error) => errors.push(error.message),
  });
  return { source, library, changes, errors };
}

/** Lets the promise chains of a status event run out. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const ids = (list: readonly { id: string }[]): string[] => list.map((item) => item.id);

describe('shortMessage', () => {
  it('keeps the first line that says something, on one line', () => {
    expect(shortMessage('\n  warp shader:   unknown\ttype  \nline two')).toBe('warp shader: unknown type');
  });

  it('cuts a long message and never returns nothing', () => {
    const long = shortMessage('x'.repeat(500));
    expect(long.length).toBe(160);
    expect(long.endsWith('…')).toBe(true);
    expect(shortMessage('  \n ')).toBe('Unknown error');
  });
});

describe('PresetLibrary list', () => {
  it('lists the built-in presets first, then the folder in the order of the shell', async () => {
    const { library } = rig([entry('b'), entry('a'), entry('c', 'misc')]);
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two']);
    await library.start();
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two', 'lib:b', 'lib:a', 'lib:c']);
    expect(library.entry('lib:a')).toEqual(entry('a'));
    expect(library.entry('lib:gone')).toBeNull();
    expect(library.status?.total).toBe(3);
  });

  it('reads the list again when the status names another folder, and only the failures while a folder converts', async () => {
    const { library, source } = rig([entry('a')]);
    await library.start();
    expect(source.listCalls).toBe(1);

    source.failures = [{ id: 'lib:a', message: 'comp shader: unknown type' }];
    source.emit(status(1, { busy: true, converted: 0, failed: 1 }));
    await settle();
    expect(source.listCalls).toBe(1);
    expect(library.failures).toEqual([{ id: 'lib:a', message: 'comp shader: unknown type' }]);

    source.entries = [entry('x'), entry('y')];
    source.failures = [];
    source.emit(status(2, { folder: 'D:\\other' }));
    await settle();
    expect(source.listCalls).toBe(2);
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two', 'lib:x', 'lib:y']);
    expect(library.failures).toEqual([]);
  });

  it('is not ready before the newest read is in when a status event overtakes the first read', async () => {
    const { library, source } = rig([entry('a'), entry('b'), entry('c')]);
    source.holdReads = true;
    const started = library.start();
    const loading = library.ready.then(() => library.load('lib:c'));
    let ready = false;
    void library.ready.then(() => {
      ready = true;
    });
    // The shell finishes its scan while the page is asking: it publishes its status, then answers the first read.
    source.emit(status(3));
    source.releaseReads(3);
    await settle();
    expect(ready).toBe(false);
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two']);

    source.holdReads = false;
    source.releaseReads(3);
    await started;
    await library.ready;
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two', 'lib:a', 'lib:b', 'lib:c']);
    // The preset of the last session is in the list by the time it is looked up.
    expect((await loading).id).toBe('lib:c');
  });

  it('fails the first read when the read that overtook it fails', async () => {
    const { library, source, errors } = rig([entry('a')]);
    source.holdReads = true;
    const started = library.start();
    // The list of the first read is on its way; the read that the status event starts cannot get it.
    source.milkList = async () => {
      throw new Error('folder unreadable');
    };
    source.emit(status(1));
    source.holdReads = false;
    source.releaseReads(5);
    await expect(started).rejects.toThrow('folder unreadable');
    await library.ready;
    expect(errors).toEqual(['folder unreadable']);
  });

  it('keeps the built-in presets and reports the error when the shell cannot be read', async () => {
    const { library, source } = rig([entry('a')]);
    source.milkList = () => Promise.reject(new Error('channel closed'));
    await expect(library.start()).rejects.toThrow('channel closed');
    await library.ready;
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two']);
    expect((await library.load('builtin:two')).id).toBe('builtin:two');
  });

  it('applies the list even when the failures cannot be read', async () => {
    const { library, source } = rig([entry('a')]);
    source.milkFailures = () => {
      throw new TypeError('milkFailures is not a function');
    };
    await expect(library.start()).rejects.toThrow('milkFailures is not a function');
    expect(ids(library.entries)).toEqual(['builtin:one', 'builtin:two', 'lib:a']);
  });

  it('reports a failed read after a status event through onError', async () => {
    const { library, source, errors } = rig([entry('a')]);
    await library.start();
    source.milkList = () => Promise.reject(new Error('channel closed'));
    source.emit(status(5, { folder: 'D:\\other' }));
    await settle();
    expect(errors).toEqual(['channel closed']);
  });
});

describe('PresetLibrary loading', () => {
  it('loads a built-in preset without asking the shell', async () => {
    const { library, source } = rig();
    await library.start();
    const preset = await library.load('builtin:two');
    expect(preset).toMatchObject({ id: 'builtin:two', name: 'two', textures: [] });
    expect(source.loads).toEqual([]);
  });

  it('asks for the textures of a folder preset on every load', async () => {
    const { library, source } = rig([entry('a')]);
    source.textureNames.set('lib:a', ['rand03', 'clouds']);
    await library.start();
    const first = await library.load('lib:a');
    await library.load('lib:a');
    expect(first.name).toBe('a');
    expect(first.textures.map((texture) => texture.name)).toEqual(['rand03', 'clouds']);
    expect(source.textureCalls).toEqual([
      ['rand03', 'clouds'],
      ['rand03', 'clouds'],
    ]);
  });

  it('does not ask for textures a preset does not have', async () => {
    const { library, source } = rig([entry('a')]);
    await library.start();
    await library.load('lib:a');
    expect(source.textureCalls).toEqual([]);
  });

  it('rejects a preset that is not in the list', async () => {
    const { library, source } = rig([entry('a')]);
    await library.start();
    await expect(library.load('lib:elsewhere')).rejects.toThrow('not in the list');
    expect(source.loads).toEqual([]);
  });
});

describe('PresetLibrary failures', () => {
  it('reports a conversion error to the show without choosing a replacement', async () => {
    const { library, source } = rig([entry('a'), entry('b')]);
    source.rejected.set('lib:a', 'Could not read the preset.');
    await library.start();
    await expect(library.load('lib:a')).rejects.toThrow('Could not read the preset.');
    expect(source.loads).toEqual(['lib:a']);
  });

  it('forgets marks on retry and when a preset leaves the folder', async () => {
    const { library, source, changes } = rig([entry('a'), entry('b')]);
    await library.start();
    changes.length = 0;
    library.markFailed('lib:a', 'Could not load.');
    library.markFailed('lib:b', 'Could not load.');
    library.clearFailure('lib:a');
    expect(changes).toEqual(['failures', 'failures', 'failures']);
    expect(library.isFailed('lib:a')).toBe(false);
    expect(library.isFailed('lib:b')).toBe(true);

    source.entries = [entry('x')];
    await library.refresh();
    expect(library.entry('lib:b')).toBeNull();
    expect(library.failures).toEqual([]);
  });
});
