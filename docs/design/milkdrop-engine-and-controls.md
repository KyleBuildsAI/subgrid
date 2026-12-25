# MilkDrop engine and control set: design

Status: approved for build on branch `feat/milkdrop-hq-controls`. Target version 0.2.0.

The research behind each decision (`research_notes/milkdrop-and-controls/`, six reports and two
prototypes) is kept in the private development repository. This document is the contract; where a
report disagrees with it, this document wins.

## 1. What the owner asked for

1. Deck controls (knobs, buttons) at the visual quality of the Brainworx bx_pulsar plugin UI.
2. MilkDrop 2 inside SUBGRID as our own version: higher internal resolution, better output
   quality, and 240 FPS instead of the 60 FPS they see in WACUP. Reuse what their WACUP install has.

Machine: RTX 5090, primary display 3840x2160 at 240 Hz (Windows scale 225 %), two secondary
displays at 100 Hz. Electron 45.3.3 already ticks `requestAnimationFrame` at 240 Hz; no switch is needed.

## 2. Findings that shape the design

- WACUP's `vis_milk2.dll` is a compiled 32-bit Direct3D 9 plugin bound to WACUP's host. It cannot be
  extracted or edited. Its 60 FPS is its own default limiter. What is reusable is data: 1516 `.milk`
  presets and 32 textures in `%APPDATA%\WACUP\Plugins\Milkdrop2`.
- butterchurn (MIT) is a faithful WebGL2 port of the MilkDrop 2 renderer. Its source at commit
  `fbac2f6` equals the published `3.0.0-beta.5`. It needs JSON presets with GLSL shaders, so `.milk`
  files must be converted. It has no frame-rate compensation and uses 8-bit feedback buffers.
- MilkDrop feedback is per frame. Simulating at 240 Hz plays most presets four times too fast, and
  compensation formulas are only right for about 10 % of the owner's presets (59 % have custom warp
  shaders, 67 % carry equation state).
- The published converters fail on 912 of the owner's 974 shader presets. A local fix
  (`prototypes/preset-converter`) converts 1487 of 1516 with the WASM equation path, offline, about
  10 ms per preset.
- The GPU is not the limit (8K float feedback costs under 1 ms). The main thread is: about 3.5 ms of
  JavaScript per frame is the budget at 240 Hz. SUBGRID's own UI spends 2 to 3 ms of that on a single
  inherited CSS variable written every frame.

## 3. Decisions

### D1. Engine: vendored butterchurn, WASM equations only
Vendor the butterchurn source (commit `fbac2f6`, MIT) into `vendor/butterchurn/` and modify it there.
Keep only the eel-wasm equation path, so the page needs `'wasm-unsafe-eval'` in the CSP and never
`'unsafe-eval'`. Remove the JS equation path, the helper functions installed on `window`, the
`Math.random` override and the Math polyfill. Render straight to the visible WebGL2 canvas (no
OffscreenCanvas plus 2D blit). Keep the upstream licence file and note every local change in
`vendor/butterchurn/CHANGES.md`.

### D2. Time model: three motion modes, `smooth` is the default
The engine owns a fixed-step simulation clock driven by the caller's frame time.

- `smooth` (default). Simulate on a fixed tick of 1/60 s exactly as MilkDrop does (equations, warp,
  blur, waves, shapes all once per tick, `fps` reported to presets as 60). Present every display
  frame, one tick behind, with a flow-compensated blend of the last two ticks followed by the
  composite pass:

  ```glsl
  // d = uvWarp - uvOrig from this tick's warp mesh, t = phase within the tick, 0..1
  vec3 a = texture(prevFeedback, uvOrig + t * d).rgb;          // tick n-1 advected forward
  vec3 b = texture(currFeedback, uvOrig - (1.0 - t) * d).rgb;  // tick n pulled back
  vec3 feedbackT = clamp(mix(a, b, t), 0.0, 1.0);              // composite pass samples this
  ```

  The composite pass runs every presented frame with the present-time `time` uniform. `rand_frame`,
  `q1..q32` and the audio levels are held for the tick. When `flags.warpIgnoresMeshUv` is true, or
  while two presets are blending, `d` is zero (plain crossfade).
