import type { ExpandedTrack } from './file-scan.mjs';

export class AudioStreams {
  allow<T extends (string | ExpandedTrack)[]>(tracks: T): T;
  version(file: string): Promise<{ key: string; size: number } | null>;
  issue(file: string): string | null;
  release(url: string): void;
  clear(): void;
  respond(request: Request): Promise<Response>;
}
