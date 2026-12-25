import { analyseMono, transferablesOf, type TrackAnalysis } from './analysis-core';

interface AnalyseRequest {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  bpmHint: number | null;
}

type AnalyseResponse = { id: number; ok: true; analysis: TrackAnalysis } | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<AnalyseRequest>) => void) | null;
  postMessage(message: AnalyseResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const { id, mono, sampleRate, bpmHint } = event.data;
  try {
    const analysis = analyseMono(mono, sampleRate, { bpmHint });
    scope.postMessage({ id, ok: true, analysis }, transferablesOf(analysis));
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
