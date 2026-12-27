# The DJ deck made easy (0.2.0-beta.13)

Asked for by the owner on 2026-12-26 after a first session on the deck of beta.11: scratching sounds terrible, too much
sits in the middle, both decks look the same, and mixing two songs should sound professional without practice.

## Approaches

| Part | Chosen | Turned down, and why |
|---|---|---|
| Hand on the wheel | A tracker that rebuilds the smooth movement between two mouse samples | Following each sample at once (beta.11): the speed jumps 60 times a second, which is the rough sound |
| Fast scratching | Band-limited reading (windowed sinc whose cutoff follows the speed) | Cubic interpolation: everything above the speed limit folds back as noise |
| Easy mixing | One MIX button that prepares, starts and moves everything, plus a SMART lamp that gives the crossfader the same help by hand | Only a sync button: it leaves the two bass lines on top of each other, which is what sounds amateur |
| Deck colours | Deck A keeps the program colour, deck B gets a fixed partner per theme | Two free colour choices: one more setting, and two similar colours could be picked |

## Wheel

Three zones, measured from the centre, with the radius of the wheel as 1:

| Zone | Radius | What it does |
|---|---|---|
| Lip (the divots) | 0.78 to 1 | Smooth. The music runs on. Turning adds to its speed or takes from it, softly, like a finger on the edge of a record. A resting hand changes nothing. |
| Ring (the grooves) | 0.42 to 0.78 | Scratch. The record stops under the hand and follows it exactly. |
| Centre (the display) | below 0.42 | Nothing. A press there never touches the sound. On an empty deck it loads a track. |

- The zone is chosen by the press and stays until the hand lets go.
- Ring: the hand is on the record within about 25 ms (a short brake, no cut), and after letting go the motor takes
  about 90 ms to be back at speed. The total distance is exact: half a turn is 0.9 s of the song.
- Lip: 0.35 of the hand's speed is added to the speed of the song, smoothed with about 60 ms. On a standing deck it
  moves the record slowly, to find a spot.
- No click and no cut at a change of direction. The level follows the speed near standstill, as with a real cartridge.

## End of the track

While a deck plays and less than 30 s of the song are left, its ring of light and its whole-track wave blink. Each step,
lit or dark, lasts 1 s at 30 s and gets shorter in a straight line down to 0.2 s at the end. A standing deck and a deck
in a loop do not blink. The colour stays the colour of the deck. This is what today's club players do: their manual only
says that the ring blinks when the remaining time runs out, the timing was measured by others on the maker's software.

## Mixing

- SMART (lamp in the middle, on by default) helps the hand on the crossfader:
  - a deck that is loaded or waiting while the other one plays is synced, so PLAY starts it on the beat and the bar;
  - the bass belongs to one deck at a time and changes over in the middle of the crossfader;
  - in the second half the tempo glides to the natural tempo of the new song;
  - the old song rings out in an echo over the last sixth of the way.
- MIX (large button in the middle) does the whole transition: it waits for the next four-bar line of the playing song,
  starts the other deck there and moves the crossfader over the chosen number of bars (4, 8, 16 or 32, 16 at first).
  When less of the old song is left, it takes the longest of these that fits, or what is left. At the end the old deck
  stops and the new one leads. Pressing MIX again stops the crossfader where it is. Taking the crossfader by hand
  does the same. Pressing MIX with both decks playing goes on from where the crossfader is.
- Without a beat grid on both songs, or when their tempos are more than 16 % apart even at half or double time, there
  is no beat to match: MIX lets the old song ring out in an echo and starts the new one on the bar.
- Both songs are brought to the same loudness when they are loaded. TRIM stays at 0 and works on top.
- The help never moves a knob of the owner. It works beside EQ and faders.

## Screen

- Middle, 344 px: two channel strips with TRIM, HI, MID, LOW, fader and meter; between them MIX with its ring of
  progress, one line that says what happens now, the number of bars, and SMART. Below, over the full width and exactly
  centred, the crossfader. No effects, no headphone controls, no curve button.
- Each deck: one row with the hot cues A to D on the left and four small knobs on the right, where E to H were: ECHO,
  REVERB, FLANGER, ROLL. At 0 an effect is off, further up it gets stronger. All four can run together. ROLL repeats the
  last piece of the song: the further up, the shorter the piece (1, 1/2, 1/4, 1/8, 1/16 beat), for a build-up. The
  effects always start at 0. Two small controls sit in the upper corners round the wheel: FILTER on the left, the
  length of the effects in beats on the right. The wheel is 272 px instead of 288 px to make room for the row.
- The round headphone buttons under the channel faders only show while a headphone output is chosen.
- Settings get a part DJ DECK while the deck is open: HEADPHONES (output, MIX, LEVEL), CROSSFADER (SMOOTH or SHARP) and
  the effect on the FILTER knob.
- Deck A has the program colour, deck B its partner, everywhere: letter, times, wheel, lamps, meters, waves, knobs, the
  A and B in the queue and the ends of the crossfader.

| Theme | Deck A | Deck B |
|---|---|---|
| acid | lime | blue `#4aa8ff` |
| ice | cyan | amber `#ffa63d` |
| magma | orange | sky `#3ccbff` |
| uv | violet | gold `#ffd23f` |

- While a track is being loaded its deck says LOADING and the name of the song, a light runs round the wheel and the
  frame of the deck pulses in its colour. The old song stays usable until the new one is there.

## Also

- Two switches in the settings say where the title of the song, the bar counter and the dots lie over the picture:
  INFO ON STAGE (on at first) and INFO IN OUTPUT (off at first). Off means nothing but the picture.
- One notch of the mouse wheel moves the queue by one song.
