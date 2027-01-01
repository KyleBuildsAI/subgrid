# SUBGRID

SUBGRID plays local music on Windows, macOS and Linux. Load MP3, WAV, FLAC, OGG, Opus or M4A/AAC tracks, mix on two decks and send beat-reactive 3D visuals to a second display. The player analyses each track for its beat grid, kicks, snares and drops.

Look and feel: acid lime on black, poster typography, glowing hardware knobs. Four colour themes (Acid, Ice, Magma, UV).

## What it does

- **Deck**: play/pause, previous/next, cue, seek on the waveform, 3-band DJ EQ (down to a kill), bipolar low-pass / high-pass filter, tempo-synced delay (1/4, 1/8, 1/8T, 1/16, 3/16), reverb, master volume with a safety limiter.
- **Track loading.** SUBGRID can start streaming local files before reading the whole song. It falls back to loading the file into memory if streaming fails. SUBGRID saves analysis and DJ loudness in the local app profile, keyed by file path and version. The on-disk analysis cache contains no audio and can be rebuilt.
- **Folder preload.** SUBGRID prepares queued files in the background, starting with your selection or the next row. The player keeps up to 256 MiB of local audio ready. DJ mode shares 320 MiB between preloaded tracks and audio returned by a deck when you replace its song. The next row gets priority, followed by recent jumps. A file version check protects against playing stale audio after an edit. Both modes keep up to 128 tracks and skip unknown durations, tracks over eight minutes, files over 64 MiB and estimated stereo buffers over 128 MiB. Click a row once to play it or load the other DJ deck. Shift-click selects without loading. The **A** and **B** buttons target a particular deck. You can start a track while the folder is still loading.
- **Track analysis** (in a background worker): BPM with half/double-time handling tuned for DnB, dubstep, trap and bass house; bar phase; kick and snare hits; drop detection; a section-energy curve. BPM can be corrected with ½, ×2 or TAP, RESET goes back to the measured value, and the correction is remembered per file.
- **Waveform**: band-coloured overview with bar ticks, phrase numbers and DROP markers.
- **Stage mode** (F or double-click the visuals): the visuals fullscreen with the `#001 ▷ Title ◁` overlay, bar and dots. P opens the list. **INFO ON STAGE** in the settings takes the overlay away.
- **Output window**: a clean, frameless visuals window for a second screen, projector or OBS (use OBS *Window Capture* on "SUBGRID Output"). Double-click it for fullscreen on whichever screen it is on. It shows the picture alone until you switch on **INFO IN OUTPUT** in the settings.
- **Snap Layouts**. In Windows 11, hover over Maximise on the player or the output window to choose a layout. Move the mouse over the output to show its bar first. Windows decides which layouts fit each window.
- **Open with**: the installer registers SUBGRID for audio files, so you can right-click a track and choose *Open with → SUBGRID* (tick *Always use this app* if you want it as the default). Files dropped onto the window or the `.exe` are added too. The queue, volume, theme and visual are remembered between sessions.

## DJ deck

Press **D** or click **DJ DECK** beside FLOW. The current song moves to A at its playing or paused position. Switch back to continue the leading song in the regular player. Both decks then unload. A keeps the colour of the theme and B has a colour of its own, on the waveform, wheel, lights and meters. The pictures, beat lights and output follow the louder channel, even when the other deck sets the tempo.

