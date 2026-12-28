import { ANALYSIS_SAMPLE_RATE, analyseMono, transferablesOf, type TrackAnalysis } from './analysis-core';
import { findClockLead, type LiveSnippet } from './clock-check';

interface AnalyseRequest {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  bpmHint: number | null;
  keepClock: boolean;
}

interface LocateRequest {
  id: number;
  snippet: LiveSnippet;
  searchSeconds: number;
}

export type WorkerRequest = AnalyseRequest | LocateRequest | { clock: Float32Array };
export type WorkerResponse = { id: number; ok: true; result: TrackAnalysis | number | null } | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse | 'ready', transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
/** Keep only the regular player reference. A speculative or DJ analysis must never replace it. */
let track: { mono: Float32Array; sampleRate: number } | null = null;

scope.onmessage = (event) => {
  if ('clock' in event.data) {
    track = { mono: event.data.clock, sampleRate: ANALYSIS_SAMPLE_RATE };
    return;
  }
  const { id } = event.data;
  try {
    if ('snippet' in event.data) {
      scope.postMessage({ id, ok: true, result: track && findClockLead(track.mono, track.sampleRate, event.data.snippet, event.data.searchSeconds) });
      return;
    }
    const { mono, sampleRate, bpmHint } = event.data;
    if (event.data.keepClock) track = { mono, sampleRate };
    const analysis = analyseMono(mono, sampleRate, { bpmHint });
    scope.postMessage({ id, ok: true, result: analysis }, transferablesOf(analysis));
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};

// Do not transfer the first song until this script is running.
scope.postMessage('ready');
