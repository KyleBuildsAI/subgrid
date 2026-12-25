# butterchurn, vendored for SUBGRID

Upstream: https://github.com/jberg/butterchurn, commit `fbac2f6` (2026-04-19). Its `src/` is
identical to the source of the published npm package `butterchurn@3.0.0-beta.5`. Licence: MIT,
see `LICENSE` in this folder (unchanged). Only `src/` and `LICENSE` were taken.

This copy is SUBGRID's MilkDrop engine. It is modified in place; every change is listed here.
The app does not import it directly: `src/milk/milk-engine.ts` is the only consumer, through
`src/index.js` and the hand-written types in `src/index.d.ts`.

Runtime dependencies: `vendor/eel-wasm` (MIT, EEL to WebAssembly compiler, one fix) and the npm
package `@assemblyscript/loader` (Apache-2.0). The page needs `'wasm-unsafe-eval'` in its `script-src`
and nothing looser.

## Regression baseline

With the option `upstreamDefects: true`, 8-bit precision and one `tick()` plus one `present()`
per 1/60 s, the engine renders pixel-identical frames to the published 3.0.0-beta.5 bundle
(same preset, audio, seed and clock). Keep it that way: a change that alters that picture
belongs behind a named upstream behaviour in `src/upstreamDefects.js` and in the list below.

The option also takes a list of names, which keeps only those behaviours. Running with every
name but one shows exactly what one correction does to a preset.

| Name | Upstream behaviour that is kept |
|---|---|
| `motionVectors` | only the vertical component of a vector longer than one texel is drawn |
| `blurRange` | a blur range narrower than 0.1 collapses to a single value |
| `samplers` | sampler names are looked up as written: no `fw_`/`fc_`/`pw_`/`pc_`, no `randNN` |
| `blendBlur` | the outgoing preset's blur levels stop updating during a blend |
| `byteAudio` | samples are quantised to 8 bits before the scopes and the spectrum see them |
| `staleMips` | the composite pass reads mip levels of the feedback image that are two ticks old |
| `shapeOutline` | the four draws of a thick shape outline all land on the same pixels |
| `waveDots` | the basic wave drawn as dots is not drawn at all |
| `noDither` | the final write to the canvas is not dithered |
| `thinLines` | lines and dots keep their 1080-line thickness at any feedback size |

## Removed

- **JS equation path.** `visualizer.js` `loadJSPreset` (eight `new Function` calls),
  `equations/presetEquationRunner.js`, the JS branches in `rendering/renderer.js`,
  `rendering/shapes/customShape.js` and `rendering/waves/customWaveform.js`, the `useJS`,
  `useWASM` and `onlyUseWASM` switches. Presets must carry raw EEL (`*_eqs_eel`).
- **Globals.** `presetBase.js` (about 20 helper functions installed on `window`) and the import of
  `ecma-proposal-math-extensions`; `Math.clamp` is now `Utils.clamp` in `utils.js`.
- **Global random override.** `utils/rngContext.js` and its `deterministic`/`testMode` options,
  which replaced `Math.random`, `window.rand` and `window.randint`. See "Random numbers" below.
- **Web Audio plumbing.** `connectAudio`, `disconnectAudio`, the delay/analyser/splitter nodes and
  `sampleAudio()`. The host hands samples to `tick()`.
- **OffscreenCanvas and the 2D blit.** `setCanvas`, `loseGLContext`, the internal canvas. The
  engine draws into the WebGL2 context it is given.
- **Song title** (`rendering/text/titleText.js`, `launchSongTitleAnim`), **`toDataURL`**,
  **`warpBufferToDataURL`**, **`isSupported.js`**, the plain resample variant of
  `rendering/shaders/output.js`, the `pixelRatio`/`textureRatio` options and the built-in
  `clouds2`/`empty` images of `image/imageTextures.js`.
- The `console.warn`/`console.log` calls and the `// TODO` comments.

## Added

- `equations/presetCompiler.js`: the preset preparation that was in `visualizer.js`
  (`loadWASMPreset`), unchanged in substance. It validates and normalises the input (four shapes
  and four waves, missing strings become `""`), compiles the helper module once per engine
  instead of once per preset, and reports failures as `Error`s.
