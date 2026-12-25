/** What the rest of the app knows about the native scenes without loading three.js. */
export interface SceneInfo {
  /** Stable name for saved state and ids: 'scene:<slug>'. Never change or reuse one. */
  slug: string;
  /** Name on the screen. */
  name: string;
  /** How hard the scene hits, 0 (calm) to 1. AUTO matches it to the music. */
  energy: number;
}

/** The native scenes in selector order. scene-list.ts builds them in the same order. */
export const NATIVE_SCENES: readonly SceneInfo[] = [
  { slug: 'magnetic', name: 'MAGNETIC', energy: 0.5 },
  { slug: 'orbit', name: 'ORBIT', energy: 0.35 },
  { slug: 'grid', name: 'GRID', energy: 0.6 },
  { slug: 'pulse', name: 'PULSE', energy: 0.7 },
  { slug: 'tunnel', name: 'TUNNEL', energy: 0.85 },
  { slug: 'lasers', name: 'LASERS', energy: 1 },
  { slug: 'swarm', name: 'SWARM', energy: 0.5 },
  { slug: 'chrome', name: 'CHROME', energy: 0.4 },
  { slug: 'city', name: 'CITY', energy: 0.8 },
  { slug: 'singularity', name: 'SINGULARITY', energy: 0.55 },
  { slug: 'shards', name: 'SHARDS', energy: 0.65 },
  { slug: 'tempest', name: 'TEMPEST', energy: 0.45 },
  { slug: 'stacks', name: 'STACKS', energy: 0.95 },
  { slug: 'monolith', name: 'MONOLITH', energy: 0.6 },
  { slug: 'fractal', name: 'FRACTAL', energy: 0.4 },
  { slug: 'reactor', name: 'REACTOR', energy: 0.9 },
];
