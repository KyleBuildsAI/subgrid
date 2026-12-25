# Autopilot, seamless transitions and one list of visuals

Status: decided 2026-12-24, target 0.2.0-beta.4. Builds on
[milkdrop-engine-and-controls.md](milkdrop-engine-and-controls.md); where the two differ, this one
is right (it replaces section 8 of that document, and D5 for the cross-fade).

## 1. What is wrong in beta.3

The owner: "It's a little difficult to control. It should be automated, go with the beat drop and
keep changing. The presets don't transition well. Make it easier to switch, seamless. More visuals.
Left and right arrow keys should control the visuals."

Measured on 12 tracks of the owner's own queue: the analysis finds 1 to 4 drops in a track, with 50
to 180 seconds between them. AUTO changes on those drops and every 32 bars, which comes to one
change every 28 to 61 seconds. In MilkDrop it never leaves MilkDrop, in the 3D scenes it never
enters it.

| Complaint | Cause |
|---|---|
| AUTO does not feel automatic | One change in 28 to 61 s; scenes and MilkDrop are separate worlds |
| Presets do not transition well | Both presets share one feedback image: the new one starts in the trails of the old one and needs 1 to 3 s to become itself, in plain sight |
| Scene to MilkDrop looks like a slide change | A linear opacity fade of 0.6 s that ignores the music |
| Hard to switch | Two selectors with their own arrows; the arrow keys move the track |

## 2. One list of visuals

A **visual** is a native scene or a MilkDrop preset. The arrow keys, the rail, the list and AUTO all
move through one list: the native scenes, the built-in presets, the presets of the folder. The types
are in `src/app/visual.ts`. That file is the contract between the parts; change it only on purpose.

Ids: `scene:<slug>`, `builtin:<slug>`, `lib:<hash>`. A native scene is saved by its id, never by its
place, because the number of scenes changes.

## 3. The stage: two decks and a mixer

`StageView` implements `VisualStage` (cue, show). It owns:

- the three.js **Visualizer** with the native scenes (one canvas),
- two **MilkDrop decks**, each a `MilkEngine` with its own canvas and its own feedback image,
- the **mixer**, a WebGL2 canvas on top that draws transitions.

While a picture is steady, one canvas shows and one renderer draws. The mixer and the other deck cost
nothing then. This is what keeps 240 frames a second.

### Cue

`cue(preset)` loads the preset into the deck that is not in the picture:

1. The deck starts from a copy of the picture that is on the screen (from black when there is none).
   MilkDrop presets are written to take over somebody else's picture, and some only feed on it.
2. It runs out of sight at no more than 60 pictures a second for `WARM_SECONDS` (2.5 s). What it had
   from the old picture has decayed by then and it looks like itself.
3. From a small copy of its picture the deck works out a `CueLook` (lit, white, motion). The copy is
   read back without stalling the GPU (pixel buffer and fence). Then the deck pauses: no cost until
   it is shown, and it goes on from where it was.

`cue(scene)` builds the pipelines of the scene ahead of time (`compileAsync`), so its first frame does
not stall, and resolves with null.

### Show

`show(visual, transition)` starts at once when the visual is cued and runs, and otherwise as soon as
it does. During a transition both pictures are alive. Per frame: draw the old one, copy its canvas
into texture A; draw the new one, copy into texture B; the mixer draws the transition. When it is over
the mixer goes out of the picture and the new canvas is in it.

- Native to native works the same way: the Visualizer draws the old scene, its canvas is copied, then
  it draws the new scene. Each scene keeps its own camera and fog. The opacity fade inside the
  Visualizer goes away.
- A show during a transition starts from what is on the screen: the mixer keeps its last picture as a
  still (**hold**) and the new transition runs from that still. Ten fast presses of an arrow key must
  never show a jump, a black frame or a picture older than the last one.
- Canvases that are not in the picture are hidden, not removed.

Measured in a hidden window at 3840x2160 on the owner's machine under load: mixing two WebGL canvases
costs 2 ms a frame, WebGPU with WebGL 3.5 ms. A transition may cost frames at 240 Hz; the steady
picture may not.

### Transition styles

`p` runs 0 to 1. Every style shows exactly picture A at `p = 0` and exactly picture B at `p = 1`, pixel
for pixel, and leaves and arrives without a visible step in speed. No style goes through black or
through full white, apart from the pull before a drop, which darkens to 45 % at most.