- **Mix with one button.** Play a song on one deck, load the next one on the other and press **MIX**. SUBGRID matches the tempo, starts the new song on the next four-bar line, moves the crossfader, swaps the bass in the middle so that two basslines never fight, lets the old song leave in an echo and takes the new one to its own tempo. **½** and **×2** set the length from 4 to 32 bars. Press **MIX** again or move the crossfader to take over. Songs whose tempos are more than 16 percent apart, or without a beat grid, get a short fade with an echo.
- **Mix by hand with help.** **SMART** starts on. It syncs the deck you have just loaded, and while two songs play it does the same bass swap, echo and tempo change as you move the crossfader. Turn it off for a plain mixer.
- **Load a song.** Hover over a queue row or select it and click **A** or **B**. Lit letters show where the song is loaded. Click the row once to load the other deck. Shift-click to select a song, then click a deck title to load the selection. You can also drag a row or drop audio files from Explorer onto a deck. A file drop adds all the songs and loads the first. Tracks can be up to 20 minutes long. Repeat a load within three seconds to replace a live channel. **LOADING** lasts until the audio and level are ready. You can play, cue and scratch while **ANALYSING** is visible. The waveform and grid will appear in place. MIX waits for a grid or the end of analysis. Quiet and loud songs start out at a similar level.
- **Use the wheel.** Drag the dark face to scratch. Drag the outer lip for a soft bend that nudges the beat into place. The display in the middle does nothing, so a click there never disturbs the song. Scratching reads the loaded track in either direction. In the final 30 seconds four short arcs flash once a second. The rest of the ring and waveform stay steady. Pausing, previewing a cue or running a loop suppresses the warning. Click or drag the thin overview to seek, drag the moving waveform to scratch and scroll over either waveform to zoom both. **CUE** sets a return point while paused, jumps back and stops during playback, or previews while held at that point.
- **Mark and repeat.** Pads **A** to **D** hold four hot cues per song. Click an empty pad to store a hot cue for that file. Click it again to jump, or hold it while paused to preview. Shift-click or right-click to clear. **IN** and **OUT** mark a loop. Click the beat count to loop by beats, halve or double its length, then use **EXIT** or **RELOOP**. **BEAT JUMP** moves by the selected number of beats.
- **Match tempos.** Choose **MASTER** on one deck and **SYNC** on the other. **Q** snaps cues to beats and lines up a synced start. The tempo fader changes speed and the percentage button changes its range. **KEY** holds pitch, **SLIP** keeps the song moving underneath scratches and loops, and **REV** plays backwards. The decks use any beat grid you corrected in the regular player.
- **Shape the sound.** Match the channel meters with **TRIM**, shape the high, middle and low bands, then raise the channel fader. Slide the crossfader in the middle toward A or B. Drag faders or knobs, hold Shift for fine changes, or double-click to reset. The **MASTER** knob shares the regular player's **VOLUME**.
- **Effects.** Each deck has a knob for **ECHO**, **REVERB**, **FLANGER** and **ROLL**. They are off at zero, get stronger as you turn and work together. **BEATS** sets the length of echo and flanger. **ROLL** repeats a shorter piece the further you turn it, from one beat to a sixteenth. Each mixer channel has a **COLOR** knob directly under **LOW**. The central **COLOR FX** selector sets both knobs to Filter, Space, Echo, Crush, Noise or Sweep. Centre a knob for dry sound. With Filter, turn left to cut the highs or right to cut the lows.
- **Deck settings.** While the deck is open, **Settings** has a **DJ DECK** part: the headphone output with its mix and level, a **SMOOTH** or **SHARP** crossfader and the same **COLOR FX** choice as the mixer. With headphones chosen, each channel shows a button for a private preview.

**Space** plays or pauses the leading deck. **Shift + Left / Right** seeks five seconds there. When only one deck is loaded, transport follows that deck. **PgUp / PgDn** are disabled in DJ mode.

## Ratings and artist names

Open **Settings** with the gear beside **STAGE**. **ARTIST NAMES** starts on and controls the names in the queue and wherever the song is shown. If both tags are missing, SUBGRID reads `Artist - Title` or `Artist – Title` from the filename.

Turn on **RATE SONGS** (off by default) to show stars and a pencil under each local track. Click a star to rate the song, or click the same star again to clear it. The pencil opens a one-line note of up to 500 characters. On the current track, the clock inserts the playing time. Enter or leaving the field saves. Escape cancels.

SUBGRID saves **SUBGRID ratings.md** in the folder you opened or dropped. For a single file it uses the song's own folder. The file starts with `# RATINGS <folder> (<date>) from SUBGRID`, a guide to the stars and a table with one row per rated song.

| Stars | Track | BPM | Note | Rated |
| --- | --- | --- | --- | --- |
| 4 | Warmup/Intro.flac | 174 | 0:42 Bring in the drums | 2026-12-26 |

Clear both stars and note to remove the row. You can edit the file by hand. SUBGRID reads it again when you return to the window and leaves your audio files untouched.

## Visuals

Press **P** to search **27 selectable scenes** by name, section, speed or original number. Try `73` for MAINSTAGE, `74` for SEARCHLIGHT or `93` for DRUMLINE. Press **Enter** to show the selection. **Right** goes to the visual named in **NEXT** and **Left** retraces your history.

