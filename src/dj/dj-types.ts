/**
 * The contract between the DJ sound engine, the DJ screen and the operator window.
 * All times are seconds in the track, all tempo changes are fractions (0.04 = 4 % faster).
 */
import type { GridOverride } from '../audio/features';
import type { EqBand } from '../audio/engine';

export type DeckId = 'a' | 'b';
export const DECK_IDS: readonly DeckId[] = ['a', 'b'];

/** Pads A to D. */
export const HOT_CUES = 4;
/** Half the travel of the tempo fader. */
export const TEMPO_RANGES = [0.06, 0.1, 0.16, 1] as const;
export type TempoRange = (typeof TEMPO_RANGES)[number];
export const LOOP_BEATS = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32, 64] as const;
export const JUMP_BEATS = [1, 2, 4, 8, 16, 32] as const;
/** One turn of the platter, as on a record at 33 1/3 rpm. */
export const SECONDS_PER_TURN = 1.8;

/** Where the hand is: the lip adds to the running music, the ring holds the record and moves it exactly. */
export type Touch = 'lip' | 'ring';

export interface DeckLoop {
  start: number;
  end: number;
  active: boolean;
  /** Length in beats when it was set in beats, else null. */
  beats: number | null;
}

/** One object per deck, updated in place. Read it once per frame, never keep a copy. */
export interface DeckState {
  loaded: boolean;
  /** Increments on replacement, even when duration and BPM are unchanged. */
  loadId: number;
  duration: number;
  /** Where the platter is, extrapolated to now. */
  position: number;
  /** What comes out of the speakers now: position minus the output delay. */
  audiblePosition: number;
  playing: boolean;
  /** Held CUE or a held hot cue: plays until let go. */
  previewing: boolean;
  /** A hand holds the ring of the platter. */
  scratching: boolean;
  /** A hand is on the lip. The music runs on. */
  pushing: boolean;
  /** Speed of the platter now: 1 normal, 0 still, negative backwards. */
  speed: number;
  tempo: number;
  tempoRange: TempoRange;
  /** BPM of the track at tempo 0; null without a grid. */
  trackBpm: number | null;
  /** BPM as it plays now; null without a grid. */
  bpm: number | null;
  keyLock: boolean;
  quantize: boolean;
  slip: boolean;
  reverse: boolean;
  synced: boolean;
  master: boolean;
  cue: number;
  hotCues: (number | null)[];
  loop: DeckLoop | null;
}

/** The deck only needs sample access. A returned pair can go straight back to the
 * worklet without making a temporary Web Audio buffer or copying the samples. */
export interface DeckAudio extends Pick<AudioBuffer, 'sampleRate' | 'numberOfChannels' | 'length' | 'duration'> {
  getChannelData(index: number): Float32Array;
}
export type Recycle = (audio: DeckAudio) => void;

export interface DjDeck {
  readonly id: DeckId;
  readonly state: Readonly<DeckState>;
  /**
   * Replaces the track. The deck stands still at `startAt`, and the cue point is the first beat of the grid.
   * The audio thread owns the samples until replacement. A cache can accept the
   * old channels through recycle after both the live reader and its tail are done.
   */
  load(audio: DeckAudio, grid: GridOverride | null, startAt?: number, recycle?: Recycle): void;
  unload(): void;
  setGrid(grid: GridOverride | null): void;
  play(): void;
  pause(): void;
  /** CUE as on a club player: playing: back to the cue and stop. Standing elsewhere: sets the cue. On the cue: plays while held. */
  cueDown(): void;
  cueUp(): void;
  /** Moves without a click in the sound. With quantize the beat goes on. */
  seek(seconds: number): void;
  /** Shift arrows move by track seconds from the live head, even with quantize on. */
  seekBy(seconds: number): void;
  beatJump(beats: number): void;
  /** Bends the speed for a moment, -1 to 1; 0 lets go. */
  nudge(amount: number): void;
  /** A second hand on the ring takes over from one on the lip. */
  scratchStart(touch?: Touch): void;
  /**
   * Moves the platter by this many seconds of the track since the last call. `elapsed` is the time in seconds between
   * the two samples of the hand by the clock of the pointer; without it the time of arrival counts.
   */
  scratchBy(seconds: number, elapsed?: number): void;
  scratchEnd(): void;
  setTempo(tempo: number): void;
  /** Goes to this tempo little by little. The next command for tempo or sync ends it. */
  easeTempo(tempo: number, seconds: number): void;
  setTempoRange(range: TempoRange): void;
  setKeyLock(on: boolean): void;
  setQuantize(on: boolean): void;
  setSlip(on: boolean): void;
  setReverse(on: boolean): void;
  /** A late automatic match must ease into phase without jumping live audio. */
  setSync(on: boolean, gradual?: boolean): void;
  /** This deck gives the tempo. */
  setMaster(): void;
  loopIn(): void;
  loopOut(): void;
  /** Sets and starts a loop of this many beats from here; the same length again ends it. */
  loopBeats(beats: number): void;
  /** 0.5 halves, 2 doubles the running loop. */
  loopScale(factor: 0.5 | 2): void;
  /** Leaves the loop, or goes back into the last one. */
  loopToggle(): void;
  /** Sets the cue when the pad is empty, else jumps there; standing still it plays while held. */
  hotCueDown(index: number): void;
  hotCueUp(index: number): void;
  clearHotCue(index: number): void;
  setHotCues(cues: readonly (number | null)[]): void;
}

