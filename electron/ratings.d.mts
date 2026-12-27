export interface Rating {
  stars: number;
  note: string;
  bpm: number | null;
}

export type RatingChanges = Partial<Rating>;

export function parseRatings(text: string): Record<string, Rating>;
export function updateRatings(text: string, folderName: string, track: string, changes: RatingChanges, date: string): string;
export function readRatings(folder: string): Promise<Record<string, Rating>>;
export function waitForRatings(page?: Promise<void>): Promise<boolean>;
export function writeRating(folder: string, track: string, changes: RatingChanges): Promise<Rating>;