- `classic`. Same tick, no interpolation: composite and present only when a tick ran. This is the
  reference look and the regression baseline against upstream butterchurn.
- `native` (experimental). One simulation step per presented frame with `k = 60 * dt`:
  mesh `uv = mix(uvOrig, uvWarp, k)`, `decay^k`, alpha-blended draws into the feedback image use
  `1 - (1 - a)^k`, additive draws use `k * a`, audio smoothing uses the real rate (remove the 144 cap).

At most two ticks run in one frame; a longer stall resets the accumulator instead of spiralling.
The engine never reads the wall clock itself.

### D3. Quality
- Resolution: the feedback image follows the canvas backing size in device pixels (3840x2160 in
  fullscreen), capped by `quality.maxHeight`. The composite always renders at the canvas size.
- Precision: `float16` (RGBA16F feedback, interpolation and blur targets) is the default, with
  values clamped to 0..1 wherever MilkDrop's 8-bit buffer would have clamped. `rgba8` stays
  available as the authentic mode. The two must look the same on a bright preset apart from banding
  and the decay floor.
- Audio: float samples end to end. The engine takes `Float32Array` PCM, not bytes.
- Lines and dots: thickness scales with `feedbackHeight / 1080` so waves do not thin out at 4K.
- Output: ordered dither of half an 8-bit step in the final write; FXAA optional, off by default.
- Mesh: `classic` 48x36, `high` 96x54 (default), `ultra` 128x72.
- Robustness: shader compile and link results are checked. A preset that fails to compile rejects
  `loadPreset` and the previous preset keeps running. Programs and textures of a replaced preset are
  deleted.

### D4. Presets: converted locally, never uploaded, never bundled
Conversion runs in the desktop shell (`electron/milk/`), not in the page:
`.milk` text (read as latin1) -> INI split (`milkdrop-preset-utils`) -> shader pre-pass ->
`hlslparser-js` (WASM) -> post-pass that fits butterchurn's shader template -> JSON with raw EEL
equations. Converted presets are cached under `userData/milk-cache/` by content hash and converter
version. Presets convert on demand and the rest fill in the background without blocking the shell
for more than 50 ms at a time.

The preset folder defaults to `%APPDATA%\WACUP\Plugins\Milkdrop2\presets` (textures beside it) when
it exists; the owner can pick another folder. Files are read in place. Nothing from WACUP is copied
into the repository or the installer, and nothing is sent to a network service.

The app ships a few original presets of its own (`assets/milk/*.milk`, group `SUBGRID`), converted at
build time into `src/milk/builtin/`. They are the starter content on machines without WACUP and the
fixtures for tests and the smoke run.

### D5. MilkDrop is a second engine that looks like a fifth scene
To the owner it is one more entry in the scene selector: MAGNETIC, ORBIT, GRID, PULSE, MILKDROP
(keys 1 to 5, five HUD dots). Internally it is a separate engine with its own WebGL2 canvas stacked
over the three.js canvas; a `StageView` per window owns both, fades between them with CSS opacity,
skips rendering of the hidden one, applies the FPS cap and owns the single animation loop.

In MilkDrop: the rail under the notch shows the preset name with previous/next and a LOCK toggle;
clicking the name opens a searchable preset list; AUTO changes preset (hard cut on a drop, 2.5 s
blend every 32 bars) unless LOCK is on. In the native scenes AUTO cycles the four native scenes
only and never enters MilkDrop by itself.

Audio reaches the engine as data: a tap after the effects and before the volume control, delayed by
`outputLatency + baseLatency + avOffset` minus one tick in `smooth` mode, read into two float arrays
per frame. The output window has no audio, so the operator sends the same arrays and the converted
preset over the existing MessagePort and both windows run the same `MilkEngine`.