This beta includes the first 16 scenes and eleven rebuilds. The [full catalogue](docs/design/autopilot-and-transitions.md#scene-catalogue) keeps 100 positions so that your usual scene numbers still work. The browser, keyboard shortcuts and AUTO skip the 73 scenes held back for review. A saved selection outside this set opens on MAGNETIC.

**AUTO** starts on. It changes on bar lines and lands a slam on each drop. Choose Calm, Flow or Wild for a baseline of 25, 12 or 6 seconds. AUTO measures the energy over a bar. At 120 BPM, Flow aims for 16 seconds in a quiet passage, 12 at medium energy and 8 at high energy. Timing rounds to whole bars when a grid is available. Drops take priority. Without energy data, the selected pace uses its original phrase timing. **Mix** controls the pool of scenes. **All** includes every speed, **Fast** limits new draws to 12 high-energy scenes and **Calm** limits them to 5 slower ones. You can still pick any of the 27 directly. **LOCK** holds the current picture until you release it.

The next visual warms up out of sight. Transitions follow the energy of the music, from slow dissolves to shock waves. The arrows whip between visuals. Picking from the list zooms into your choice.

## Install

Choose your build from [GitHub Releases](https://github.com/KyleBuildsAI/subgrid/releases). Match the processor as well as the operating system. All downloads include the same two decks, 27 selectable 3D scenes and separate output window. On smaller screens, the mixer scales down to fit the usable desktop. Resizing the mixer leaves the separate output at its own scale.

| System | Download | How to start |
|---|---|---|
| Mac with Apple silicon | `*-mac-arm64.dmg` | Open the disk image and drag SUBGRID to Applications. |
| Mac with an Intel processor | `*-mac-x64.dmg` | Open the disk image and drag SUBGRID to Applications. |
| Ubuntu or Debian | `*-linux-amd64.deb` for Intel/AMD or `*-linux-arm64.deb` for ARM64 | Open the package with the software installer, then start SUBGRID from the apps menu. |
| Other Linux desktops with user namespaces | `*-linux-x86_64.AppImage` for Intel/AMD or `*-linux-arm64.AppImage` for ARM64 | Make the downloaded file executable in Properties, then run it. |
| Windows x64 | `SUBGRID-Setup-<version>.exe` | Run the per-user installer for shortcuts and Open with integration. |
| Windows x64 portable | `SUBGRID-<version>-portable.exe` | Run the executable directly. |

**macOS** builds have a local ad hoc signature. They lack Apple Developer ID signing and notarization. Gatekeeper may block the first launch. Check the source and checksum before opening the app. See [Apple's guidance on downloaded apps](https://support.apple.com/en-us/102445).

**Linux** users on Ubuntu should use the Debian package. It sets up the Chromium sandbox and registers audio files with the desktop. AppImage requires a working sandbox. If FUSE is unavailable, run the executable with `--appimage-extract-and-run`. Keep sandbox protections enabled.

**Windows** builds are unsigned. SmartScreen may warn on first launch. Snap Layouts are specific to Windows 11.

### Updates

SUBGRID checks GitHub shortly after startup. Open **Settings > Check for updates** to check immediately. The gear beside **STAGE** lights up when a new version is available.

- **Windows installer and Linux AppImage**. Choose **Update** to download. Playback can continue until you choose **Restart to update** or close SUBGRID. Keep the AppImage in a writable folder.
- **macOS, Debian and Windows portable**. Choose **Get** to open the releases page. Quit SUBGRID and replace the app or install the matching package. Your queue and settings live in your user profile.
- **Offline**. Local files still play. Check again when connected.

## Keys

| Key | Action |
|---|---|
| Space | Play / pause |
| D | Switch DJ deck on or off |
| F, F11, double-click visuals | Stage mode (Esc to leave) |
| Left / Right | Back / next visual |
| Shift + Left / Right | Seek 5 seconds back / forward |
| `,` / `.` | Previous / next visual in list order |
| 1 to 9 | Pick one of the first nine 3D scenes |
| `[` / `]` | Previous / next scene in catalogue order |
| A / L | Toggle AUTO / LOCK |
| P | Open the visual list |
| Up / Down, Enter | Move through the list, show the selection |
| T | Tap the tempo: tap along with the beat, first tap on the 1. Four taps set it |
| PgUp / PgDn | Previous / next track in the regular player |
| Click / Shift-click a row | Play or load / select without loading |
| Delete (Backspace on Mac) | Remove selected track |
| Ctrl+O (Cmd+O on Mac) | Add files |
| Ctrl+Shift+O (Cmd+Shift+O on Mac) | Add folder |

Left and Right work in stage mode and the output window too. Text fields and range sliders keep the arrows. In the list, an empty search field lets them through. The output window also accepts A, L and Space.

Drag a knob up or down (Shift for fine control), turn the mouse wheel, or press Up or Down while focused. Double-click to reset.

The visuals wait for the delay the system reports for the audio device. Bluetooth headphones add more than that, often 100 to 300 ms. If hits look early, raise **Visual sync** in the **COLOR** menu (up to 400 ms). SUBGRID saves this offset for the current playback device. **RESET** returns only that device to 0 ms. New devices start at 0 ms. An old shared setting moves to the first identifiable output after upgrading. Hover over the slider to see which device is active. If the device cannot be identified, adjustments are temporary. The DJ headphone cue has its own routing.

## Develop

Use 64-bit Node.js 24 and npm. Build on the target OS and processor. Mac builds need Xcode command line tools and CMake for the graphics runtime. Windows developers also need Python, Visual Studio Build Tools with Desktop development with C++ and a Windows SDK to compile the Snap Layouts helper. The Mac and Linux builds skip that helper.

```bash
npm ci
npm run dev            # Vite + Electron with hot reload
npm test               # deck, audio, queue, visuals, timing and desktop tests
npm run typecheck
npm run build          # production renderer into dist/
npm run dist           # package the 27 reviewed scenes with native update support
npm run test-audio     # writes synthetic test tracks to test-audio/
node scripts/track-load.mjs --restart # synthetic WAV benchmark after build and test-audio
node scripts/track-load.mjs --mp3 --restart # longer MP3 benchmark, requires ffmpeg
node scripts/app-check.mjs snap       # Windows hit tests on both windows after build
node scripts/app-check.mjs settings   # includes VISUAL SYNC save, restart and reset
node scripts/app-check.mjs shortcuts  # filters and key routing across views
node scripts/app-check.mjs dj         # deck controls, loading and hand-off
node scripts/dj-sound-check.mjs        # offline audio worklet tests
npm run scene:shots -- --size 1280x720  # all 100 scenes, motion and rate checks
npm run scene:shots -- --backend webgl --size 1280x720
npm run scene:shots -- --scene railgun --palette all --size 1280x720  # compare four palettes
npm run smoke -- --desktop  # two tracks, DJ playback, sync, sandbox and two windows
npm run smoke          # end-to-end run of the built app, muted: every scene, stage, output window
npm run smoke -- --desktop --update=install --exe "release\win-unpacked\SUBGRID.exe"
```

The Desktop packages workflow builds and exercises macOS and Linux downloads on native GitHub runners. It runs on the packaging branch or by manual request. See [the release checklist](docs/desktop-release.md) for the package checks and updater files.

The smoke test writes screenshots, `report.json` and the full renderer console to `.scratch/smoke-out/` and fails on any console error or warning.

### Layout

```
electron/   main process (windows, app:// protocol, file access, Open-with) and sandboxed preload
src/audio/  playback graph, offline analysis (pure functions + worker), live feature extraction
src/viz/    renderer, post-processing, scenes
src/ui/     knobs, waveform, queue, HUD, icons
src/app/    operator window, output window, platform bridge, saved settings
tests/      analysis tests and the synthetic track generator
scripts/    dev runner, icon, test audio, smoke test
docs/design design documents
```

## Limits

- Analysis has been tested on synthetic patterns, not yet on a library of real releases. If a BPM or bar phase is off, fix it with ½, ×2 or TAP.
- No video export; record the output window with OBS instead.
- Mixes longer than 30 minutes get live (not offline) beat detection.
- AIFF and ALAC are not supported by the built-in decoder.

## Licence

SUBGRID is released under the [MIT licence](LICENSE). It contains third-party software and fonts, among them three.js, Electron and the Tektur and Barlow fonts. Their licences are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
