/**
 * A visual is one thing the stage can show: a native 3D scene or a MilkDrop preset. To the owner
 * they are one list. The arrow keys, the rail, the list and AUTO all move through it, and every
 * change from one visual to another goes through a Transition.
 *
 * This file is the contract between the parts: the stage (StageView: two MilkDrop decks, the native
 * scenes and the mixer), the show logic (Director: AUTO, history, what comes next) and the windows.
 * Types and plain data only.
 */
import type { StagePreset } from './link';

/** 'scene:<slug>' for a native scene, 'builtin:<slug>' or 'lib:<hash>' for a preset. */
export type VisualId = string;

export type VisualFamily = 'scene' | 'builtin' | 'library';

/** One entry of the list of everything that can be shown. */
export interface VisualEntry {
  id: VisualId;
  name: string;
  group: string;
  family: VisualFamily;
  /** How hard the visual hits, 0 (calm) to 1. Left out when nobody has judged it. */
  energy?: number;
}

/** How often AUTO changes the visual between drops: about every 25, 12 or 6 seconds. */
export const SHOW_PACES = ['calm', 'flow', 'wild'] as const;

export type ShowPace = (typeof SHOW_PACES)[number];

/** What AUTO and the arrow keys draw from. */
export const SHOW_MIXES = ['all', 'milkdrop', 'scenes'] as const;

export type ShowMix = (typeof SHOW_MIXES)[number];

export interface ShowSettings {
  /** The visual changes by itself. */
  auto: boolean;
  /** AUTO keeps the visual that shows. */
  locked: boolean;
  pace: ShowPace;
  mix: ShowMix;
}

export const DEFAULT_SHOW_SETTINGS: ShowSettings = { auto: true, locked: false, pace: 'flow', mix: 'all' };

/** All a window needs to show a visual. */
export type StageVisual =
  | { kind: 'scene'; id: VisualId; name: string; /** Index of the native scene. */ scene: number }
  | { kind: 'preset'; id: VisualId; name: string; preset: StagePreset };

/**
 * cut    the new picture at once
 * slam   for a drop: the old picture is drawn in before the beat, the new one bursts out on it
 * shock  a ring runs outward from the centre and leaves the new picture behind it
 * zoom   one flight: through the old picture into the new one
 * melt   the old picture flows apart like smoke while the new one already runs beneath it
 * luma   the bright parts of the new picture burn through first
 * swirl  both pictures twist round the centre and trade places
 * slice  bands jump over to the new picture one after the other, on the grid
 * whip   a fast pan with motion blur, in the direction of the arrow key
 */
export const TRANSITION_STYLES = ['cut', 'slam', 'shock', 'zoom', 'melt', 'luma', 'swirl', 'slice', 'whip'] as const;

export type TransitionStyle = (typeof TRANSITION_STYLES)[number];

export interface Transition {
  style: TransitionStyle;
  /** Length in seconds. 0 for a cut. */
  seconds: number;
  /**
   * Where in the transition its musical moment sits, 0..1: 0 starts on it, 1 ends on it. For slam it
   * is the drop itself: before it only the old picture shows, from it on the new one.
   */
  landing: number;
  /** The way a directional style moves: 1 brings the new picture in from the right, -1 from the left. */
  direction: 1 | -1;
  /** 0..1. Picks the variant (angle, centre, band pattern), so that every window draws the same transition. */
  seed: number;
}

export const CUT: Transition = { style: 'cut', seconds: 0, landing: 0, direction: 1, seed: 0 };

/** What the stage saw when it ran a visual out of sight, taken from a small copy of the picture. */
export interface CueLook {
  /** Share of the picture that is not black, 0..1. */
  lit: number;
  /** Share of the picture that is blown out to white, 0..1. */
  white: number;
  /** How much the picture changes from moment to moment, 0..1. 0 is a still. */
  motion: number;
}

/**
 * The stage as the show logic sees it. A visual that is cued runs out of sight until it is shown;
 * a newer cue takes the place of an older one.
 */
export interface VisualStage {
  /**
   * Prepares a visual so that show() can start at once. Resolves with how it looks once it runs
   * (null for a native scene), or false when a newer cue or show took its place. Rejects with an
   * Error for the owner when it does not load; what is in the picture is unaffected.
   */
  cue(visual: StageVisual): Promise<CueLook | null | false>;
  /**
   * Brings a visual into the picture, at once when it is the cued one, else as soon as it runs.
   * Resolves true when the transition has started and false when a newer show overtook it. Rejects
   * like cue(). A show during a transition starts from what is on the screen at that moment.
   */
  show(visual: StageVisual, transition: Transition): Promise<boolean>;
}