### D6. 240 Hz needs the UI to get out of the way
No per-frame writes of inherited custom properties and no animated `box-shadow`, `text-shadow` or
`filter`. Audio-driven glows are pre-blurred layers whose `opacity` or `transform` changes. DOM text,
the waveform canvas, the meter and the HUD update at 60 Hz at most while the visuals run at the
display rate. Native scenes and live kick detection must not change behaviour with frame rate.

### D7. Controls: the prototype is the template
Adopt `prototypes/controls` as specified in `controls.md`: three knob sizes (48/72/100 px) built from
groove, skirt, cap and tick under one top light, a hairline hot arc with a restrained halo, the
27-dot ring on VOLUME, LED toggles, recessed pills, borderless panels. The deck grows from 222 to
244 px and gains a 30 px rail: AUTO on the left, the preset well in the centre, LOCK and the
`240 FPS / 3840x2160 / MESH 96x54` readout on the right. Knob input behaviour does not change.

### D8. Settings
A VISUALS menu next to the colour menu: Motion (Smooth / Native / Classic), Resolution (Native /
1440p / 1080p), Precision (HQ / Authentic), Mesh (Classic / High / Ultra), FPS cap (Display / 120 /
60), and the preset folder. All persisted through `sanitizeState`. The FPS cap is an accumulator
frame-skip inside the animation loop, never a timer.

## 4. Contracts

Types live in `src/milk/milk-types.ts` (already written; change only by agreement).

```ts
// src/milk/milk-engine.ts
export class MilkEngine {
  static create(canvas: HTMLCanvasElement, quality: MilkQuality): Promise<MilkEngine>;
  readonly canvas: HTMLCanvasElement;
  /** Backing-store size of the canvas in device pixels. */
  resize(widthPx: number, heightPx: number): void;
  setQuality(quality: MilkQuality): void;
  /** Rejects with an Error when the preset does not compile; the previous preset keeps running. */
  loadPreset(data: MilkPresetBody, blendSeconds: number): Promise<void>;
  setTextures(textures: { name: string; image: ImageBitmap }[]): void;
  /** Call once per animation frame. nowSeconds is monotonic (rAF timestamp / 1000). */
  frame(nowSeconds: number, pcm: MilkPcm | null): void;
  stats(): MilkStats;
  dispose(): void;
}

// src/app/platform.ts (Platform additions; the browser fallback returns an empty library)
milkStatus(): Promise<MilkLibraryStatus>;
milkList(): Promise<MilkPresetEntry[]>;
milkLoad(id: string): Promise<MilkPresetBody>;            // rejects with the converter's message
milkTextures(names: string[]): Promise<MilkTextureFile[]>;
milkChooseFolder(): Promise<MilkLibraryStatus | null>;     // null when the dialog is cancelled
milkResetFolder(): Promise<MilkLibraryStatus>;             // back to auto-detection
onMilkStatus(listener: (status: MilkLibraryStatus) => void): () => void;

// src/milk/builtin/index.ts
export const BUILTIN_PRESETS: MilkPresetData[];
```

`milkLoad` only accepts ids that `milkList` returned. The shell resolves ids to paths itself and
never takes a path from the page.

## 5. Work packages and file ownership

Packages A, B and C are built in parallel in one working tree. Touch only the files you own. Do not
run `npm install`, do not edit `package.json` (its scripts and dependencies are already in place),
and do not run git commands that change the repository; the lead commits each package.

| Package | Owns |
|---|---|
| A. Controls and UI frame cost | `src/ui/**`, `src/styles/**`, `src/app/operator-dom.ts`, `src/app/operator.ts`, `src/app/output.ts`, `src/main.ts`, `src/viz/scenes/**`, `src/audio/features.ts` |
| B. Engine | `vendor/butterchurn/**`, `src/milk/milk-engine.ts`, `src/milk/lab.ts`, `milk-lab.html`, `index.html`, `vite.config.ts`, `tsconfig.json`, `tests/milk-engine.test.ts` |
| C. Preset pipeline | `electron/**`, `src/app/platform.ts`, `assets/milk/**`, `src/milk/builtin/**`, `scripts/milk-*.mjs`, `tests/milk-convert.test.ts`, `tests/fixtures/milk/**`, `electron-builder.yml` |
| D. Integration (after A, B, C) | `src/app/stage-view.ts`, `src/milk/preset-library.ts`, `src/ui/preset-panel.ts`, `src/viz/visualizer.ts`, `src/audio/engine.ts`, `src/app/link.ts`, `src/app/state.ts`, plus the wiring in files A owned, the smoke run and the README |

