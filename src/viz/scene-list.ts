import { NATIVE_SCENES } from './scene-info';
import type { VizScene } from './scene-types';
import { GridScene } from './scenes/grid';
import { MagneticScene } from './scenes/magnetic';
import { OrbitScene } from './scenes/orbit';
import { PulseScene } from './scenes/pulse';
import { TunnelScene } from './scenes/tunnel';
import { LasersScene } from './scenes/lasers';
import { SwarmScene } from './scenes/swarm';
import { ChromeScene } from './scenes/chrome';
import { CityScene } from './scenes/city';
import { SingularityScene } from './scenes/singularity';
import { ShardsScene } from './scenes/shards';
import { TempestScene } from './scenes/tempest';
import { StacksScene } from './scenes/stacks';
import { MonolithScene } from './scenes/monolith';
import { FractalScene } from './scenes/fractal';
import { ReactorScene } from './scenes/reactor';

/** How each native scene is built, by its slug in scene-info.ts. */
const BUILDERS: Record<string, () => VizScene> = {
  magnetic: () => new MagneticScene(),
  orbit: () => new OrbitScene(),
  grid: () => new GridScene(),
  pulse: () => new PulseScene(),
  tunnel: () => new TunnelScene(),
  lasers: () => new LasersScene(),
  swarm: () => new SwarmScene(),
  chrome: () => new ChromeScene(),
  city: () => new CityScene(),
  singularity: () => new SingularityScene(),
  shards: () => new ShardsScene(),
  tempest: () => new TempestScene(),
  stacks: () => new StacksScene(),
  monolith: () => new MonolithScene(),
  fractal: () => new FractalScene(),
  reactor: () => new ReactorScene(),
};

/** Builds every native scene, in the order of NATIVE_SCENES. */
export function createScenes(): VizScene[] {
  return NATIVE_SCENES.map(({ slug }) => {
    const build = BUILDERS[slug];
    if (!build) throw new Error(`The native scene "${slug}" has no builder.`);
    return build();
  });
}
