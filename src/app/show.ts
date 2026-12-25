import type { MilkPresetFailure } from '../milk/milk-types';
import type { Director, PlannedChange } from './director';
import { CUT, DEFAULT_SHOW_SETTINGS, type CueLook, type ShowMix, type ShowSettings, type StageVisual, type Transition, type VisualEntry, type VisualFamily, type VisualId, type VisualStage } from './visual';
import type { VisualList } from './visual-list';

// Seconds for arrow, list and emergency changes respectively.
const WHIP_SECONDS = 0.45;
const ZOOM_SECONDS = 0.6;
const RECOVERY_SECONDS = 0.25;
const HISTORY_LIMIT = 256; // Visits, including the current picture.
const MIN_LIT = 0.02; // Share of lit pixels below which a picture looks blank.
const MAX_WHITE = 0.85; // Share of white pixels above which it looks blown out.
const MIN_MOTION = 0.001; // Fraction of change below which a playing picture looks frozen.
const WEIGHTS = { scene: 30, builtin: 30, library: 40 }; // Relative shares among eligible families.

/** The selection to display in the rail, with its one-based list position. */
export interface Showing {
  id: VisualId;
  name: string;
  place: number;
  automatic: boolean;
  /** 1 forward, -1 back. AUTO always goes forward. The LED row follows it. */
  direction: 1 | -1;
}

/** The draw waiting for the next arrow or musical moment. */
export interface Upcoming {
  id: VisualId;
  name: string;
  ready: boolean;
}

/** The first stage owns the picture. The optional output follows it. */
export interface ShowOptions {
  stage: VisualStage;
  output?: VisualStage | null;
  director: Director;
  list: VisualList;
  load: (id: VisualId) => Promise<StageVisual>;
  random: () => number;
  settings?: ShowSettings;
  onChange?: (change: Showing) => void;
  /** Follows rapid presses before a load settles, including a rollback on failure. */
  onTarget?: (selection: Showing | null) => void;
  onUpcoming?: (upcoming: Upcoming | null) => void;
  onFailure?: (message: string) => void;
  onSettings?: (settings: Readonly<ShowSettings>) => void;
}

type Direction = 1 | -1;

interface Request {
  source: 'start' | 'pick' | 'step' | 'history' | 'next' | 'auto' | 'recovery';
  transition: Transition;
  /** Visit this request goes to. Without one it starts a new end of the history. */
  historyIndex?: number;
  plan?: PlannedChange;
}

interface Choice {
  entry: VisualEntry;
  visual: StageVisual | null;
  ready: boolean;
  // Once requested, show owns this choice and the warm-up result is obsolete.
  request: Request | null;
}

function dead(look: CueLook): boolean {
  return look.lit < MIN_LIT || look.white > MAX_WHITE || look.motion < MIN_MOTION;
}

/** A family keeps its own round. An unplayed candidate stays in it if it loses on energy. */
class Family {
  readonly seen = new Set<VisualId>();
  readonly entries: VisualEntry[] = [];

  constructor(readonly name: VisualFamily) {}

  draw(allowed: (entry: VisualEntry) => boolean, energy: number, random: () => number): VisualEntry {
    // Partition the family's own array in place. The unified list never moves.
    let count = this.collect(allowed);
    if (!count) {
      this.seen.clear();
      count = this.collect(allowed);
    }
    const index = Math.floor(random() * count);
    const first = this.entries[index];
    if (count === 1) return first;
    const other = Math.floor(random() * (count - 1));
    const second = this.entries[other < index ? other : other + 1];
    return Math.abs((second.energy ?? 0.5) - energy) < Math.abs((first.energy ?? 0.5) - energy) ? second : first;
  }

  private collect(allowed: (entry: VisualEntry) => boolean): number {
    let count = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (this.seen.has(entry.id) || !allowed(entry)) continue;
      this.entries[i] = this.entries[count];
      this.entries[count++] = entry;
    }
    return count;
  }
}

/** Keeps output latency and errors out of the primary stage's decisions. */
class Output {
  private showing: StageVisual | null = null;
  private queued: Choice | null = null;
  private cued: Choice | null = null;
  private refused: Choice | null = null;
  private readonly reported = new WeakSet<StageVisual>();