export const COLOR_FX = ['filter', 'space', 'echo', 'crush', 'noise', 'sweep'] as const;
export type ColorFx = (typeof COLOR_FX)[number];
/** One knob each on every deck, in this order. */
export const BEAT_FX = ['echo', 'reverb', 'flanger', 'roll'] as const;
export type BeatFx = (typeof BEAT_FX)[number];
/** The roll knob has five equal steps above 0. Further up the repeated piece gets shorter. */
export const ROLL_BEATS = [1, 1 / 2, 1 / 4, 1 / 8, 1 / 16] as const;
export const FX_BEATS = [1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8] as const;
export type FaderCurve = 'smooth' | 'sharp';

/** All knobs run 0 to 1 with 0.5 in the middle, unless a range is given. */
export interface DjMixer {
  setTrim(id: DeckId, value: number): void;
  setEq(id: DeckId, band: EqBand, value: number): void;
  /** -1 to 1, 0 is off. */
  setColor(id: DeckId, value: number): void;
  setColorFx(type: ColorFx): void;
  setFader(id: DeckId, value: number): void;
  /** -1 is deck A alone, 1 is deck B alone. Smooth holds full level to the middle, then fades by cosine to the far end. */
  setCrossfader(value: number): void;
  setCrossfaderCurve(curve: FaderCurve): void;
  /** 0 is off and lets the effect ring out. All four can run together. */
  setDeckFx(id: DeckId, type: BeatFx, amount: number): void;
  /** The time of echo and flanger. The roll takes its length from its own knob, see ROLL_BEATS. */
  setDeckFxBeats(id: DeckId, beats: number): void;
  /** Brings a song to the common loudness, as a factor. It has no knob; TRIM works on top. */
  setAutoGain(id: DeckId, gain: number): void;
  /**
   * The help of SMART and MIX beside the owner's knobs. `low` is how much of the bass stays, 0 to 1. `echo` is how much
   * goes into an echo that rings out on its own, 0 to 1.
   */
  setBlend(id: DeckId, low: number, echo: number): void;
  /** Pre-fader listening in the headphones. */
  setCue(id: DeckId, on: boolean): void;
  /** 0 is the cued decks alone, 1 is the master alone. */
  setPhonesMix(value: number): void;
  setPhonesLevel(value: number): void;
  /** Null turns the headphone output off. Rejects when the device cannot be used. */
  setPhonesDevice(deviceId: string | null): Promise<void>;
  /** Peak level in front of the channel fader, 0 to 1, to match two songs before the second one is let in. */
  level(id: DeckId): number;
  masterLevel(): number;
}

export interface DjEngine {
  readonly decks: Readonly<Record<DeckId, DjDeck>>;
  readonly mixer: DjMixer;
  /** The deck the audience hears most; the pictures follow it. Null while both are silent. */
  readonly leading: DeckId | null;
  /** Call once per frame: brings every DeckState up to now. */
  update(): void;
  onEnded: ((id: DeckId) => void) | null;
  onError: ((message: string) => void) | null;
}

export const MIX_BARS = [4, 8, 16, 32] as const;
export type MixBars = (typeof MIX_BARS)[number];

/** Updated in place, once per frame. */
export interface MixStatus {
  /** waiting: for the bar line on which the other deck starts. */
  phase: 'idle' | 'waiting' | 'mixing';
  from: DeckId | null;
  to: DeckId | null;
  /** 0 to 1 over the whole transition. */
  progress: number;
  /** Beats until the start while waiting, beats left while mixing; null without a grid. */
  beats: number | null;
}

/** Implemented by `SmartMix` in smart-mix.ts: `new SmartMix(engine, moveCrossfader)`. */
export interface DjAssistant {
  readonly status: Readonly<MixStatus>;
  /** SMART: the crossfader takes care of bass, tempo and echo. */
  setSmart(on: boolean): void;
  setBars(bars: MixBars): void;
  /** MIX: starts the transition, or stops it where it is. Returns why it cannot start, else null. */
  press(): string | null;
  /** The owner moved the crossfader. Ends an automatic transition. */
  crossfaderMoved(value: number): void;
  /** Call once per frame after `DjEngine.update`. */
  update(): void;
  /** Takes all help out of the sound, for closing the deck. */
  release(): void;
}
