import { afterEach, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { AudioEngine } from '../src/audio/engine';
import { DjCore, emptyDeck } from '../src/dj/dj-core';
import { createDjEngine } from '../src/dj/dj-engine';
import type { DeckId } from '../src/dj/dj-types';

const updateMixer = vi.fn();
const weights = { a: 1, b: 1 };
vi.mock('../src/dj/dj-mixer', () => ({
  createDjMixer: () => ({
    inputs: { a: {}, b: {} },
    weight: (id: DeckId) => weights[id],
    update: updateMixer, dispose: vi.fn(),
  }),
}));

afterEach(() => vi.unstubAllGlobals());

describe('Program clock', () => {
  it('reads a live stand-in, ignores the media lead and restores the media clock', () => {
    const audio = Object.create(AudioEngine.prototype) as AudioEngine;
    Object.assign(audio, {
      ctx: { currentTime: 12, baseLatency: 0.01, outputLatency: 0.02 },
      element: { currentTime: 3, duration: 19, paused: true, src: '' },
      avOffset: 0.1, clockLead: 0.4,
    });
    const clock = { position: 4, duration: 42, playing: true };
    audio.setStandIn(clock);
    expect(audio.hasTrack).toBe(true);
    expect(audio.duration).toBe(42);
    expect(audio.clockLead).toBe(0);
    expect(audio.playing).toBe(true);
    expect(audio.audiblePosition).toBeCloseTo(3.864);
    clock.position = 11;
    expect(audio.clockOffset).toBe(-1);
    audio.setStandIn(null);
    expect(audio.hasTrack).toBe(false);
    expect(audio.duration).toBe(19);
    expect(audio.playing).toBe(false);
    expect(audio.clockLead).toBe(0.4);
    expect(audio.audiblePosition).toBeCloseTo(2.464);
  });
});

describe('Deck bridge', () => {
  it('sends the moving grid to the mixer and only rewinds over laps actually played', async () => {
    const port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn(), close: vi.fn() };
    vi.stubGlobal('AudioWorkletNode', class {
      port = port;
      connect = vi.fn();
      disconnect = vi.fn();
    });
    const ctx = { audioWorklet: { addModule: vi.fn() }, currentTime: 2, sampleRate: 48000, baseLatency: 0.014 };
    const audio = { ctx, setStandIn: vi.fn() } as unknown as AudioEngine;
    const engine = await createDjEngine(audio);
    const core = new DjCore(ctx.sampleRate);
    const { a: deck, b: other } = core.decks;
    const samples = new Float32Array(96000);
    deck.load(samples, samples, { bpm: 120, offset: 0.1, downbeat: 1 }, 1.1);
    deck.play();
    const state = engine.decks.a.state;
    const onReport = vi.fn();
    engine.onReport = onReport;
    function advance(frames: number) {
      const buffer = new Float32Array(frames);
      core.render([buffer, buffer], [buffer, buffer], frames);
      const report = { time: ctx.currentTime, a: deck.state, b: other.state, endedA: 0, endedB: 0 };
      port.onmessage!({ data: structuredClone(report) });
      engine.update();
    }
    deck.loopBeats(0.25);
    advance(480);
    expect(state.audiblePosition).toBeCloseTo(1.09, 8);
    ctx.currentTime += 0.01;
    engine.update();
    expect(updateMixer).toHaveBeenLastCalledWith(120, null, 'a', expect.closeTo(1.04, 8), null);
    advance(6000);
    expect(state.audiblePosition).toBeCloseTo(1.215, 8);
    deck.loopToggle();
    deck.loopToggle();
    advance(1);
    expect(state.audiblePosition).toBeCloseTo(1.09 + 1 / 48000, 8);
    expect(onReport).toHaveBeenCalledTimes(3);
    engine.dispose();
    expect(engine.onReport).toBeNull();
  });

  it('queues commands until ready, transfers mono once, extrapolates and follows the louder playing deck', async () => {
    const sent: { method: string; args: unknown[]; ticket?: number }[] = [];
    const port = {
      postMessage: (message: typeof sent[number], transfer: Transferable[] = []) => {
        sent.push(structuredClone(message, { transfer }));
      },
      onmessage: null as ((event: { data: unknown }) => void) | null, close: vi.fn(),
    };
    const connect = vi.fn();
    vi.stubGlobal('AudioWorkletNode', class {
      port = port;
      connect = connect;
      disconnect = vi.fn();
      constructor(_context: AudioContext, name: string, options: AudioWorkletNodeOptions) {
        expect(name).toBe('subgrid-dj');
        expect(options).toMatchObject({ numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2] });
      }
    });
    const ctx = { audioWorklet: { addModule: vi.fn() }, currentTime: 1.01, state: 'running', sampleRate: 48000, baseLatency: 0.004, outputLatency: 0.01 };
    const audio = { ctx, setStandIn: vi.fn() } as unknown as AudioEngine;
    const engine = await createDjEngine(audio);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledTimes(2);
    const mono = new Float32Array(48000).fill(0.1);
    const buffer = { sampleRate: 48000, length: mono.length, duration: 1, numberOfChannels: 1, getChannelData: () => mono };
    const state = engine.decks.a.state;
    engine.decks.a.setTempo(0.08);
    const recycle = vi.fn();
    engine.decks.a.load(buffer, null, 0, recycle);
    engine.decks.a.play();
    expect(sent).toHaveLength(0);
    port.onmessage!({ data: 'ready' });
    expect(sent.map(command => command.method)).toEqual(['setTempo', 'load', 'play']);
    expect(mono.byteLength).toBe(0);
    expect(sent[1].args[0]).toBe(sent[1].args[1]);
    const returned = { returned: sent[1].ticket, channels: sent[1].args.slice(0, 2) };
    expect(sent[1].ticket).toBeGreaterThan(0);
    port.onmessage!({ data: returned });
    port.onmessage!({ data: returned });
    expect(recycle).toHaveBeenCalledOnce();
    const cached = recycle.mock.calls[0][0];
    expect(cached.numberOfChannels).toBe(1);
    expect(cached.duration).toBe(1);
    expect(cached.getChannelData(0)).toBe(sent[1].args[0]);
    const first = { ...emptyDeck(), playing: true, speed: 1.08, loaded: true, position: 0.2, duration: 1, tempo: 0.08, master: true };
    const other = { ...first, master: false, playing: false, speed: 0 };
    const report = { time: 1, a: first, b: other, endedA: 0, endedB: 0 };
    function update() {
      port.onmessage!({ data: structuredClone(report) });
      engine.update();
    }
    update();
    expect(engine.decks.a.state).toBe(state);
    expect(state.position).toBeCloseTo(0.2108);
    expect(state.audiblePosition).toBeCloseTo(0.1892);
    ctx.currentTime = 1.02;
    engine.update();
    expect(state.position).toBeCloseTo(0.2216);
    expect(engine.leading).toBe('a');
    other.playing = true;
    other.speed = 1;
    weights.b = 1.01;
    update();
    expect(engine.leading).toBe('a');
    weights.b = 1.5;
    update();
    expect(engine.leading).toBe('b');
    weights.b = 5;
    other.playing = false;
    other.speed = 0;
    engine.onEnded = vi.fn();
    report.endedB++;
    update();
    update();
    expect(engine.onEnded).toHaveBeenCalledExactlyOnceWith('b');
    expect(engine.leading).toBe('a');
    weights.a = 0;
    update();
    expect(engine.leading).toBeNull();
    engine.onError = vi.fn();
    port.onmessage!({ data: { error: 'No grid' } });
    expect(engine.onError).toHaveBeenCalledWith('No grid');
    engine.dispose();
    expect(port.close).toHaveBeenCalledOnce();
    expect(audio.setStandIn).toHaveBeenLastCalledWith(null);
  });

  it('builds a single self-contained Vite worklet, renders stereo pairs and reuses the 60 Hz report', async () => {
    // A relative base is essential under app://. A top-level import in the asset would
    // require another module fetch in the audio thread. Evaluate it with no module loader.
    const buildResult = await build({
      configFile: false, base: './', logLevel: 'silent', worker: { format: 'es' },
      build: {
        target: 'esnext', write: false, assetsInlineLimit: 0,
        rollupOptions: { input: 'src/dj/dj-engine.ts', preserveEntrySignatures: 'strict' },
      },
    });
    const result = Array.isArray(buildResult) ? buildResult[0] : buildResult;
    if (!('output' in result)) throw new Error('No output from Vite');
    const assets = result.output.filter(item => item.fileName.endsWith('.js') && item.type === 'asset');
    expect(assets).toHaveLength(1);
    const asset = assets[0];
    if (asset.type !== 'asset' || typeof asset.source !== 'string') throw new Error('Missing worklet source');
    const source = asset.source;
    expect(source).not.toMatch(/\bimport\s*[(.]/);
    const entry = result.output.find(item => item.type === 'chunk' && item.isEntry);
    if (entry?.type !== 'chunk') throw new Error('Missing page bundle');
    expect(entry.code).toContain(asset.fileName.split('/').pop());
    expect(entry.code).toContain('import.meta.url');
    const postMessage = vi.fn();
    class Processor {
      port = { postMessage, onmessage: null as ((event: { data: unknown }) => void) | null };
      process(_input: never[], _output: Float32Array[][]): boolean { return false; }
    }
    const processors: Record<string, typeof Processor> = {};
    const register = (name: string, processor: typeof Processor) => { processors[name] = processor; };
    const evaluate = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentTime', source);
    evaluate(Processor, register, 48000, 1);
    expect(Object.keys(processors).sort()).toEqual(['subgrid-crush', 'subgrid-dj', 'subgrid-roll']);
    const deck = new processors['subgrid-dj']();
    expect(postMessage).toHaveBeenCalledWith('ready');
    postMessage.mockClear();
    const left = new Float32Array(96000).fill(0.3);
    const right = new Float32Array(96000).fill(-0.4);
    deck.port.onmessage!({ data: { id: 'b', method: 'load', ticket: 27, args: [left, right, null] } });
    deck.port.onmessage!({ data: { id: 'b', method: 'play', args: [] } });
    const outputs = Array.from({ length: 2 }, () => [new Float32Array(128), new Float32Array(128)]);
    for (let i = 0; i < 375; i++) expect(deck.process([], outputs)).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(60);
    const last = postMessage.mock.calls.at(-1)![0];
    expect(last).toBe(postMessage.mock.calls[0][0]);
    expect(last.time).toBeCloseTo(1 + 128 / 48000, 6);
    expect(last.b.position).toBeCloseTo(1);
    expect(outputs[0][0][0]).toBe(0);
    expect(outputs[1][0][0]).toBeCloseTo(0.3);
    expect(outputs[1][1][0]).toBeCloseTo(-0.4);
    // Transferring only after the old reader has stopped keeps the playing deck intact.
    postMessage.mockClear();
    const mono = new Float32Array([0.5, -0.1]);
    deck.port.onmessage!({ data: { id: 'a', method: 'unload', args: [] } });
    expect(postMessage).not.toHaveBeenCalled();
    deck.port.onmessage!({ data: { id: 'b', method: 'load', ticket: 29, args: [mono, right, null] } });
    expect(postMessage).toHaveBeenCalledWith({ error: expect.stringMatching(/equal, nonzero length/) });
    expect(postMessage).toHaveBeenCalledWith({ returned: 29 });
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(deck.process([], outputs)).toBe(true);
    expect(outputs[1][0][0]).toBeCloseTo(0.3);
    expect(outputs[1][1][0]).toBeCloseTo(-0.4);
    postMessage.mockClear();
    deck.port.onmessage!({ data: { id: 'b', method: 'load', ticket: 28, args: [mono, mono, null] } });
    const [message, transfer] = postMessage.mock.calls[0];
    expect(message.returned).toBe(27);
    expect(message.channels[0]).toBe(left);
    expect(message.channels[1]).toBe(right);
    expect(transfer).toEqual([left.buffer, right.buffer]);
    deck.port.onmessage!({ data: { id: 'b', method: 'unload', args: [] } });
    expect(postMessage.mock.calls[1][0].returned).toBe(28);
    expect(postMessage.mock.calls[1][1]).toEqual([mono.buffer]);
    deck.port.onmessage!({ data: { id: 'b', method: 'unload', args: [] } });
    expect(postMessage).toHaveBeenCalledTimes(2);
  });
});
