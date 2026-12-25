import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_PRESETS } from '../src/milk/builtin';

// The entry point deliberately hides these internals. Exercise their real prototypes,
// replacing only GPU submission and the worker message boundary.
const modules = import.meta.glob<{ default: { prototype: object } }>([
  '../vendor/butterchurn/src/visualizer.js',
  '../vendor/butterchurn/src/rendering/renderer.js',
  '../vendor/butterchurn/src/equations/presetCompiler.js',
], { eager: true });
const vendor = (file: string) => modules['../vendor/butterchurn/src/' + file + '.js'].default;

interface Preset {
  globalPools: Record<string, Record<string, { value: number }>>;
}

const rng = { random: () => 0.25 };
function compiler() {
  const Compiler = vendor('equations/presetCompiler') as unknown as new (random: typeof rng) => {
    compile(source: object): Promise<Preset>;
  };
  return new Compiler(rng);
}

interface Program {
  pending?: { program: string };
  shaderProgram?: string;
}

function setup() {
  const events: string[] = [];
  let ready = false;
  const shader = (name: string) => ({
    start() {
      events.push('submit ' + name);
      return { pending: { program: name } };
    },
    cancel() { events.push('cancel ' + name); },
    finish(built: Program) {
      events.push('finish ' + name);
      delete built.pending;
      built.shaderProgram = name;
    },
  });
  const gl = {
    isContextLost: () => false,
    getProgramParameter(name: string, key: number) {
      expect(key).toBe(1);
      events.push('poll ' + name);
      return ready;
    },
    deleteProgram(name: string) { events.push('delete ' + name); },
  };
  const blendPattern = { generate: vi.fn() };
  const globals = { bass: 1, mid: 1, treb: 1, bass_att: 1, mid_att: 1, treb_att: 1, frame: 0, time: 0, fps: 60 };
  const params = { mesh_width: 4, mesh_height: 3, aspectx: 1, aspecty: 1, texsizeX: 64, texsizeY: 36 };
  interface Load {
    runner: { runFrameEquations(globals: object): { zoom: number } };
  }
  const renderer = Object.assign(Object.create(vendor('rendering/renderer').prototype) as object, {
    gl, rng, ...params, blendPattern, preset: { baseVals: { wave_mode: 4 } },
    getGlobalVars: () => globals, getParams: () => params,
    warpShader: shader('warp'), compShader: shader('comp'),
    parallelCompile: { COMPLETION_STATUS_KHR: 1 },
    startedLoad: null as Load | null, pendingPreset: null as Load | null,
  });
  const stage = Object.assign(Object.create(vendor('visualizer').prototype) as object, { gl, renderer }) as unknown as {
    usePresetAsync(preset: Preset, seconds: number): Promise<boolean>;
    cancelStartedLoad(): void;
  };
  return { events, renderer, globals, stage, link: () => { ready = true; } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The async fake clock also fires zero-delay tasks posted by a promise continuation.
async function advanceOneTask(): Promise<void> {
  vi.advanceTimersToNextTimer();
  await Promise.resolve();
}

describe('MilkDrop preset tasks', () => {
  it.each(BUILTIN_PRESETS)('initializes and advances $entry.name on a prepared deck', async (body) => {
    const preset = await compiler().compile(body.preset);
    const { stage, renderer, globals, link } = setup();
    link();
    expect(await stage.usePresetAsync(preset, 0)).toBe(true);
    const frame = renderer.pendingPreset?.runner.runFrameEquations(globals);
    expect(Number.isFinite(frame?.zoom)).toBe(true);
  });

  it('keeps q resets and active shape and wave values intact, without building unused shape pools or cut meshes', async () => {
    const source = {
      baseVals: { zoom: 1 }, init_eqs_eel: 'q1=5;', frame_eqs_eel: 'q1=q1+1; zoom=zoom+q1;',
      shapes: [{ baseVals: { enabled: 1, x: 0.25 }, init_eqs_eel: 'x=0.7;' }],
      waves: [{ baseVals: { enabled: 1, r: 0.75 }, init_eqs_eel: 'r=0.3;' }],
    };
    const preset = await compiler().compile(source);
    const { stage, renderer, globals, link } = setup();
    link();
    expect(await stage.usePresetAsync(preset, 0)).toBe(true);
    const pools = preset.globalPools;
    expect(pools.shapePerFrame0.x.value).toBe(0.25);
    expect(pools.wavePerFrame0.r.value).toBe(0.75);
    expect(pools.shapePerFrame1).toBeUndefined();
    expect(pools.perFrame.old_wave_mode.value).toBe(4);
    expect(renderer.blendPattern.generate).not.toHaveBeenCalled();
    expect(renderer.pendingPreset?.runner.runFrameEquations(globals).zoom).toBe(7);
    expect(renderer.pendingPreset?.runner.runFrameEquations(globals).zoom).toBe(7);
    expect(pools.perFrame.old_wave_mode.value).toBe(4);
    expect(source.baseVals).toEqual({ zoom: 1 });
  });

  it('submits in a fresh task, then waits for both parallel links and resolves each in a separate task', async () => {
    const preset = await compiler().compile({ baseVals: {} });
    const { stage, renderer, events, link } = setup();
    vi.useFakeTimers();
    const load = stage.usePresetAsync(preset, 0);
    expect(events).toEqual([]);
    await advanceOneTask();
    expect(events).toEqual(['submit warp', 'submit comp']);
    await advanceOneTask();
    expect(events.slice(2)).toEqual(['poll warp']);
    link();
    await advanceOneTask();
    expect(events.slice(3)).toEqual(['poll warp', 'poll comp', 'finish warp']);
    expect(renderer.pendingPreset).toBeNull();
    await advanceOneTask();
    expect(await load).toBe(true);
    expect(events.at(-1)).toBe('finish comp');
    expect(renderer.pendingPreset).toBeTruthy();
  });

  it.each([0, 1, 2])('can be cancelled after %i tasks with neither a leaked program nor a pending preset', async (tasks) => {
    const preset = await compiler().compile({ baseVals: {} });
    const { stage, renderer, events, link } = setup();
    vi.useFakeTimers();
    link();
    const load = stage.usePresetAsync(preset, 0);
    for (let i = 0; i < tasks; i++) await advanceOneTask();
    stage.cancelStartedLoad();
    await vi.runAllTimersAsync();
    expect(await load).toBe(false);
    expect(renderer.pendingPreset).toBeNull();
    expect(events.slice(-2)).toEqual(tasks === 0 ? [] : [tasks === 1 ? 'cancel warp' : 'delete warp', 'cancel comp']);
  });

  it('routes concurrent compilations through a single worker and reports bad EEL without losing the next request', async () => {
    const [loadWorker] = Object.values(import.meta.glob('../vendor/butterchurn/src/equations/equation.worker.js'));
    const responses: unknown[] = [];
    const scope = {
      postMessage: (data: unknown, transfer: Transferable[] = []) => responses.push(structuredClone(data, { transfer })),
      onmessage: null as ((event: { data: unknown }) => void) | null,
    };
    vi.stubGlobal('self', scope);
    await loadWorker();
    let workers = 0;
    class WorkerStub {
      onmessage!: (event: { data: unknown }) => void;
      constructor() { workers++; }
      postMessage(data: unknown) {
        scope.onmessage?.({ data: structuredClone(data) });
        queueMicrotask(() => this.onmessage({ data: responses.pop() }));
      }
    }
    vi.stubGlobal('Worker', WorkerStub);
    const bad = compiler().compile({ baseVals: {}, init_eqs_eel: 'q1=);' });
    const good = compiler().compile({ baseVals: { zoom: 2 } });
    await expect(bad).rejects.toThrow('Preset equations did not compile');
    expect((await good).globalPools.perFrame.zoom.value).toBe(2);
    expect(workers).toBe(1);
  });
});