  constructor(private readonly stage: VisualStage, private readonly report: (message: string) => void) {}

  detach(): void {
    this.showing = null;
    this.queued = this.cued = this.refused = null;
  }

  async show(visual: StageVisual, transition: Transition): Promise<void> {
    this.showing = visual;
    this.queued = this.cued = this.refused = null;
    try {
      await this.stage.show(visual, transition);
    } catch {
      if (this.showing === visual) this.failed(visual);
    }
    if (this.showing !== visual) return;
    this.showing = null;
    if (this.queued) void this.cue(this.queued);
  }

  async cue(choice: Choice): Promise<void> {
    const visual = choice.visual;
    if (!visual || this.cued === choice) return;
    // Let a new output open on the current picture. A press takes priority.
    if (this.showing && !choice.request) {
      this.queued = choice;
      return;
    }
    this.queued = null;
    this.cued = choice;
    try {
      await this.stage.cue(visual);
    } catch {
      if (this.cued !== choice) return;
      this.refused = choice;
      this.check(choice);
    }
  }

  // Only report a difference once the primary accepted the cue or started the show.
  check(choice: Choice): void {
    if (choice === this.refused && choice.ready && choice.visual) this.failed(choice.visual);
  }

  private failed(visual: StageVisual): void {
    if (this.reported.has(visual)) return;
    this.reported.add(visual);
    this.report('The output window could not load ' + visual.name + '.');
  }
}

/** Owns navigation, one live load or cue, and the handoff between the two stages. */
export class Show {
  private readonly director: Director;
  private readonly list: VisualList;
  private readonly families = { scene: new Family('scene'), builtin: new Family('builtin'), library: new Family('library') };
  private readonly rounds = Object.values(this.families);
  private entries: readonly VisualEntry[] | null = null;
  private readonly skipped = new Set<VisualId>();
  private readonly history: VisualId[] = [];
  private cursor = -1;
  private output: Output | null = null;
  private configuration: ShowSettings;
  private running: StageVisual | null = null;
  private broken = false;
  private selection: Showing | null = null;
  private choice: Choice | null = null;
  private presenting: Choice | null = null;
  private nextUp: Upcoming | null = null;
  private time = 0;
  private now = 0;
  private playing = false;
  /** Last moment without music. A look sampled in silence says nothing about a preset. */
  private quietAt = -Infinity;
  private cueAt = Infinity;
  private transitionEnd = 0;

  constructor(private readonly options: ShowOptions) {
    this.director = options.director;
    this.list = options.list;
    this.configuration = { ...(options.settings ?? DEFAULT_SHOW_SETTINGS) };
    this.configure();
    this.setOutput(options.output ?? null);
  }

  get settings(): Readonly<ShowSettings> {
    return this.configuration;
  }

  get current(): Showing | null {
    return this.selection;
  }

  get upcoming(): Upcoming | null {
    return this.nextUp;
  }

  /** Cut in a saved selection before starting the regular cue cycle. */
  start(id: VisualId): void {
    const entry = this.list.entry(id) ?? this.list.entries[0];
    if (entry) this.choose(entry, { source: 'start', transition: CUT });
  }

  /** An output joining mid-show catches up from the actual picture, never a pending load. */
  setOutput(stage: VisualStage | null): void {
    this.output?.detach();
    this.output = stage ? new Output(stage, (message) => this.options.onFailure?.(message)) : null;
    if (!this.output) return;
    if (this.running) void this.output.show(this.running, CUT);
    if (this.choice?.visual) void this.output.cue(this.choice);
  }

  setSettings(changes: Partial<ShowSettings>): void {
    const before = this.configuration;
    const settings = { ...before, ...changes };
    if (settings.mix === before.mix && settings.auto === before.auto && settings.locked === before.locked && settings.pace === before.pace) return;
    this.configuration = settings;
    this.configure();
    this.refresh();
    this.options.onSettings?.(settings);
  }

  private configure(): void {
    this.director.setPace(this.settings.pace);
    this.director.setEnabled(this.settings.auto && !this.settings.locked);
  }

  /** Also call after the library replaces its entries or reports a new failure. */
  refresh(): void {
    if (this.choice?.request || !this.running) return;
    if (this.choice && this.allowed(this.choice.entry, this.settings.mix)) return;
    if (this.now >= this.transitionEnd) this.drawNext();
  }

