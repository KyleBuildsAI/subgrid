# Settings, song ratings and the DJ deck (0.2.0-beta.15)

Asked for by the owner on 2026-12-26: a settings gear beside STAGE that takes in CHECK FOR UPDATES, a way
to rate songs that ends up in a file in the opened folder, a switch for the artist names, and a DJ DECK
button beside FLOW with two wheels in the manner of today's two-channel club systems, in SUBGRID's own look.

## Approaches

| Part | Chosen | Turned down, and why |
|---|---|---|
| Deck sound | One AudioWorklet that plays both decks from memory | Two media elements: no scratching, no exact loops, two decks drift apart |
| Key lock | Overlap-add (WSOLA) steered by the exact playhead | A phase vocoder smears kicks |
| DJ screen | The deck area grows, the pictures and the queue stay | A window of its own: the pictures and the queue would be out of sight |
| Ratings file | One Markdown table per opened folder | JSON: hard to read for the owner. Tags in the songs: changes the owner's music files |

## Settings

- A round gear button right after STAGE opens the menu SETTINGS. It is lit while an update is waiting.
- In it: RATE SONGS (off by default), ARTIST NAMES (on by default), UPDATES with the installed version and the
  button that was in the top bar, unchanged in what it does.

## Ratings

- With RATE SONGS on, every song in the queue has five stars below its name. A click sets them, a click on the
  same star clears them. A pencil opens one line for a note; while the song plays, its button adds the time.
- The file is `SUBGRID ratings.md` in the folder the owner opened (FOLDER, or a folder dropped on the window).
  For single files it is the folder the file is in. Songs in folders below are listed with their path from there.
- Form: a heading `RATINGS <folder> (<date>) from SUBGRID`, one line that explains the stars, and the table
  `| Stars | Track | BPM | Note | Rated |`. SUBGRID only touches the row of the song that was rated; every other
  line stays as it is, so the owner or an AI can write in the file too. Ratings are read back from the file.
- A song file is never changed. A rating that cannot be saved (write-protected folder) says so.

## Artist names

- The switch shows or hides the artist in the queue and over the pictures. A song without tags named
  `Artist - Title` is split at the dash.

## DJ deck

### Sound

- `src/dj/dj-types.ts` is the contract. `dj-core.ts` holds both decks and the sync as plain code without Web
  Audio, so that it runs in tests; `dj-worklet.ts` wraps it; `dj-engine.ts` is the side of the page.
- The mixer feeds the master volume, limiter, live levels and feature analysis. The output window
  receives the analysed features. The normal player's EQ, filter and sends are bypassed in DJ mode.
- `AudioEngine` gets a stand-in clock: position, duration and playing come from the leading deck, so AUTO, the
  beat lights and every picture follow what the audience hears.
- Headphones: a second output device with cue, mix and level. Without a device it is off.

### Screen

- Button DJ DECK after FLOW. The song that plays goes on in deck A at the same place; going back does the same
  with the leading deck.
- Two moving waveforms above the console, one over the other, with beats, cues and loops, playhead in the middle.
- Console 1568 x 400 at the design width: deck 600, mixer 344, deck 600, both decks built the same way round, as
  on club systems. A deck has: name, time and BPM on top; four hot cues; the wheel with a display in its hub;
  left of it the loop and beat jump buttons with CUE and PLAY at the bottom; right of it SYNC, MASTER, KEY, SLIP,
  QUANTIZE and the tempo fader.
- The top of the wheel scratches using the loaded samples. Its rim bends the speed. Four arcs
  mark the last 30 seconds with a fixed one-second cycle. The overview stays visible.
- A row click loads the other deck. Shift-click selects the row. The A and B controls target a
  specific deck. Replacing a live deck requires a second deliberate request within three seconds.
- The shared COLOR FX menu on the mixer and in settings selects Filter, Space, Echo, Crush, Noise
  or Sweep. The two COLOR knobs set their own depths and return to dry at the centre.
- No names, logos or artwork of a hardware maker.

### Not in it

Stems, key detection, streaming services, recording and MIDI controllers.
