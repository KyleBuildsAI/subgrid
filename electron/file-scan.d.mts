import type { RatingChanges } from './ratings.mjs';

export interface ExpandedTrack {
  path: string;
  folder?: string;
}

export const AUDIO_EXTENSIONS: string[];
export function isAudioPath(filePath: string): boolean;
export function expandPaths(paths: string[]): Promise<string[]>;
export function expandTracks(paths: string[]): Promise<ExpandedTrack[]>;
export function ratingsFolder(requested: unknown): Promise<string>;
export function validateRating(folder: string, requested: unknown, changes: unknown): { track: string; rating: RatingChanges };