- `assemblyscript/presetFunctions.wasm.js`: the compiled AssemblyScript helper as a generated
  source file. It is the binary embedded in the published bundle, copied unchanged by
  `tools/extract-preset-functions.mjs` (hashes are in the generated file), so no AssemblyScript
  toolchain is needed. `assemblyscript/presetFunctions.ts` is its AssemblyScript source, kept
  for reference; it is not TypeScript and is not part of any build.
- `rendering/shaders/program.js`: `buildProgram()` compiles, links and checks. A failure raises an
  `Error` carrying the info log and the offending source line. Every program in the engine is
  made by it; stage objects are detached and deleted after linking.
- `rendering/shaders/samplerNames.js`, `rendering/renderTarget.js`, `utils/random.js`.
- `upstreamDefects.js`: the names in the table above.
- `rendering/feedbackClamp.js`, `rendering/wideLines.js`, `rendering/motionScale.js`,
  `rendering/shaders/interpolation.js`, `rendering/shaders/dither.js`: see "Precision",
  "Resolution", "Motion" and "Output" below.
- `index.d.ts`: types of the entry point.
- `dispose()` on every class that owns GL objects.

## Changed

### Stage decks
- `equations/presetCompiler.js` and `equations/equation.worker.js` move synchronous
  EEL parsing and bytecode generation into one module worker per window. It starts
  with the first blank preset. Jobs are matched by ID. The bytecode buffer is
  transferred back for WebAssembly compilation and instantiation with the deck's own
  globals. Hosts unable to start the worker use the same compiler locally.
  The normalizer copies only the parts it changes. Disabled shapes share an unused
  helper import and have no EEL variable pools.
- `equations/presetEquationRunnerWASM.js` skips redundant initial global writes,
  binds the frame and q reset destinations and values once, precomputes output keys
  and removes an unused list of register names. `rendering/renderer.js` skips
  per-vertex global and q writes when there are no pixel equations.
- `visualizer.js` and `rendering/renderer.js` separate preset initialization,
  submission of both shader links, the first completion poll and the two sets of
  location lookups into tasks. Cancellation cleans up both unfinished shaders and
  finished programs. Synchronous loads use the same stages without yielding.
  A cut skips the blend meshes and the zero-duration division. Seeded runs still
  generate the meshes to keep the reference random sequence.
- `rendering/renderer.js` adds `startFrom(source)`, exposed through `visualizer.js` and
  `index.d.ts`. It resamples an unflipped source into the next warp input or clears it to
  black, regenerates mipmaps and the new preset's blur levels, and drops interpolation and
  composite state from the previous preset. The blur passes now share `drawBlurLevels()`.
  A presentation before the first tick blits that feedback image upright to the canvas.

### Entry point and structure
- `index.js` exports `createVisualizer(gl, options)` (async), `resolveSamplerName`,
  `supportsPrecision`, `UPSTREAM_DEFECTS` and the pure helpers of native motion.
- `visualizer.js` is a thin object over `PresetCompiler`, `AudioProcessor` and `Renderer`:
  `compilePreset`, `usePreset`, `loadPreset`, `compileBlankPreset`, `setTextures`, `setOutputSize`,
  `setFeedbackSize`, `setMeshSize`, `setOutputFXAA`, `setPrecision`, `setInterpolation`, `tick`,
  `present`, `presentInterpolated`, `readFeedback`, `reseed`, `dispose`.
- `blankPreset.js` is data in raw-EEL form and runs through the same WebAssembly path as every
  preset. Its own warp and composite shaders are used (upstream ran the default shaders with it).

### Time (defects 1 and 2 of the engine report)
- `Renderer.render()` is split into `tick(dtSeconds, fps, motionScale)` and `present()`.
  `calcTimeAndFPS`, the 120-entry time history and the FPS estimator are gone; `time` advances by
  exactly the `dt` the host passes and presets are told the `fps` the host passes. Nothing reads
  `performance.now()`. This also removes the references to the undefined `this.frame`.