Package A leaves the rail's preset well and LOCK toggle in the DOM, hidden, with refs
(`presetWell`, `presetIndex`, `presetName`, `presetPrev`, `presetNext`, `lockButton`, `readout`,
`visualsMenu`) for D to wire.

## 6. Acceptance

- `npm run typecheck`, `npm test` and `npm run build` pass; the Electron smoke run passes with no
  console error or warning.
- Stage mode and the output window hold 240 presented frames per second at 3840x2160 on the built-in
  presets in `smooth` mode, measured in the smoke report (p95 frame time under 5 ms).
- Windowed operator mode holds at least 200 FPS with the deck visible.
- `classic` mode matches upstream butterchurn 3.0.0-beta.5 on the same preset and audio.
- At least 1480 of the owner's 1516 presets load and render a non-black frame in the sweep
  (`npm run milk:sweep`), with the failures listed by name.
- Controls match the prototype in all four palettes; nothing animates `box-shadow`, `text-shadow`,
  `filter` or an inherited custom property per frame.

## 7. Known limits to state plainly

- In `smooth` mode audio-reactive geometry updates 60 times a second; the frames between are
  synthesised. Motion that lives only inside a custom warp shader falls back to a crossfade.
- `native` mode changes the character of most presets.
- A 100 Hz or 60 Hz display that is the Windows primary sets the tick rate for every window.
- Around 30 of the owner's presets do not convert or need the JS equation path, which is not shipped.
- 66 presets reference textures that are not in the owner's folder; they get a substitute texture.
- MilkDrop output does not go through the native bloom, grain or colour themes.

## 8. Integration round

Packages A, B and C are in the tree. This round wires them into the app.

### Ownership

| Package | Files |
| --- | --- |
| E, engine finish | `vendor/butterchurn/**`, `src/milk/milk-engine.ts`, `src/milk/lab.ts`, `milk-lab.html`, `tests/milk-engine.test.ts` |
| P, app plumbing, then W, wiring | `src/app/**` except `platform.ts`, `src/main.ts`, `src/audio/**`, `src/viz/**`, `src/ui/hud.ts`, `src/milk/preset-library.ts`, `src/milk/pcm-tap.ts`, `index.html`, `vite.config.ts`, `tsconfig.json`, `scripts/smoke.mjs`, `tests/stage-view.test.ts`, `tests/preset-library.test.ts`, `tests/state.test.ts`, `tests/scene-frame-rate.test.ts`, `tests/ui-frame-rate.test.ts` |
| U, preset panel and menu | `src/ui/**` except `hud.ts`, `src/styles/**`, `ui-lab.html`, `tests/preset-panel.test.ts` |
| S, shell, sweep and documents | `electron/**`, `electron-builder.yml`, `src/app/platform.ts`, `scripts/milk-*.mjs`, `scripts/milk-render/**`, `tests/milk-convert.test.ts`, `tests/fixtures/milk/**`, `README.md`, `THIRD-PARTY-NOTICES.md` |

The engine facade keeps every public member it has today; package E may add members, not change or
remove them.

### Contracts added for this round

`src/milk/milk-types.ts` gains `FpsCap`, `VisualSettings`, `DEFAULT_VISUAL_SETTINGS` and
`MilkPresetFailure`.

