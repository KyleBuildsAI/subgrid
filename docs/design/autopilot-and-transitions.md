# AUTO and the native stage

SUBGRID 0.2.0-beta.15 uses a single list of 100 original 3D scenes. The operator and the
output window resolve the same scene id and transition seed on their own renderers.

## Scene catalogue

The numbers are one-based. Existing scenes keep their original ids and positions.
Press P to search by number, section, name or speed. Try `rush fast`, `particle`,
`offworld`, `calm` or `100`. Digits 1 through 9 select the first nine slots directly.

| Slots | Section | Scenes in order |
| --- | --- | --- |
| 1 to 16 | Originals | Magnetic, Orbit, Grid, Pulse, Tunnel, Lasers, Swarm, Chrome, City, Singularity, Shards, Tempest, Stacks, Monolith, Fractal, Reactor |
| 17 to 23 | Rush | Turbojet, Hairpin, Railgun, Slipstream, Pinball, Redline, Chicane |
| 24 to 30 | Transit | Night Train, Skylift, Floodgates, Subway, Dry Dock, Pylon, Turnpike |
| 31 to 37 | Skylines | Rooftops, Spindle, Flyover, Circuit City, Street Level, Foundry, Skybridge |
| 38 to 44 | Offworld | Perigee, Asteroid, Solar Flare, Star Chart, Pulsar, Lunar Port, Binary |
| 45 to 51 | Terrain | Ridgeline, Ice Shelf, Lava Flow, Canyon, Tidal, Salt Flats, Aurora |
| 52 to 58 | Machines | Gearbox, Gyroscope, Ignition, Loom, Aperture, Drill Bit, Dynamo |
| 59 to 65 | Sculpture | Mobius, Tensegrity, Diapason, Infinity, Mirror Ball, Fold, Chandelier |
| 66 to 72 | Living | Helix, Coral, Bloom, Synapse, Flock, Manta, Sprout |
| 73 to 79 | Beams | Mainstage, Searchlight, Volume, Prism, Crossbeam, Daybreak, Galvo |
| 80 to 86 | Particles | Cyclone, Spark Shower, Fireworks, Whirlpool, Stardust, Comet, Ion Storm |
| 87 to 93 | Resonance | Oscilloscope, Platter, Bassline, VU Wall, Twins, Waterfall, Drumline |
| 94 to 100 | Finales | Hypercube, Black Ice, Shock Front, Vector, Eclipse, Supercollider, Lightspeed |

The **Mix** menu limits new draws. **Fast** uses energy at least 0.78. **Calm** uses at
most 0.45. **All** also includes the middle range. The browser and AUTO use the same
boundaries. The two arrows move through the history and the prepared NEXT cue.
Brackets, comma and period walk the catalogue in order, skipping failed scenes.
An explicit choice allows a retry. A selection made by hand outside the current mix
can be revisited in the history.

## When AUTO changes

The director uses the track clock and its analysis. Calm, Flow and Wild target
25, 12 and 6 seconds. When analysis is available the director adapts the interval to
bar energy, rounds to whole bars and reserves the lead-in to a drop. At 120 BPM the
Flow interval ranges from 8 seconds in a high-energy passage to 16 seconds in a
breakdown. Without a beat grid the clock runs in seconds. Seeking or starting a new
track resets the timing. Pause stops advances. LOCK holds the current picture.

The show chooses the closer of two unplayed candidates by energy. The other
candidate stays available. When the eligible set is exhausted a new round begins.
A scene that fails to load is marked unavailable in the current session. If a cue
arrives late for a phrase, the director can wait for the next bar. A drop can take
another scene in the mix. Each window receives the same landing time within the
transition, direction and seed.

## Rendering

- `src/viz/scene-info.ts` holds display order, names, sections and energy. The shell
  reads this list without loading the renderer. `src/viz/scene-list.ts` builds a
  scene on first use. The player starts by preparing four nearby scenes. This
  spreads work over presented frames and yields to user choices.
- `src/viz/studio/` supplies instanced geometry, parametric surfaces and materials
  for the twelve new sections. The camera and scene receive the same clock,
  musical features and palette. Each scene owns its own animation state.
- `StageView` draws one live scene at rest. In a blend it draws both on the same
  renderer, copying A before B and advancing the shared audio frame once. A new
  choice during a transition starts from the last visible composite.
- The primary stage confirms a selection before the output follows it. Late
  compilation results cannot override a newer selection. A failed outgoing
  scene yields to the incoming picture. A compositor failure falls back to a cut.
  A replacement GPU device rebuilds the pending cue.
- The output receives feature frames and scene commands. The frame cap applies
  to both windows. The output overlay is independent of the stage overlay.

## Transitions

Every style shows exactly A at the start and B at the end. The director picks
from melt and luma at low intensity, zoom, luma, swirl and melt at medium intensity,
and shock, zoom, slice and swirl at high intensity. Arrow navigation uses whip.
The centre of a slam is the drop itself.

| Style | Look |
|---|---|
| cut | B at once |
| slam | Before the landing A is drawn in: zoom 1 to 1.35, accelerating, radial blur growing, edges closing in and darkening. On the landing only B is left: it starts at zoom 1.3 and settles with an exponential ease, radial blur and colour split decaying with it, plus one flash of the palette's hot colour at no more than 0.5 that decays in 90 ms |
| shock | A ring runs out from a centre near the middle, fast first and slower later. Inside is B, outside A. The ring bends the picture under it, splits its colours a little and glows |
| zoom | Cross zoom: A flies towards the viewer (1 to 2.6) while B comes from 0.4 to 1, along the same path, with radial blur strongest in the middle, where the two mix |
| melt | A is carried off by a slowly turning noise flow and dissolves in soft, smoke-like patches. B is sharp underneath from the start |
| luma | The bright parts of B burn through first, the dark parts last, with a thin glow on the edge of the burn |
| swirl | Both twist round the centre, strongest halfway and strongest near the centre, and mix there |
| slice | 8 to 16 bands, picked by the seed (horizontal, vertical or diagonal), jump to B one after the other. Each arrives in an eighth of the length with a short slide. The order is mixed by the seed |
| whip | A fast pan with motion blur along the movement, B arrives from the side `direction` names, with an ease that starts fast |

`slam`, `whip`, `shock` and `slice` need an ease that starts fast. `zoom`, `swirl`, `melt` and `luma`
one that starts and ends slowly.

## Checks

Run `npm test` for state migration, keyboard history, the two windows, interrupted
blends, shader generation, palette changes and clock invariance. The catalogue
tests include a quiet input, full-scale features, a long-running clock and a reset.

Use `npm run scene:shots -- --size 1280x720` to capture eight musical moments per
scene. Repeat with `--backend webgl` to force the fallback path. The lab checks
black and washed-out frames, motion, 60 vs 240 Hz consistency and a 4K render batch.
Use `--from 94 --to 100` for just the final group or `--scene lightspeed` for a
single scene. The GPU batch is an offscreen workload and does not measure the
refresh rate of a monitor.

Run `npm run smoke` on the production build and repeat with `-- --exe <path>` for
the packaged player. This exercises the catalogue, stage, output, controls, frame
caps, failed selection and retry, automated changes, LOCK and DJ deck.