| Style | Look |
|---|---|
| cut | B at once |
| slam | Before the landing A is drawn in: zoom 1 to 1.35, accelerating, radial blur growing, edges closing in and darkening. On the landing only B is left: it starts at zoom 1.3 and settles with an exponential ease, radial blur and colour split decaying with it, plus one flash of the palette's hot colour at no more than 0.5 that decays in 90 ms |
| shock | A ring runs out from a centre near the middle, fast first and slower later. Inside is B, outside A. The ring bends the picture under it, splits its colours a little and glows |
| zoom | Cross zoom: A flies towards the viewer (1 to 2.6) while B comes from 0.4 to 1, along the same path, with radial blur strongest in the middle, where the two mix |
| melt | A is carried off by a slowly turning noise flow and dissolves in soft, smoke-like patches; B is sharp underneath from the start |
| luma | The bright parts of B burn through first, the dark parts last, with a thin glow on the edge of the burn |
| swirl | Both twist round the centre, strongest halfway and strongest near the centre, and mix there |
| slice | 8 to 16 bands, picked by the seed (horizontal, vertical or diagonal), jump to B one after the other. Each arrives in an eighth of the length with a short slide. The order is mixed by the seed |
| whip | A fast pan with motion blur along the movement, B arrives from the side `direction` names, with an ease that starts fast |

`slam`, `whip`, `shock` and `slice` need an ease that starts fast; `zoom`, `swirl`, `melt` and `luma`
one that starts and ends slowly.

## 4. The director: when AUTO changes

`Director` (`src/app/director.ts`) is pure: song time and track analysis in, planned change out. The
analysis is done before the music gets there, so drops and bars are known in advance and changes land
on them instead of following them.

- **Pace.** calm 25 s, flow 12 s (default), wild 6 s. With a beat grid that becomes the number of bars
  (a power of two) that is nearest in ratio: at 174 BPM 16, 8 and 4 bars.
- **Phrases.** Changes fall on the grid that starts at the last drop, or at the first downbeat before
  any drop, never in between. After any change, by hand too, the next one waits at least half a pace.
- **Drops.** Every drop changes the visual with a slam that lands on it. In the last bars before a drop
  (4 bars, or half a pace when that is shorter) nothing changes, so that the build-up ends in the drop.
- **Without a beat grid** the pace counts in seconds.
- **Paused** music changes nothing. After a jump in the track or a new track the count starts there.
- **Style and length** follow the energy of the passage (the intensity curve at the change): high
  energy gets shock, zoom, slice or swirl over 2 beats; medium zoom, luma, swirl or melt over 1 bar;
  low melt or luma over 2 bars, 4 s at most. Never the same style twice in a row.
- **Landing.** slam: 1 beat before the drop (0.25 to 0.7 s), 2 beats after (1.2 s at most). shock starts
  on the downbeat, slice ends on it, the others have their middle on it. The director returns a change
  in the first frame at or after its start and stretches the part before the landing so that the
  landing is exact.

`src/app/show.ts` runs the show. It holds the history, the visual that comes next, AUTO, LOCK, pace and
mix, and drives one or two stages (this window and the output window).

- As soon as a transition is over it draws the next visual and cues it, so that a change can start at
  any moment: on time for AUTO, at once for the arrow key.
- **Drawing.** First a family (native scenes 30 %, built-in 30 %, folder 40 %; families that are empty
  or excluded by the mix give their share to the others), then a visual out of a shuffle without
  repeats. Where the energy of a visual is known, the nearer one of two draws wins.
- **Checked before it is seen.** A preset that is dark (lit below 0.02), blown out (white above 0.85)
  or frozen (motion below 0.001) while music plays is passed over by AUTO and by the arrow keys for the
  rest of the session, and another one is drawn. It can still be picked from the list.
- A preset that fails to load is marked as today and another one is drawn.
- When the next visual is not ready in time, a phrase change moves to the next bar. A drop takes a
  native scene if the mix allows it, and else is left out.
- **LOCK** keeps whatever shows, scene or preset. AUTO stays on and goes on when LOCK is released.

## 5. Control

