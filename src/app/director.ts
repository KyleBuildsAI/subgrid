import { INTENSITY_RATE, type TrackAnalysis } from '../audio/analysis-core';
import type { GridOverride } from '../audio/features';
import { analysedGrid } from '../audio/tempo';
import { CUT, type ShowPace, type Transition, type TransitionStyle } from './visual';

/** Song seconds at the landing, with the transition to start ahead of it. */
export interface PlannedChange {
  time: number;
  kind: 'drop' | 'phrase' | 'timer';
  energy: number;
  transition: Transition;
}

type Timeline = Pick<TrackAnalysis, 'bpm' | 'beatOffset' | 'downbeat' | 'duration' | 'drops' | 'intensity'>;

// Target seconds between pictures before rounding to a musical phrase.
const PACE_SECONDS: Record<ShowPace, number> = { calm: 25, flow: 12, wild: 6 };
const BEATS_PER_BAR = 4; // Same metre as FeatureExtractor.
const DEFAULT_BEAT = 0.5; // Seconds at 120 BPM for effects without a tempo.
const MIN_HOLD = 4; // Seconds for a transition tail, scene preparation and the next lead-in.
const BUILD_BARS = 4; // Leave the last four bars of the build alone, even at calm pace.
const GRID_EPSILON = 0.0001; // Seconds of rounding in Float32 drop timestamps.
const SEEK_GAP = 0.25; // Seconds of disagreement with the frame clock, even at 1 Hz.
const BACKWARD_GAP = 0.03; // Seconds of jitter allowed by FeatureExtractor.
const LATE_BEATS = 0.25; // Beyond this, the intended downbeat would sound missed.
const MIN_PULL = 0.25; // Seconds to make the pull visible even at very high tempos.
const MAX_PULL = 0.7; // Seconds before a slow drop.
const MAX_SETTLE = 1.2; // Seconds after a slow drop.
const MAX_DISSOLVE = 4; // Seconds for the longest low-energy blend.
const LOW = ['melt', 'luma'] as const;
const MEDIUM = ['zoom', 'luma', 'swirl', 'melt'] as const;
const HIGH = ['shock', 'zoom', 'slice', 'swirl'] as const;

/** Plans only when the timeline or a choice changes. All clocks are in seconds. */
export class Director {
  private track: Timeline | null = null;
  private grid: GridOverride | null = null;
  private pace: ShowPace = 'flow';
  private enabled = true;
  private previous: TransitionStyle = 'cut';
  private time = 0;
  private clock = 0;
  private playing = false;
  private initialized = false;
  private origin = 0;
  private dropIndex = 0;
  private spentDrop = -Infinity;
  private pending: PlannedChange | null = null;
  private delivered = false;
  private start = 0;

  constructor(private readonly random: () => number) {}

  /** Start counting on the first presented frame, even between two unanalysed tracks. */
  setTrack(track: Timeline | null, grid = analysedGrid(track)): void {
    this.initialized = false;
    this.delivered = false;
    this.spentDrop = -Infinity;
    this.setAnalysis(track, grid);
  }

  /** Analysis arriving part way through a track keeps the last change as the reference. */
  setAnalysis(track: Timeline | null, grid = analysedGrid(track)): void {
    this.track = track;
    this.locateDrop();
    this.setGrid(grid);
  }

  /** Pass the same grid as the features after a tap, half or double. Null disables it. */
  setGrid(grid: GridOverride | null): void {
    this.grid = grid && grid.bpm > 0 ? grid : null;
    // The stage may still be starting an already delivered change.
    if (!this.delivered) this.schedule();
  }

  setPace(pace: ShowPace): void {
    if (pace === this.pace) return;
    this.pace = pace;
    if (!this.delivered) this.schedule();
  }