  next(): void {
    if (this.navigate(1)) return;
    const choice = this.choice;
    const entry = choice && !choice.request ? choice.entry : this.draw(this.settings.mix);
    if (!entry) return;
    // Even a skipped arrow advances the round when the owner presses faster than a load.
    this.families[entry.family].seen.add(entry.id);
    this.choose(entry, { source: 'next', transition: this.whip(1) });
  }

  back(): void {
    this.navigate(-1);
  }

  /** A direct key has a direction. A click in the list zooms instead. */
  pick(id: VisualId, direction?: Direction): void {
    const entry = this.list.entry(id);
    if (!entry) {
      this.options.onFailure?.('This visual is no longer in the list.');
      return;
    }
    this.choose(entry, { source: 'pick', transition: direction ? this.whip(direction) : { style: 'zoom', seconds: ZOOM_SECONDS, landing: 0.5, direction: 1, seed: this.options.random() } });
  }

  step(direction: Direction): void {
    const from = this.choice?.request ? this.choice.entry.id : this.running?.id ?? null;
    const entry = this.list.step(from, direction, (candidate) => this.usable(candidate.id));
    if (entry) this.choose(entry, { source: 'step', transition: this.whip(direction) });
  }

  /** One call per presented picture. Song time and the monotonic frame clock are in seconds. */
  frame(time: number, now: number, playing: boolean): void {
    this.time = time;
    this.now = now;
    this.playing = playing;
    if (!playing) this.quietAt = now;
    const plan = this.director.frame(time, now, playing);
    if (now >= this.cueAt) this.drawNext();
    if (!plan) return;
    if (this.choice?.request) {
      this.director.missed();
      return;
    }
    const request: Request = { source: 'auto', plan, transition: plan.transition };
    if (this.choice?.ready) {
      this.choose(this.choice.entry, request);
    } else if (plan.kind === 'drop' && this.settings.mix !== 'milkdrop') {
      const scene = this.draw('scenes');
      // A native scene needs only its slot. Do not wait on a preset read at the drop.
      if (scene) this.choose(scene, request, { kind: 'scene', id: scene.id, name: scene.name, scene: this.list.positionOf(scene.id) - 1 });
      else this.director.missed();
    } else {
      this.director.missed();
    }
  }

  /** A broken running preset has no picture left. Take the cue even with AUTO off. */
  stopped(failure: MilkPresetFailure): void {
    if (this.running?.id === failure.id) this.broken = true;
    this.list.markFailed(failure.id, failure.message);
    if (this.choice?.entry.id === failure.id) {
      this.reject(this.choice);
      return;
    }
    if (this.broken && !this.choice?.request) this.recover();
  }

  private recover(): void {
    const entry = this.choice?.entry ?? this.draw(this.settings.mix);
    if (!entry) {
      this.options.onFailure?.('No other visual is available in this mix.');
      return;
    }
    this.choose(entry, { source: 'recovery', transition: { style: 'zoom', seconds: RECOVERY_SECONDS, landing: 0.5, direction: 1, seed: this.options.random() } });
  }

  private whip(direction: Direction): Transition {
    return { style: 'whip', seconds: WHIP_SECONDS, landing: 0.5, direction, seed: this.options.random() };
  }

  private navigate(direction: Direction): boolean {
    const request = this.choice?.request;
    // A new picture on its way ends the history, so nothing lies beyond it.
    if (request && request.historyIndex === undefined && direction > 0) return false;
    const from = request?.historyIndex ?? (request ? this.cursor + 1 : this.cursor);
    for (let i = from + direction; i >= 0 && i < this.history.length; i += direction) {
      const entry = this.list.entry(this.history[i]);
      // AUTO may have passed over it, but the owner has seen it and wants it back.
      if (!entry || this.list.isFailed(entry.id)) continue;
      this.choose(entry, { source: 'history', transition: this.whip(direction), historyIndex: i });
      return true;
    }
    return false;
  }

  private usable(id: VisualId): boolean {
    return !this.skipped.has(id) && !this.list.isFailed(id);
  }

  private allowed(entry: VisualEntry, mix: ShowMix): boolean {
    return !this.skipped.has(entry.id) && this.list.allows(entry, mix);
  }