```ts
// src/app/platform.ts (package S)
milkFailures(): Promise<MilkPresetFailure[]>;   // presets of the current folder that did not convert

// src/ui/preset-panel.ts (package U): searchable list that opens above the preset well
export interface PresetPanelOptions {
  onPick(id: string): void;     // the owner chose a preset; the panel stays open
  onClose(): void;              // the panel closed itself: Escape, click outside, Enter on a pick
}
export class PresetPanel {
  constructor(options: PresetPanelOptions);
  readonly el: HTMLElement;     // mounted by package W inside the deck's preset group
  readonly isOpen: boolean;
  open(): void;                 // focuses the search field, scrolls the current preset into view
  close(): void;
  setEntries(entries: readonly MilkPresetEntry[]): void;       // whole ordered list, up to 20000
  setCurrent(id: string | null): void;
  setFailures(failures: readonly MilkPresetFailure[]): void;   // dims them and shows the reason
  setStatus(status: MilkLibraryStatus): void;                  // footer: folder, counts, progress
}

// src/ui/visuals-menu.ts (package U): fills the VISUALS panel
export interface VisualsMenuOptions {
  isDesktop: boolean;           // the preset folder rows need the desktop shell
  onChange(settings: VisualSettings): void;
  onChooseFolder(): void;
  onResetFolder(): void;
}
export class VisualsMenu {
  constructor(panel: HTMLElement, options: VisualsMenuOptions);
  set(settings: VisualSettings): void;
  setStatus(status: MilkLibraryStatus): void;
}
```

Per-frame rule found while building the controls: in this Chromium a style write to `transform`, or
an opacity change to or from exactly 1, rebuilds the compositor's layer list (about 0.85 ms). Use
`layerOpacity()` from `src/ui/dom.ts` or a paused Web Animation whose `currentTime` is set.

## 9. Every button matches the control set

Asked for by the owner after seeing the new deck: the realistic, almost three-dimensional look of
the knobs and deck buttons should cover every button in the window, so it reads as one instrument.

In scope:

- Top bar: the palette menu, VISUALS, OUTPUT and STAGE pills with their lit states, the format chip,
  and the option pills inside the menus.
- Queue: ADD, FOLDER and CLEAR.
- Stage: the effect capsules at its sides.
- Window buttons: minimise, maximise or restore, and close. Today Windows draws them
  (`titleBarOverlay`). They become small domed buttons of the mini-button family drawn by the app,
  with a warm red lit state on close. The shell provides `windowMinimize()`,
  `windowToggleMaximize()`, `windowClose()` and `onWindowMaximized(listener)` on the Platform for
  both windows.

Rules: the same top light, lip, groove, dome and LED language as the deck; nothing animates while
idle; hover and press feedback uses opacity or background layers. Dragging by the top bar,
double-click to maximise, edge resizing and snapping to a screen edge must keep working. The snap
layout flyout that Windows shows on its own maximise button is lost with app-drawn buttons.

Ownership follows section 8: the interface package draws the controls, the shell package provides
the window calls, the app package places and wires them.

### 9.1 Second pass: closer to the knobs

The owner saw the first restyle (commit 0a59261) in the running app and asked for more: the
buttons "need to be even higher quality and match closer to the knobs". The first pass gave the
pills a lip and a faint top light, but next to a knob they still read as flat shapes with an
outline. The second pass builds every button the way a knob is built:

- Construction in four layers, as on a knob: a recessed seat in the panel, a black bezel, a cap
  with volume (shaded from the top light, darker towards its lower edge), and a soft cast shadow
  on the panel below. Round buttons are small knob caps; pills are the same cap stretched.
- Materials come from the knob's own values (cap tones, bezel, shadow, light spill), so a change
  to the knob changes the buttons with it.
- Lit states use the knob's lit language: a thin lit ring or LED in the accent colour with its
  glow and spill, and a legend that lights up. A cap filled with flat accent colour is not used.
- Pressed means the cap sinks into its seat: the cast shadow goes and the light moves to the
  lower half.
- Dropdowns and displays are recessed wells, as the division selector on the deck.
- It applies to every button-like control in both windows: top-bar pills and dropdowns, the format
  chip, queue buttons, effect capsules, the scene notch, the deck's own pills and round buttons,
  the rail, menu options, the scene dots, the preset panel's chips and the window buttons. The
  knobs and the play button are the reference and stay as they are.

The rules of section 9 on idle animation and on hover and press feedback still hold.
