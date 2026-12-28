import type { ExpandedTrack } from './file-scan.mjs';

export function operatorWindow(area: { width: number; height: number }): { width: number; height: number; minWidth: number; minHeight: number };
export function operatorScale(width: number, height: number): number;
export function openTracks(argv: string[], cwd: string, excluded: string[]): Promise<ExpandedTrack[]>;
export class OpenRequests {
  constructor(excluded: string[], deliver: (files: ExpandedTrack[]) => void);
  add(argv: string[], cwd: string): Promise<void>;
  take(): Promise<ExpandedTrack[]>;
  reset(): void;
}
export function manualUpdate(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, resources?: string): boolean;
