import { ANALYSIS_SAMPLE_RATE, type TrackAnalysis } from './analysis-core';

/** Longest track that gets full offline analysis; longer mixes run on live analysis only. */
export const MAX_ANALYSIS_SECONDS = 30 * 60;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (a: TrackAnalysis) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; analysis?: TrackAnalysis; error?: string }>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    if (event.data.ok && event.data.analysis) job.resolve(event.data.analysis);
    else job.reject(new Error(event.data.error ?? 'Analysis failed'));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || 'Analysis worker crashed');
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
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

export function analyseInWorker(mono: Float32Array, bpmHint: number | null): Promise<TrackAnalysis> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, mono, sampleRate: ANALYSIS_SAMPLE_RATE, bpmHint }, [mono.buffer]);
  });
}
