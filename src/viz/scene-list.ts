import { NATIVE_SCENES, type SceneInfo } from './scene-info';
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
import { StudioScene } from './studio/studio';
import { turbojet, hairpin, railgun, slipstream, pinball, redline, chicane } from './studio/rush';
import { nightTrain, skylift, floodgates, subway, dryDock, pylon, turnpike } from './studio/transit';
import { rooftops, spindle, flyover, circuitCity, streetLevel, foundry, skybridge } from './studio/skylines';
import { perigee, asteroid, solarFlare, starChart, pulsar, lunarPort, binary } from './studio/offworld';
import { ridgeline, iceShelf, lavaFlow, canyon, tidal, saltFlats, aurora } from './studio/terrain';
import { gearbox, gyroscope, ignition, loom, aperture, drillBit, dynamo } from './studio/machines';
import { mobius, tensegrity, diapason, infinity, mirrorBall, fold, chandelier } from './studio/sculpture';
import { helix, coral, bloom, synapse, flock, manta, sprout } from './studio/living';
import { mainstage, searchlight, volume, prism, crossbeam, daybreak, galvo } from './studio/beams';
import { cyclone, sparkShower, fireworks, whirlpool, stardust, comet, ionStorm } from './studio/particles';
import { oscilloscope, platter, bassline, vuWall, twins, waterfall, drumline } from './studio/resonance';
import { hypercube, blackIce, shockFront, vector, eclipse, supercollider, lightspeed } from './studio/finales';

