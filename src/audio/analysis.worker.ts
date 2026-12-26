import { analyseMono, transferablesOf, type TrackAnalysis } from './analysis-core';
import { findClockLead, type LiveSnippet } from './clock-check';

interface AnalyseRequest {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  bpmHint: number | null;
}

interface LocateRequest {
  id: number;
  snippet: LiveSnippet;
  searchSeconds: number;
}

export type WorkerRequest = AnalyseRequest | LocateRequest;
export type WorkerResponse = { id: number; ok: true; result: TrackAnalysis | number | null } | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
/** The last analysed track, kept to look up what is playing: 5 MB a minute. */
let track: { mono: Float32Array; sampleRate: number } | null = null;

scope.onmessage = (event) => {
  const { id } = event.data;
  try {
    if ('snippet' in event.data) {
      scope.postMessage({ id, ok: true, result: track && findClockLead(track.mono, track.sampleRate, event.data.snippet, event.data.searchSeconds) });
      return;
    }
    const { mono, sampleRate, bpmHint } = event.data;
    track = { mono, sampleRate };
    const analysis = analyseMono(mono, sampleRate, { bpmHint });
    scope.postMessage({ id, ok: true, result: analysis }, transferablesOf(analysis));
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
