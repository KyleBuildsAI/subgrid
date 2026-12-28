import { ANALYSIS_SAMPLE_RATE, analysisSteps, type TrackAnalysis } from './analysis-core';
import AnalysisWorker from './analysis.worker.ts?worker&inline';
import type { WorkerRequest, WorkerResponse } from './analysis.worker';
import type { LiveSnippet } from './clock-check';

/** Longest track that gets full offline analysis; longer mixes run on live analysis only. */
export const MAX_ANALYSIS_SECONDS = 30 * 60;

let worker: Worker | null = null;
// The reference is queued before its lookup on the same worker port.
let clockKey: string | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (result: never) => void; reject: (e: Error) => void; timeout: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;

// A Windows worker can be constructed successfully but never run its script.
// Check startup before giving up ownership of the mono samples. The output
// window never calls prepareAnalysisWorker and does no analysis.
let prepared = false;
let retryAfter = 0;
let boot: { ready: Promise<boolean>; finish: (ok: boolean) => void } | undefined;

export function prepareAnalysisWorker(): void {
  prepared = true;
  void available();
}

function available(): Promise<boolean> {
  if (boot) return boot.ready;
  if (worker) return Promise.resolve(true);
  if (performance.now() < retryAfter) return Promise.resolve(false);
  let finish!: (ok: boolean) => void;
  const ready = new Promise<boolean>(resolve => { finish = resolve; });
  const timeout = setTimeout(() => stopWorker(new Error('Analysis worker did not start.')), 2000);
  boot = { ready, finish(ok) {
    clearTimeout(timeout);
    boot = undefined;
    finish(ok);
  } };
  try { getWorker(); }
  catch { stopWorker(new Error('Cannot create an analysis worker.')); }
  return ready;
}

function stopWorker(error: Error): void {
  boot?.finish(false);
  if (prepared) retryAfter = performance.now() + 30000;
  clearTimeout(timer);
  // Only a lost worker is retryable. A normal analysis error stays final.
  const interrupted = new DOMException(error.message, 'AbortError');
  for (const job of pending.values()) job.reject(interrupted);
  pending.clear();
  worker?.terminate();
  worker = null;
  clockKey = undefined;
}

// Time only the job at the front of the port. Long mixes can legitimately
// take longer, but a stuck worker must not stall every later waveform.
function watchWorker(): void {
  clearTimeout(timer);
  const first = pending.values().next().value;
  if (first) timer = setTimeout(() => stopWorker(new Error('Track analysis timed out.')), first.timeout);
}

function getWorker(): Worker {
  if (worker) return worker;
  // Bundle the small worker with the player. Cold startup no longer needs
  // another file request through Electron while an entire folder is loading.
  worker = new AnalysisWorker({ name: 'track-analysis' });
  const owner = worker;
  worker.onmessage = (event: MessageEvent<WorkerResponse | 'ready'>) => {
    if (owner !== worker) return;
    if (event.data === 'ready') {
      boot?.finish(true);
      return;
    }
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    watchWorker();
    if (event.data.ok) job.resolve(event.data.result as never);
    else job.reject(new Error(event.data.error));
  };
  worker.onerror = (event) => owner === worker && stopWorker(new Error(event.message || 'Analysis worker crashed'));
  worker.onmessageerror = () => owner === worker && stopWorker(new Error('Unreadable analysis response.'));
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

/** The escape path runs the identical pipeline in short slices. Always give
 * playback and the next animation frame a chance before starting a slice. */
async function analyseLocally(mono: Float32Array, bpmHint: number | null): Promise<TrackAnalysis> {
  const work = analysisSteps(mono, ANALYSIS_SAMPLE_RATE, { bpmHint });
  for (;;) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const deadline = performance.now() + 3;
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < deadline);
  }
}

export async function analyseInWorker(mono: Float32Array, bpmHint: number | null, reference?: string): Promise<TrackAnalysis> {
  if (prepared && !await available()) return analyseLocally(mono, bpmHint);
  const result = ask<TrackAnalysis>((id) => ({ id, mono, sampleRate: ANALYSIS_SAMPLE_RATE, bpmHint, keepClock: !!reference }), mono);
  if (reference && worker) clockKey = reference;
  return result;
}

/** Cache hits have the grid but no PCM. Restore the reference lazily, only when
 * playback actually calls for clock correction. Never search a different song. */
export async function locateInWorker(
  key: string, snippet: LiveSnippet, searchSeconds: number,
  restore: () => Promise<Float32Array | null>,
): Promise<number | null> {
  // Keep the existing clock when the worker cannot accept a reference.
  if (prepared && !await available()) return null;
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
    const timeout = Math.max(15000, Math.ceil(samples.length / ANALYSIS_SAMPLE_RATE * 80));
    pending.set(id, { resolve, reject, timeout });
    if (pending.size === 1) watchWorker();
    try {
      getWorker().postMessage(request(id), [samples.buffer]);
    } catch (error) {
      stopWorker(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