| Key | Does |
|---|---|
| Right | Next visual, at once: the one that is cued, or forward again after going back |
| Left | Back to the visual before |
| Shift + Left / Right | 5 seconds back or forward in the track |
| , and . | Previous and next in list order |
| 1 to 8, 9 | One of the first eight native scenes, MilkDrop (the preset that showed last) |
| [ and ] | Previous and next native scene, MilkDrop included |
| A, L, P | AUTO, LOCK, list |

The arrow keys work in the main window, in stage mode and in the output window (which sends them to the
operator window), whatever button or knob has the focus. Only a text field and the range slider keep
them. Knobs answer to Up and Down.

A change by hand is a `whip` of 0.45 s in the direction of the key; from the list it is a `zoom` of 0.6 s.

**Rail.** `AUTO` and the pace (a pill that steps CALM, FLOW, WILD) | back, **the visual that shows**
(place and name; a click opens the list), next | `LOCK` and the readout. This is the only pair of arrows
for visuals on the screen.

**Notch.** What comes next: `NEXT`, its name, and eight pips that run out until the change. A click goes
there now. Without AUTO, or with LOCK, there are no pips.

**List.** The panel of the preset list, with a group `3D SCENES` first.

**VISUALS menu.** A section AUTO with PACE (calm, flow, wild) and MIX (all, MilkDrop, 3D scenes).

Stage mode shows the picture and nothing else (the owner's wish, 2026-12-24). In the output window the
name of a visual appears for 1.6 s after a change by hand, not after AUTO.

The LED row at the bottom right of the picture moves one light on with every change and one back with
Left. It does not stand for single visuals: there are far more visuals than LEDs.

Rules that stay: controls come from `src/ui/controls.ts`, nothing animates at rest, no DOM writes per
frame (the pips change when a pip goes out).

## 6. New visuals

Native scenes (TSL, three.js 0.184.0). The four that exist are line drawings on black. The new ones
each bring a look that is not there yet:

- **TUNNEL**: flight through a tunnel of lit panels.
- **LASERS**: a stage with beams in haze.
- **SWARM**: a cloud of some 200 000 particles that morphs between bodies.
- **CHROME**: a drop of liquid metal that grows spikes with the bass.

Built-in presets, six more: a kaleidoscope, a liquid-metal relief, a reaction-diffusion growth, a star
drive, an aurora and drifting ink. Like the five that exist they sample no image files.

Twenty more followed on 2026-12-25. Scenes: CITY (night flight through towers that show the spectrum),
SINGULARITY (black hole with bent light), SHARDS (crystal that cracks and shatters), TEMPEST (storm at
sea), STACKS (wall of subwoofers), MONOLITH (field of stone columns), FRACTAL (flight through a folded
temple) and REACTOR (plasma ring in its coils). Presets: Circuit Rush, Ember Rain, Glitch Mosh, Honey
Hive, Jelly Bloom, Julia Feather, Magnet Goo, Moire Pulse, Silk Ribbons, Stained Voronoi, Thunder Web
and Toxic Smoke.

Every visual must hold up as a still, move from the first frame, answer kick, bass, snare and highs
each in its own way, and have a moment of its own on a drop.

## 7. Who owns which files

| Part | Files |
|---|---|
| Stage | `src/app/stage-view.ts`, `stage-logic.ts`, `mixer.ts`, `transition-shaders.ts`, `src/viz/visualizer.ts`, `src/milk/milk-engine.ts`, `vendor/butterchurn/src/rendering/` |
| Show | `src/app/director.ts`, `show.ts`, `visual-list.ts`, `src/milk/preset-library.ts` |
| Windows | `src/app/operator.ts`, `operator-dom.ts`, `output.ts`, `link.ts`, `state.ts`, `scene-order.ts`, `src/ui/` |
| Scenes | `src/viz/scenes/`, `src/viz/scene-list.ts` |
| Presets | `assets/milk/`, `src/milk/builtin/` |

## 8. Checks

- Director and show: unit tests with whole tracks played through at 60 and 240 Hz: every change on a bar
  line or a drop, distances as the pace says, nothing before a drop, landing exact to one frame.
- Transitions: rendered in a hidden window with a virtual clock. `p = 0` equals A and `p = 1` equals B to
  the pixel; brightness over the whole transition stays inside the limits above; strips of frames are
  looked at.
- Scenes and presets: rendered frames at rest, on a kick, on a drop, and the same picture at 60 and 240 Hz.
- Smoke run of the real app: arrow keys, AUTO on a bar line and on the drop, the output window follows,
  no console warnings.
