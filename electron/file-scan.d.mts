export const AUDIO_EXTENSIONS: string[];
export function isAudioPath(filePath: string): boolean;
export function expandPaths(paths: string[]): Promise<string[]>;