/** How each native scene is built, by its slug in scene-info.ts. */
const BUILDERS: Record<string, (info: SceneInfo) => VizScene> = {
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
  'turbojet': (info) => new StudioScene(info.name, turbojet),
  'hairpin': (info) => new StudioScene(info.name, hairpin),
  'railgun': (info) => new StudioScene(info.name, railgun),
  'slipstream': (info) => new StudioScene(info.name, slipstream),
  'pinball': (info) => new StudioScene(info.name, pinball),
  'redline': (info) => new StudioScene(info.name, redline),
  'chicane': (info) => new StudioScene(info.name, chicane),
  'night-train': (info) => new StudioScene(info.name, nightTrain),
  'skylift': (info) => new StudioScene(info.name, skylift),
  'floodgates': (info) => new StudioScene(info.name, floodgates),
  'subway': (info) => new StudioScene(info.name, subway),
  'dry-dock': (info) => new StudioScene(info.name, dryDock),
  'pylon': (info) => new StudioScene(info.name, pylon),
  'turnpike': (info) => new StudioScene(info.name, turnpike),
  'rooftops': (info) => new StudioScene(info.name, rooftops),
  'spindle': (info) => new StudioScene(info.name, spindle),
  'flyover': (info) => new StudioScene(info.name, flyover),
  'circuit-city': (info) => new StudioScene(info.name, circuitCity),
  'street-level': (info) => new StudioScene(info.name, streetLevel),
  'foundry': (info) => new StudioScene(info.name, foundry),
  'skybridge': (info) => new StudioScene(info.name, skybridge),
  'perigee': (info) => new StudioScene(info.name, perigee),
  'asteroid': (info) => new StudioScene(info.name, asteroid),
  'solar-flare': (info) => new StudioScene(info.name, solarFlare),
  'star-chart': (info) => new StudioScene(info.name, starChart),
  'pulsar': (info) => new StudioScene(info.name, pulsar),
  'lunar-port': (info) => new StudioScene(info.name, lunarPort),
  'binary': (info) => new StudioScene(info.name, binary),
  'ridgeline': (info) => new StudioScene(info.name, ridgeline),
  'ice-shelf': (info) => new StudioScene(info.name, iceShelf),
  'lava-flow': (info) => new StudioScene(info.name, lavaFlow),
  'canyon': (info) => new StudioScene(info.name, canyon),
  'tidal': (info) => new StudioScene(info.name, tidal),
  'salt-flats': (info) => new StudioScene(info.name, saltFlats),
  'aurora': (info) => new StudioScene(info.name, aurora),
  'gearbox': (info) => new StudioScene(info.name, gearbox),
  'gyroscope': (info) => new StudioScene(info.name, gyroscope),
  'ignition': (info) => new StudioScene(info.name, ignition),
  'loom': (info) => new StudioScene(info.name, loom),
  'aperture': (info) => new StudioScene(info.name, aperture),
  'drill-bit': (info) => new StudioScene(info.name, drillBit),
  'dynamo': (info) => new StudioScene(info.name, dynamo),
  'mobius': (info) => new StudioScene(info.name, mobius),
  'tensegrity': (info) => new StudioScene(info.name, tensegrity),
  'diapason': (info) => new StudioScene(info.name, diapason),
  'infinity': (info) => new StudioScene(info.name, infinity),
  'mirror-ball': (info) => new StudioScene(info.name, mirrorBall),
  'fold': (info) => new StudioScene(info.name, fold),
  'chandelier': (info) => new StudioScene(info.name, chandelier),
  'helix': (info) => new StudioScene(info.name, helix),
  'coral': (info) => new StudioScene(info.name, coral),
  'bloom': (info) => new StudioScene(info.name, bloom),
  'synapse': (info) => new StudioScene(info.name, synapse),
  'flock': (info) => new StudioScene(info.name, flock),
  'manta': (info) => new StudioScene(info.name, manta),
  'sprout': (info) => new StudioScene(info.name, sprout),
  'mainstage': (info) => new StudioScene(info.name, mainstage),
  'searchlight': (info) => new StudioScene(info.name, searchlight),
  'volume': (info) => new StudioScene(info.name, volume),
  'prism': (info) => new StudioScene(info.name, prism),
  'crossbeam': (info) => new StudioScene(info.name, crossbeam),
  'daybreak': (info) => new StudioScene(info.name, daybreak),
  'galvo': (info) => new StudioScene(info.name, galvo),
  'cyclone': (info) => new StudioScene(info.name, cyclone),
  'spark-shower': (info) => new StudioScene(info.name, sparkShower),
  'fireworks': (info) => new StudioScene(info.name, fireworks),
  'whirlpool': (info) => new StudioScene(info.name, whirlpool),
  'stardust': (info) => new StudioScene(info.name, stardust),
  'comet': (info) => new StudioScene(info.name, comet),
  'ion-storm': (info) => new StudioScene(info.name, ionStorm),
  'oscilloscope': (info) => new StudioScene(info.name, oscilloscope),
  'platter': (info) => new StudioScene(info.name, platter),
  'bassline': (info) => new StudioScene(info.name, bassline),
  'vu-wall': (info) => new StudioScene(info.name, vuWall),
  'twins': (info) => new StudioScene(info.name, twins),
  'waterfall': (info) => new StudioScene(info.name, waterfall),
  'drumline': (info) => new StudioScene(info.name, drumline),
  'hypercube': (info) => new StudioScene(info.name, hypercube),
  'black-ice': (info) => new StudioScene(info.name, blackIce),
  'shock-front': (info) => new StudioScene(info.name, shockFront),
  'vector': (info) => new StudioScene(info.name, vector),
  'eclipse': (info) => new StudioScene(info.name, eclipse),
  'supercollider': (info) => new StudioScene(info.name, supercollider),
  'lightspeed': (info) => new StudioScene(info.name, lightspeed),
};

export function createScene(index: number): VizScene {
  const info = NATIVE_SCENES[index];
  const build = info && BUILDERS[info.slug];
  if (!build) throw new Error('Unknown scene ' + index);
  return build(info);
}

/** Used by the offline geometry and shader checks. Playback constructs only requested scenes. */
export function createScenes(): VizScene[] {
  return NATIVE_SCENES.map((_, index) => createScene(index));
}