  /** Do not catch up on changes missed while AUTO was off or locked. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.initialized = false;
    this.schedule();
  }

  get plan(): PlannedChange | null {
    return this.pending;
  }

  /** Fraction travelled to the musical moment, for the eight pips. */
  get progress(): number {
    if (!this.pending) return 0;
    const span = this.pending.time - this.origin;
    return span <= 0 ? 1 : Math.max(0, Math.min(1, (this.time - this.origin) / span));
  }

  /** Count from the landing for AUTO, or the presented song time for a hand change. */
  changed(style: TransitionStyle, moment = this.delivered && this.pending ? this.pending.time : this.time): void {
    if (this.delivered && this.pending?.kind === 'drop') this.spentDrop = this.pending.time;
    this.previous = style;
    this.origin = moment;
    this.locateDrop();
    this.schedule();
  }

  /** A slow cue can try again one bar later. A missed drop is spent. */
  missed(): void {
    const plan = this.pending;
    if (!this.delivered || !plan) return;
    if (plan.kind === 'drop') {
      this.spentDrop = plan.time;
      this.origin = plan.time;
      this.locateDrop();
      this.schedule();
    } else {
      this.schedule(plan.time + BEATS_PER_BAR * this.beat);
    }
  }

  /** Return a change just once, on the first presented picture that can start it. */
  frame(time: number, now: number, playing: boolean): PlannedChange | null {
    const advance = time - this.time;
    const elapsed = this.playing && playing ? now - this.clock : 0;
    const jumped = advance < -BACKWARD_GAP || Math.abs(advance - elapsed) > SEEK_GAP;
    this.time = time;
    this.clock = now;
    this.playing = playing;
    if (jumped) this.spentDrop = -Infinity;
    if (!this.enabled) return null;
    if (!this.initialized || jumped) {
      this.initialized = true;
      this.origin = time;
      this.locateDrop();
      this.schedule();
    }
    if (this.track && time >= this.track.duration) this.pending = null;
    if (!playing || this.delivered || !this.pending || time < this.start) return null;
    let plan = this.pending;
    const late = time - plan.time > this.beat * LATE_BEATS;
    if (late && plan.kind === 'phrase') {
      this.schedule();
      if (!this.pending || time < this.start) return null;
      plan = this.pending;
    }
    if (plan.kind === 'drop' && time - plan.time > this.beat * LATE_BEATS) {
      plan.transition = CUT;
    } else {
      // Keep the tail intact. Only the run-up shrinks when a frame comes late.
      const transition = plan.transition;
      const before = Math.max(0, plan.time - time);
      const after = transition.seconds * (1 - transition.landing);
      transition.seconds = before + after;
      transition.landing = transition.seconds > 0 ? before / transition.seconds : 0;
    }
    this.delivered = true;
    return plan;
  }

  private get beat(): number {
    return this.grid ? 60 / this.grid.bpm : DEFAULT_BEAT;
  }

  private locateDrop(): void {
    const drops = this.track?.drops;
    this.dropIndex = 0;
    if (!drops) return;
    // A slam can be acknowledged before its drop has actually sounded.
    while (this.dropIndex < drops.length && (drops[this.dropIndex] < this.time || drops[this.dropIndex] <= this.spentDrop)) this.dropIndex++;
  }

  /** Average the bar starting at the last landing. One transient should not set the pace. */
  private sectionEnergy(bar: number): number | null {
    const values = this.track?.intensity;
    const from = Math.round(this.origin * INTENSITY_RATE);
    const to = Math.round((this.origin + bar) * INTENSITY_RATE);
    if (!values || from < 0 || to <= from || to > values.length) return null;
    let sum = 0;
    for (let i = from; i < to; i++) sum += values[i];
    return Number.isFinite(sum) ? sum / (to - from) : null;
  }