- `present()` only reads what the last tick stored in `renderer.tickState` (frame variables, q
  variables, blur ranges, blend state and the composite shaders' `rand_frame`), so it can run
  any number of times per tick with the same result.
- A loaded preset takes over at the start of the next tick (`pendingPreset`), not in the middle
  of a frame.

### Motion
The host chooses how simulation and presentation relate; the renderer offers three things.

- **Classic**: `tick(1/60, 60)` and `present()` once per tick. This is upstream's frame.
- **Smooth** (`setInterpolation(true)`, `presentInterpolated(phase)`). The simulation is the same
  fixed tick. Every tick keeps the previous feedback image and hands its warp mesh to
  `rendering/shaders/interpolation.js`. A presentation at phase `t` between the previous tick
  (0) and the last one (1) first builds an in-between feedback image: with `d = warped uv - own
  uv` per mesh vertex, the previous image is sampled at `uv + t d`, the last one at
  `uv - (1 - t) d`, the two are mixed by `t` and clamped. The composite pass then runs on that
  image with the composite state of the last tick (frame and q variables, audio levels,
  `rand_frame`, blur textures) and the `time` of the presented moment
  (`tick time - (1 - t) x tick length`, also in the hue shader and the `roam_*` uniforms).
  Phase 1 is `present()` itself. The flow is zero (plain crossfade) while two presets blend and
  for a preset loaded with `flowInterpolation: false`; the flag takes effect in the tick in
  which the preset takes over. Motion of more than 0.2 to 0.3 of the picture per tick is not
  followed (crossfade there): it only occurs where a mesh tears the picture apart.
- **Native** (`tick(dt, 1 / dt, k)` with `k = 60 x dt`, experimental). One step per presented
  frame. `rendering/motionScale.js` holds the scale factors: mesh `uv = mix(identity, uv, k)`
  (computed on the CPU, so the warp shader source is untouched), `decay^k`, opacity
  `1 - (1 - a)^k` for alpha-blended draws into the feedback image (basic and custom waves,
  shapes and their outlines, motion vectors, the darken-centre spot, both borders) and `k x a`
  for additive ones. Motion vectors are computed from the unscaled mesh. With `k = 1` every
  factor returns its input bit for bit. Not compensated: what a preset's own warp shader does to
  the picture (it runs `1 / k` times as often), state carried in equations, `frame`-count logic.

### Precision
- `rendering/renderTarget.js` allocates `"rgba8"` or `"float16"` (RGBA16F, needs
  `EXT_color_buffer_float`; `supportsPrecision()` tells). The feedback pair, the in-between
  image, the blur chain and the FXAA composite target follow one setting, which
  `Renderer.setPrecision()` changes at run time; the picture is resampled into the new targets.
- A floating-point target does not clamp, so the engine clamps wherever an 8-bit target would
  have: every fragment shader that draws into the feedback image or a blur target clamps its
  output to 0..1 (colour and opacity, which is what a fixed-point target does to a fragment
  before blending; the blur passes rely on it to clip at `blur_min`/`blur_max`), and
  `rendering/feedbackClamp.js` clips the sum after additive draws with one full-screen `MIN`
  blend pass before the next draw that is not additive and at the end of the tick. Clipping
  once after a run of additive draws equals clipping after each of them. In 8-bit mode the
  shader clamps change nothing and the pass does not run.
- Fragment shaders declare `precision highp sampler2D` (upstream: `mediump`).
- `Renderer.readFeedback()` returns the feedback image as floats for diagnostics; it reads a
  floating-point target as `RGBA`/`FLOAT`.

### Audio (defect 3 of the engine report, and float samples)
- `audio/audioLevels.js`: the clamp of the smoothing rate to 15..144 FPS is removed. MilkDrop's
  `AdjustRateToFPS` (utility.cpp:87-98) has no clamp; the upstream one made `bass_att` and
  friends react 1.67 times too fast at 240 FPS. Not visible at the fixed 60 Hz tick.
- `audio/audioProcessor.js` takes the sample rate as a constructor argument (upstream assumed
  44100 Hz without an AudioContext) and float samples in -1..1. They are scaled to the
  -128..128 range the scope and level formulas were written for and keep their fraction all the
  way to the wave draws and the three spectra; upstream took unsigned bytes and stored the
  smoothed scope data in signed bytes. **[look]** The quantisation noise of 8-bit samples lifts
  the mid and treble levels in quiet passages; with float samples those bands fall further
  between hits. Kept behaviour: `byteAudio`.
- `audio/fft.js` reuses its work arrays and writes into an output array of the caller instead
  of allocating three arrays per call.

### Resolution
- **[look]** Lines and dots scale with the feedback size: `lineWidth = max(1, round(shorter
  side / 1080))` pixels. Below 1620 lines nothing changes. From there on, `rendering/wideLines.js`
  draws every line segment as an instanced quad widened along its minor axis (the rule GL
  defines for wide aliased lines, so a strip still covers each pixel once), points get
  `gl_PointSize` times the width, the four copies of a "thick" primitive are spread by the
  width and the shortest motion vector is as long as it is wide. Kept behaviour: `thinLines`.

### Output
- **[look]** `rendering/shaders/dither.js`: the pass that writes the canvas adds an 8 x 8 ordered
  dither of half an 8-bit step each way (the composite shader, or the FXAA pass when
  anti-aliasing is on). At most one level per channel. Kept behaviour: `noDither`.

### Corrections that change the picture
Each was checked against the MilkDrop 2 source (`vis_milk2`, BSD) or by rendering before it was
changed. All but the solarize and FXAA corrections have a name in the table above.

- **[look] Motion vectors**, `rendering/motionVectors/motionVectors.js`. Upstream's
  minimum-length branch (`if (short) {stretch} else {dxi = minLen; dxi = minLen;}`) overwrites
  the x component of every vector that is *longer* than one texel with one texel, so vectors
  only ever show their vertical component. MilkDrop (milkdropfs.cpp:1347-1361) keeps long
  vectors, stretches short ones and sets both components for null ones. Now as MilkDrop.
- **[look] Blur range**, `Renderer.getBlurValues`. A blur range narrower than 0.1 was collapsed
  to a single value (`min = max = avg - 0.05`), after which the blur passes divide by zero.
  MilkDrop's `GetSafeBlurMinMax` (milkdropfs.cpp:1551-1582) contains the same slip under the
  comment "push them apart", so this is a deliberate departure from MilkDrop as well: the range
  now becomes `avg - 0.05 .. avg + 0.05`.
- **[look] Sampler prefixes, random textures, unknown textures**, `image/imageTextures.js`.
  Upstream looked every `sampler_<name>` up verbatim and fell back to a built-in clouds image.
  Now, following `CShaderParams::CacheParams` (plugin.cpp:2914-3220): `fw_`/`fc_`/`pw_`/`pc_`
  (and reversed, any case) choose linear/point filtering and repeat/clamp addressing;
  `randNN[_prefix]` picks a random registered texture per preset; `uniform vec4 texsize_<name>`
  declared by a preset is filled with that texture's size; prefixed built-in noise names
  (`sampler_pw_noise_hq`) resolve to the noise textures. A name nobody registered samples a
  mid-grey pixel (MilkDrop leaves the stage unbound, which reads as black). Names are matched
  without case.
- **[look] Solarize during a blend**, `Renderer.mixFrameEquations`: the old preset's `solarize`
  was read from its `brighten`. MilkDrop reads `solarize` (milkdropfs.cpp:740). Only affects
  frames in which two presets blend.
- **[look] Blur during a blend**: the blur levels the outgoing preset samples are kept up to
  date until the blend ends (upstream stopped updating them as soon as the new preset loaded).
- **[look] FXAA**, `rendering/shaders/output.js`: the four diagonal taps were offset by
  `texsize.zx` (one texel in x, the texture *width* in y). glsl-fxaa, which the shader is based
  on, offsets by one texel on both axes; now `texsize.zw`. The composite target for FXAA has
  the size of the output, not of the feedback image, and is only allocated while FXAA is on.
- **[look] Mip levels of the image being composited**, `Renderer.tick`. Upstream generates the
  mip levels of a feedback image at the start of the *next* tick, when it has become the
  previous image. The composite pass therefore reads level 0 of the new image and levels 1 and
  up of the image from two ticks earlier wherever a composite shader shrinks the picture (video
  echo with `echo_zoom` below 1, kaleidoscopes). The levels are now generated at the end of the
  tick, once, and reused by the next warp pass.
- **[look] Thick shape outlines**, `rendering/shapes/customShape.js`. The `thickOffset` uniform
  of the outline program was looked up on the fill program, so it was never set and the four
  draws of a thick outline landed on the same pixels (a one-pixel outline blended four times).
  MilkDrop shifts them by one texel right, down and both (milkdropfs.cpp:2454-2466).
- **[look] Basic wave as dots**, `rendering/waves/basicWaveform.js`. The vertex shader never
  wrote `gl_PointSize`, and under ANGLE on Direct3D 11 the dots are then not drawn at all:
  a preset with `wave_dots=1` lost its wave. MilkDrop draws one-pixel points, four times when
  the canvas is at least 512 wide (milkdropfs.cpp:3342-3360). The shader now sets the size.

### Robustness (defects 8, 9, 10, 12)
- Shader compile and link status is checked everywhere (see `program.js`).
- `Renderer.loadPreset` is transactional: blend pattern, preset init code and both shader
  programs are produced before any running state is touched; on failure the partial work is
  deleted and the running preset is unaffected. `WarpShader`/`CompShader` have `build()` and
  `adopt()` instead of `createShader()`/`updateShader()`; `adopt()` deletes the program it
  replaces. `BlendPattern` has `generate()` and `apply()`.
- Leaks closed: the old feedback texture on resize, shader stage objects, image textures that
  are replaced, everything on `dispose()`.
- Mesh indices are 32-bit (`Uint32Array`, `UNSIGNED_INT`), so a mesh above 65,536 vertices no
  longer wraps silently.
- Feedback and blur targets are allocated by `rendering/renderTarget.js` with `null` data
  instead of a zero-filled array of the full size (33 MB at 3840x2160 per target).
- The feedback size is whatever integers the host passes (`texsizeX`, `texsizeY`); the aspect
  values handed to presets are recomputed on resize (upstream kept the first ones).
- On a mesh change the previous and pending presets get their per-vertex array as well.
- `AssemblyScript abort` is no longer swallowed: the loader's default raises an `Error`.
- The passes added here (`feedbackClamp`, `wideLines`, `interpolation`) each use a vertex array
  object of their own; the upstream passes keep sharing the default one.

### Loops in preset equations
- `equations/loopBudget.js`: `loop()` and `while()` share a budget of rounds per tick and at init
  (MilkDrop only caps each loop at 1,048,576 rounds). Nested loops could otherwise run for hours on the main thread.
  A loop beyond the budget ends early, and the equations after it still run.
- `vendor/eel-wasm` replaces the npm package because its `loop()` never ended for a count below one
  inside another loop.

### Random numbers
- One engine-local source (`utils/random.js`) feeds the noise textures, `rand_start`,
  `rand_preset`, `rand_frame`, blend patterns, random textures and the EEL `rand()` function
  (the `rand` shim of eel-wasm is replaced per engine; `Math.random` is never overridden).
- The order in which random numbers are drawn is the same as upstream, and the seeded
  generator is upstream's, so a seeded engine reproduces an upstream `deterministic` run.
  Presenting draws none.
- `rand_frame` is drawn by the renderer and passed to the shaders (one vector per warp or
  composite draw, as upstream) instead of inside the shader classes.

## Known differences from MilkDrop that upstream has and this copy keeps

Not corrected because they would move the regression baseline; each is a candidate for later.

- `vol` and `vol_att` in shaders are `(bass + mid + treb) / 3`; MilkDrop's comma expression
  yields a third of treble only (milkdropfs.cpp:3970-3971).
- The blur passes sample their source through whatever sampler object the warp pass left on
  unit 0, so they wrap when the preset wraps; MilkDrop clamps (milkdropfs.cpp:1611-1614).
- The feedback image is mipmapped and sampled trilinearly; MilkDrop's has one level.
- Band limits are 20/320/2800/11025 Hz; MilkDrop splits the lower half of the spectrum in thirds.
- Shader `time` is engine time; MilkDrop passes time since preset start, wrapped at 10000 s.
- `rand_frame` differs between the warp and the composite shader of one frame; MilkDrop uses one.
- Motion vectors are drawn after the warp; MilkDrop draws them onto the old image before it.
- Shape colours above 1 are clipped; MilkDrop packs them into bytes with `& 0xFF`, which wraps.
