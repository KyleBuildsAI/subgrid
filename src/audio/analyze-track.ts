import { ANALYSIS_SAMPLE_RATE, type TrackAnalysis } from './analysis-core';
import type { WorkerRequest, WorkerResponse } from './analysis.worker';
import type { LiveSnippet } from './clock-check';

/** Longest track that gets full offline analysis; longer mixes run on live analysis only. */
export const MAX_ANALYSIS_SECONDS = 30 * 60;

let worker: Worker | null = null;
// The reference is queued before its lookup on the same worker port.
let clockKey: string | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (result: never) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    if (event.data.ok) job.resolve(event.data.result as never);
    else job.reject(new Error(event.data.error));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || 'Analysis worker crashed');
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
    clockKey = undefined;
  };
  return worker;
}

/** Decodes any browser-supported audio file, resampled to the analysis rate and summed to mono. */
export async function decodeToMono(bytes: ArrayBuffer): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, ANALYSIS_SAMPLE_RATE);
  const buffer = await ctx.decodeAudioData(bytes);
  const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) mono[i] += data[i];
  }
  if (buffer.numberOfChannels > 1) {
    const scale = 1 / buffer.numberOfChannels;
    for (let i = 0; i < mono.length; i++) mono[i] *= scale;
  }
  return mono;
}

export function analyseInWorker(mono: Float32Array, bpmHint: number | null, reference?: string): Promise<TrackAnalysis> {
  const result = ask<TrackAnalysis>((id) => ({ id, mono, sampleRate: ANALYSIS_SAMPLE_RATE, bpmHint, keepClock: !!reference }), mono);
  if (reference) clockKey = reference;
  return result;
}

/** Cache hits have the grid but no PCM. Restore the reference lazily, only when
 * playback actually calls for clock correction. Never search a different song. */
export async function locateInWorker(
  key: string, snippet: LiveSnippet, searchSeconds: number,
  restore: () => Promise<Float32Array | null>,
): Promise<number | null> {
  if (clockKey !== key) {
    const clock = await restore();
    if (!clock) return null;
    getWorker().postMessage({ clock }, [clock.buffer]);
    clockKey = key;
  }
  return ask((id) => ({ id, snippet, searchSeconds }), snippet.samples);
}

function ask<Result>(request: (id: number) => WorkerRequest, samples: Float32Array): Promise<Result> {
  const id = nextId++;
  return new Promise<Result>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage(request(id), [samples.buffer]);
  });
}