  private schedule(retry?: number): void {
    this.delivered = false;
    this.pending = null;
    const end = this.track?.duration ?? Infinity;
    if (!this.enabled || !this.initialized || this.time >= end) return;
    const grid = this.grid;
    const bar = this.beat * BEATS_PER_BAR;
    // Match the transition bands. FLOW aims for 16, 12 or 8 seconds.
    const section = this.sectionEnergy(bar);
    const scale = section === null ? 1 : section < 1 / 3 ? 4 / 3 : section < 2 / 3 ? 1 : 2 / 3;
    const target = PACE_SECONDS[this.pace] * scale;
    // Keep the original phrase grid without analysis. With energy, round to whole
    // bars and leave at least two bars for the transition and the next cue.
    const bars = section === null
      ? 2 ** Math.max(0, Math.round(Math.log2(target / bar)))
      : Math.max(2, Math.ceil(MIN_HOLD / bar), Math.round(target / bar));
    const pace = grid ? bar * bars : target;
    const drops = this.track?.drops;
    const drop = drops?.[this.dropIndex] ?? Infinity;
    let moment = this.origin + pace;
    if (grid) {
      // Invert the features' floor((beat - downbeat) / 4) on the corrected beat grid.
      const first = grid.offset + grid.downbeat * this.beat;
      // A variable number of bars counts from the previous landing, even when
      // its spacing was different. Fixed phrases stay anchored to the last drop.
      const previousDrop = this.dropIndex && drops ? drops[this.dropIndex - 1] : null;
      const anchor = section !== null && this.origin > 0 ? this.origin : previousDrop;
      const anchorBar = anchor === null ? Math.ceil(-first / bar) : Math.round((anchor - first) / bar);
      const base = first + anchorBar * bar;
      const earliest = Math.max(this.time, this.origin + pace / 2);
      moment = base + Math.ceil((earliest - base - GRID_EPSILON) / pace) * pace;
    } else if (moment < this.time) {
      moment += Math.ceil((this.time - moment) / pace) * pace;
    }
    if (retry !== undefined) moment = retry;
    const build = Math.min(BUILD_BARS * bar, pace / 2);
    const isDrop = drop < end && drop <= moment + build + GRID_EPSILON;
    if (isDrop) moment = drop;
    if (moment >= end) return;
    const energy = this.energyAt(moment);
    const transition = this.transition(isDrop, energy);
    this.pending = { time: moment, kind: isDrop ? 'drop' : grid ? 'phrase' : 'timer', energy, transition };
    this.start = Math.max(this.origin, moment - transition.seconds * transition.landing);
  }

  private energyAt(moment: number): number {
    const values = this.track?.intensity;
    if (!values?.length) return 0.5;
    const x = Math.max(0, Math.min(values.length - 1, moment * INTENSITY_RATE));
    const i = Math.floor(x);
    const value = values[i] + ((values[i + 1] ?? values[i]) - values[i]) * (x - i);
    return Number.isFinite(value) ? value : 0.5;
  }

  private transition(drop: boolean, energy: number): Transition {
    const beat = this.beat;
    if (drop) {
      const pull = Math.min(MAX_PULL, Math.max(MIN_PULL, beat));
      const seconds = pull + Math.min(MAX_SETTLE, beat * 2);
      return { style: 'slam', seconds, landing: pull / seconds, direction: 1, seed: this.random() };
    }
    // Split normalized intensity into equal thirds. A drop always takes precedence.
    const styles: readonly TransitionStyle[] = energy < 1 / 3 ? LOW : energy < 2 / 3 ? MEDIUM : HIGH;
    const excluded = styles.indexOf(this.previous);
    const count = styles.length - Number(excluded >= 0);
    const index = Math.floor(this.random() * count);
    const style = styles[excluded >= 0 && index >= excluded ? index + 1 : index];
    const seconds = styles === HIGH ? 2 * beat : styles === MEDIUM ? BEATS_PER_BAR * beat : Math.min(MAX_DISSOLVE, 2 * BEATS_PER_BAR * beat);
    const landing = style === 'shock' ? 0 : style === 'slice' ? 1 : 0.5;
    return { style, seconds, landing, direction: 1, seed: this.random() };
  }
}