  private draw(mix: ShowMix): VisualEntry | null {
    const list = this.list.entries;
    if (list !== this.entries) {
      this.entries = list;
      for (const family of this.rounds) family.entries.length = 0;
      for (const entry of list) this.families[entry.family].entries.push(entry);
    }
    const from = this.choice?.request ? this.choice.entry.id : this.running?.id;
    const allowed = (entry: VisualEntry) => entry.id !== from && this.allowed(entry, mix);
    let total = 0;
    for (const family of this.rounds) if (family.entries.some(allowed)) total += WEIGHTS[family.name];
    if (!total) return null;
    let ticket = this.options.random() * total;
    for (const family of this.rounds) {
      if (!family.entries.some(allowed)) continue;
      ticket -= WEIGHTS[family.name];
      if (ticket < 0) return family.draw(allowed, this.director.plan?.energy ?? 0.5, this.options.random);
    }
    return null;
  }

  private drawNext(): void {
    this.cueAt = Infinity;
    // Right will follow history. Warm that visit when AUTO can take it too.
    const forward = this.forwardVisit();
    const entry = forward && this.allowed(forward, this.settings.mix) ? forward : this.draw(this.settings.mix);
    if (entry) this.choose(entry, null);
    else {
      this.choice = null;
      this.publish(null);
    }
  }

  private forwardVisit(): VisualEntry | null {
    const index = this.forwardIndex();
    return index < 0 ? null : this.list.entry(this.history[index]);
  }

  private forwardIndex(): number {
    for (let i = this.cursor + 1; i < this.history.length; i++) {
      const entry = this.list.entry(this.history[i]);
      if (entry && !this.list.isFailed(entry.id)) return i;
    }
    return -1;
  }

  private publish(value: Upcoming | null): void {
    // A past manual choice can fall outside the mix. Right still goes there,
    // but the warm deck belongs to AUTO, so show the forward name dimmed.
    const forward = this.choice?.request ? null : this.forwardVisit();
    if (forward && forward.id !== value?.id) value = { id: forward.id, name: forward.name, ready: false };
    if (!value && !this.nextUp) return;
    this.nextUp = value;
    this.options.onUpcoming?.(value);
  }

  private describe(entry: VisualEntry, request: Request): Showing {
    const automatic = request.source === 'auto' || request.source === 'recovery';
    return { id: entry.id, name: entry.name, place: this.list.positionOf(entry.id), automatic, direction: automatic ? 1 : request.transition.direction };
  }

  private choose(entry: VisualEntry, request: Request | null, immediate?: StageVisual): void {
    this.cueAt = Infinity;
    const previous = this.choice;
    if (previous?.request?.plan && previous.request.plan === this.director.plan) this.director.missed();
    const reuse = !immediate && previous && !previous.request && previous.entry.id === entry.id;
    const choice: Choice = reuse ? previous : { entry, visual: immediate ?? null, ready: !!immediate, request };
    this.choice = choice;
    choice.request = request;
    if (request?.source === 'auto' || request?.source === 'recovery') {
      // Taking the visit that Right would take moves along the history instead of cutting it off.
      const forward = this.forwardIndex();
      request.historyIndex = forward >= 0 && this.history[forward] === entry.id ? forward : undefined;
    }
    this.publish(request ? null : { id: entry.id, name: entry.name, ready: false });
    if (request) this.options.onTarget?.(this.describe(entry, request));
    if (request && choice.visual) void this.present(choice);
    else if (!reuse) void this.prepare(choice);
  }

  private async prepare(choice: Choice): Promise<void> {
    const { entry } = choice;
    const began = this.now;
    try {
      choice.visual = await this.options.load(entry.id);
    } catch (error) {
      // A synchronously throwing loader must not recurse through the entire library.
      await Promise.resolve();
      this.failed(choice, error);
      return;
    }
    if (this.choice !== choice) return;
    if (choice.request) {
      void this.present(choice);
      return;
    }
    void this.output?.cue(choice);
    let look: CueLook | null | false;
    try {
      look = await this.options.stage.cue(choice.visual);
    } catch (error) {
      if (!choice.request) this.failed(choice, error);
      return;
    }
    // Taking a warming deck cancels its cue, even while show is still starting.
    if (this.choice !== choice || choice.request) return;
    if (look === false) {
      this.cancel(choice, false);
      return;
    }
    if (look && this.playing && this.quietAt < began && dead(look)) {
      this.skipped.add(entry.id);
      this.reject(choice);
      return;
    }
    choice.ready = true;
    this.output?.check(choice);
    this.publish({ id: entry.id, name: entry.name, ready: true });
  }

  private async present(choice: Choice): Promise<void> {
    const { entry, request, visual } = choice;
    if (!request || !visual) return;
    this.presenting = choice;
    let started: boolean;
    try {
      const starting = this.options.stage.show(visual, request.transition);
      if (request.source !== 'start' && request.source !== 'auto') void this.output?.cue(choice);
      started = await starting;
    } catch (error) {
      if (this.presenting === choice) this.presenting = null;
      this.failed(choice, error);
      return;
    }
    // A later load can fail before it ever calls show. Only a later show can
    // overtake a picture the stage has actually started.
    if (this.presenting !== choice) return;
    this.presenting = null;
    if (!started) {
      if (this.choice === choice) this.cancel(choice, false);
      return;
    }
    this.running = visual;
    this.broken = false;
    this.selection = this.describe(entry, request);
    if (request.historyIndex !== undefined && this.history[request.historyIndex] === entry.id) {
      this.cursor = request.historyIndex;
    } else if (this.history[this.cursor] !== entry.id) {
      this.history.length = this.cursor + 1;
      this.history.push(entry.id);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
      this.cursor = this.history.length - 1;
    }
    this.families[entry.family].seen.add(entry.id);
    const moment = request.plan && request.plan === this.director.plan ? request.plan.time : this.time;
    this.director.changed(request.transition.style, moment);
    choice.ready = true;
    this.output?.check(choice);
    void this.output?.show(visual, request.transition);
    this.list.clearFailure(entry.id);
    this.transitionEnd = this.now + request.transition.seconds;
    if (this.choice === choice || !this.choice?.request) {
      this.choice = null;
      this.publish(null);
      this.cueAt = this.transitionEnd;
    }
    this.options.onChange?.(this.selection);
    if (this.now >= this.cueAt) this.drawNext();
  }

  private failed(choice: Choice, error: unknown): void {
    if (this.choice !== choice) return;
    // The loader and the stage supply owner-facing Errors. Never display arbitrary rejection values.
    const message = error instanceof Error ? error.message : 'This visual could not be loaded.';
    this.list.markFailed(choice.entry.id, message);
    // A synchronous library notification may already have replaced this cue.
    if (this.choice === choice) this.reject(choice);
  }

  private reject(choice: Choice): void {
    const { entry, request } = choice;
    if (this.presenting === choice) this.presenting = null;
    this.choice = null;
    if (request?.source === 'pick' || request?.source === 'start') this.options.onFailure?.('Could not show ' + entry.name + '.');
    if (request?.source === 'step') {
      const next = this.list.step(entry.id, request.transition.direction, (candidate) => this.usable(candidate.id));
      if (next && next.id !== this.running?.id) return this.choose(next, request);
    }
    if (request?.source === 'history' && this.navigate(request.transition.direction)) return;
    if (request?.source === 'next' || request?.source === 'recovery' || request?.source === 'start') {
      const next = this.draw(this.settings.mix);
      if (next) return this.choose(next, request);
    }
    this.cancel(choice);
  }

  private cancel(choice: Choice, retryNow = true): void {
    if (choice.request?.plan === this.director.plan) this.director.missed();
    // A failed load cannot cancel an earlier show already in the hands of the stage.
    if (this.presenting) {
      this.choice = this.presenting;
      if (this.choice.request) this.options.onTarget?.(this.describe(this.choice.entry, this.choice.request));
      return;
    }
    this.choice = null;
    if (choice.request) this.options.onTarget?.(this.selection);
    if (this.broken && choice.request?.source !== 'recovery') return this.recover();
    // A false result means cancellation, not a bad visual. Never busy-loop on it.
    this.cueAt = this.transitionEnd;
    if (retryNow && this.now >= this.cueAt) this.drawNext();
    else this.publish(null);
  }
}
