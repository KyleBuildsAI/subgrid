import { DECK_IDS, MIX_BARS, type DeckId, type DeckState, type DjAssistant, type DjEngine, type MixBars, type MixStatus } from './dj-types';

function unit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function blendAt(progress: number) {
  const angle = unit((progress - 0.45) / 0.1) * Math.PI / 2;
  return {
    lowFrom: progress >= 0.55 ? 0 : Math.cos(angle),
    lowTo: Math.sin(angle),
    echo: unit((progress - 0.83) / 0.17),
    tempo: unit(2 * progress - 1),
  };
}

export function chooseBars(wanted: MixBars, remaining: number): number {
  for (let i = MIX_BARS.length - 1; i >= 0; i--) {
    const bars = MIX_BARS[i];
    if (bars <= wanted && bars <= remaining + 1e-9) return bars;
  }
  return Math.max(0, remaining);
}

export function nextLine(position: number, bpm: number, origin: number, bars = 4): number {
  const seconds = bars * 240 / bpm;
  return origin + (1 + Math.floor((position - origin) / seconds + 1e-10)) * seconds;
}

export function canMatch(first: number | null, second: number | null): boolean {
  if (!first || !second) return false;
  const ratio = Math.max(first, second) / Math.min(first, second);
  return ratio <= 1.16 || (ratio >= 2 / 1.16 && ratio <= 2 * 1.16);
}

export function commonTempo(bpm: number, natural: number): number {
  const ratio = natural < bpm * 0.75 ? 0.5 : natural > bpm * 1.5 ? 2 : 1;
  return bpm * ratio / natural - 1;
}

export function other(id: DeckId): DeckId {
  return id === 'a' ? 'b' : 'a';
}

export function end(id: DeckId): number {
  return id === 'a' ? -1 : 1;
}

export function progressFrom(id: DeckId, cross: number): number {
  return unit((1 - end(id) * cross) / 2);
}

export function gridOrigin(state: Readonly<DeckState>): number {
  // The audio thread reports the actual downbeat. A cue is only a fallback for simpler engines.
  return 'gridOrigin' in state && typeof state.gridOrigin === 'number' ? state.gridOrigin : state.cue;
}

export function waitDistance(state: Readonly<DeckState>, match: boolean): number {
  if (!state.trackBpm) return 0;
  const line = nextLine(state.position, state.trackBpm, gridOrigin(state), match ? 4 : 1);
  if (!state.loop?.active && line >= state.duration) return 0;
  return line - state.position;
}

export function loopTurns(state: Readonly<DeckState>): number {
  return 'loopTurns' in state && typeof state.loopTurns === 'number' ? state.loopTurns : 0;
}

export function travel(previous: number, turns: number, state: Readonly<DeckState>) {
  const distance = state.position - previous;
  const loop = state.loop;
  if (!loop?.active || state.reverse) return { distance: Math.max(0, distance), turns: 0 };
  // The extrapolated position can wrap one report before the turn counter advances.
  const completed = Math.max(loopTurns(state), turns + (distance < 0 ? 1 : 0));
  return { distance: distance + (completed - turns) * (loop.end - loop.start), turns: completed };
}

export function mixLength(state: Readonly<DeckState>, bars: MixBars): number {
  if (!state.trackBpm) return 4;
  const bar = 240 / state.trackBpm;
  const remaining = state.loop?.active ? Infinity : (state.duration - state.position) / bar;
  return chooseBars(bars, remaining) * bar;
}

const GLIDE_SECONDS = 0.6;
/** The audio thread confirms PLAY and PAUSE with its next report. A busy computer can hold that up. */
const ANSWER_SECONDS = 1;
/** A song that is left alone at the other one's tempo goes back to its own in this time. */
const EASE_SECONDS = 8;

interface Move {
  from: DeckId;
  to: DeckId;
  match: boolean;
  cross: number;
  previous: number;
  turns: number;
  remaining: number;
  length: number;
  started: number;
  /** Where the crossfader stood at the press. While waiting it glides to the end of the old song. */
  pressed: { at: number; cross: number };
  awaitingPlay: boolean;
}

interface Help {
  loaded: boolean;
  loadId: number;
  bpm: number | null;
  tempo: number;
  synced: boolean;
  /** Standing still, neither in SYNC nor MASTER: only the owner changes the tempo of such a deck. */
  idle: boolean;
  handsOff: boolean;
  /** When SMART last asked for SYNC. */
  requested: number;
  owned: boolean;
  /** Until then a deck that leaves SYNC does so on our own command, which its reports show late. */
  leaving: number;
}

function initialHelp(): Help {
  return { loaded: false, loadId: 0, bpm: null, tempo: 0, synced: false, idle: false, handsOff: false,
    requested: -Infinity, owned: false, leaving: -Infinity };
}

export function changedSong(previous: Help, state: Readonly<DeckState>): boolean {
  return previous.loaded !== state.loaded || previous.loadId !== state.loadId;
}

export class SmartMix implements DjAssistant {
  readonly status: MixStatus = { phase: 'idle', from: null, to: null, progress: 0, beats: null };
  private readonly help = { a: initialHelp(), b: initialHelp() };
  private readonly levels = { a: [1, 0], b: [1, 0] };
  private smart = true;
  private bars: MixBars = 16;
  private cross = 0;
  private from: DeckId | null = null;
  private move?: Move;
  private glide?: { to: DeckId; tempo: number; last: number; pending: number[]; before: number };
  private stopping: DeckId | null = null;
  private stopDeadline = 0;
  private finished: DeckId | null = null;
  private together = false;

  constructor(private readonly engine: DjEngine, private readonly moveCrossfader: (value: number) => void,
    private readonly clock = () => performance.now() / 1000) {}

  setSmart(on: boolean): void {
    this.smart = on;
    if (!on && !this.move) this.clearHelp();
    if (on) this.update();
  }

  setBars(bars: MixBars): void {
    this.bars = bars;
  }

  private observe(id: DeckId, waitingForGrid: boolean): boolean {
    const { state } = this.engine.decks[id];
    let help = this.help[id];
    const changed = changedSong(help, state);
    const idle = state.loaded && !state.playing && !state.synced && !state.master;
    if (changed) {
      if (this.finished === id) this.finished = null;
      help = this.help[id] = initialHelp();
    } else if (this.glide?.to === id && state.master && help.tempo !== state.tempo) {
      // Reports may acknowledge several moves at once. A value we never sent belongs to the owner.
      const index = this.glide.pending.indexOf(state.tempo);
      if (index < 0) help.handsOff = true;
      else this.glide.pending.splice(0, index + 1);
    } else if (state.loaded && !state.synced && !state.master && this.glide?.to !== id &&
        ((help.synced && this.clock() >= help.leaving) ||
         (help.tempo !== state.tempo && ((idle && help.idle) || waitingForGrid)))) {
      help.handsOff = true;
      help.owned = false;
    }
    Object.assign(help, { loaded: state.loaded, loadId: state.loadId, bpm: state.trackBpm,
      synced: state.synced, tempo: state.tempo, idle });
    return changed;
  }

  private prepare(from: DeckId, to: DeckId, gradual = false): void {
    const deck = this.engine.decks[to];
    const help = this.help[to];
    const now = this.clock();
    // Several frames may pass before a report shows the last command.
    const synced = deck.state.synced && now >= help.leaving;
    if (!deck.state.loaded || help.handsOff || synced || now < help.requested + ANSWER_SECONDS ||
        !canMatch(this.engine.decks[from].state.bpm, deck.state.trackBpm)) return;
    help.requested = now;
    help.owned = true;
    if (gradual) deck.setSync(true, true);
    else deck.setSync(true);
  }

  private unsync(id: DeckId, always = false): void {
    const help = this.help[id];
    if (help.owned || always) {
      this.engine.decks[id].setSync(false);
      help.leaving = this.clock() + ANSWER_SECONDS;
    }
    this.disown(id);
  }

  private disown(id: DeckId): void {
    Object.assign(this.help[id], { owned: false, requested: -Infinity });
  }

  private blend(id: DeckId, low: number, echo: number): void {
    const previous = this.levels[id];
    if (previous[0] === low && previous[1] === echo) return;
    this.engine.mixer.setBlend(id, low, echo);
    this.levels[id] = [low, echo];
  }

  private neutral(): void {
    for (const id of DECK_IDS) this.blend(id, 1, 0);
  }

  private clearHelp(): void {
    this.together = false;
    this.neutral();
    this.glide = undefined;
    for (const id of DECK_IDS) this.unsync(id);
  }

  private handover(from: DeckId, to: DeckId, share: number, gradual: boolean): void {
    const old = this.engine.decks[from];
    const incoming = this.engine.decks[to];
    if (this.help[to].handsOff || this.help[from].handsOff) return;
    if (!this.glide) {
      if (!old.state.bpm || !incoming.state.trackBpm) return;
      const tempo = commonTempo(old.state.bpm, incoming.state.trackBpm);
      this.glide = { to, tempo, last: incoming.state.tempo, pending: [tempo], before: old.state.tempo };
      if (!incoming.state.master) incoming.setMaster();
      this.disown(to);
      if (!old.state.synced) old.setSync(true, gradual);
      Object.assign(this.help[from], { owned: true, requested: this.clock() });
    }
    const tempo = share === 1 ? 0 : this.glide.tempo * (1 - share);
    if (tempo !== this.glide.last) {
      incoming.setTempo(tempo);
      this.glide.last = tempo;
      this.glide.pending.push(tempo);
    }
  }

  private assist(from: DeckId, match: boolean, gradual = false): void {
    const to = other(from);
    const progress = progressFrom(from, this.cross);
    const shape = blendAt(progress);
    if (!match && this.move) {
      this.blend(from, 0, 1);
      this.blend(to, 1, 0);
      return;
    }
    this.blend(from, shape.lowFrom, shape.echo);
    this.blend(to, shape.lowTo, 0);
    // In the exact middle nobody has decided yet: the running song keeps the lead.
    if (match && (progress > 0.5 || this.glide)) this.handover(from, to, shape.tempo, gradual);
    if (!this.move && progress === 0 && this.glide) {
      if (!this.help[from].handsOff && !this.help[to].handsOff) {
        this.engine.decks[from].setMaster();
        this.engine.decks[to].setSync(true);
        this.disown(from);
        Object.assign(this.help[to], { owned: true, requested: this.clock() });
      }
      this.glide = undefined;
    }
    if (!this.move && progress === 1) {
      this.from = to;
      this.glide = undefined;
      this.blend(from, 0, 0);
    }
  }

  private stopMove(): void {
    this.move = undefined;
    Object.assign(this.status, { phase: 'idle', from: null, to: null, progress: 0, beats: null });
    if (!this.smart) this.clearHelp();
  }

  private position(value: number): void {
    this.cross = value;
    this.moveCrossfader(value);
  }

  press(): string | null {
    if (this.move) {
      this.stopMove();
      this.update();
      return null;
    }
    this.update();
    const { decks, leading } = this.engine;
    const from = leading && decks[leading].state.playing ? leading :
      decks.a.state.playing ? 'a' : decks.b.state.playing ? 'b' : null;
    if (!from) return 'Press PLAY on a deck first.';
    const to = other(from);
    const old = decks[from].state;
    const incoming = decks[to].state;
    if (!incoming.loaded) return 'Load a song on deck ' + to.toUpperCase() + ' first.';
    if (old.reverse) return 'Switch REV off on deck ' + from.toUpperCase() + ' first.';
    const match = canMatch(old.bpm, incoming.trackBpm) && !this.help[to].handsOff && !this.help[from].handsOff;
    this.finished = null;
    if (match) this.prepare(from, to);
    this.from = from;
    if (this.glide?.to !== to) this.glide = undefined;
    const wait = incoming.playing ? 0 : waitDistance(old, match);
    const move = this.move = { from, to, match, previous: old.position, turns: loopTurns(old), cross: this.cross, remaining: wait,
      length: 0, started: 0, pressed: { at: this.clock(), cross: this.cross }, awaitingPlay: false };
    Object.assign(this.status, { phase: 'waiting', from, to, progress: 0, beats: old.trackBpm ? wait * old.trackBpm / 60 : null });
    if (!wait) this.start(move);
    return null;
  }

  private start(move: Move): void {
    const old = this.engine.decks[move.from].state;
    const incoming = this.engine.decks[move.to];
    if (!incoming.state.playing) {
      // The new song comes in from silence, wherever the crossfader stood while it was not playing.
      if (this.cross !== end(move.from)) this.position(end(move.from));
      if (incoming.state.position >= incoming.state.duration) incoming.seek(incoming.state.cue);
      // Quantize puts the first bar on the bar of the running song, also for an owner who keeps it off.
      const loose = move.match && !incoming.state.quantize;
      if (loose) incoming.setQuantize(true);
      incoming.play();
      if (loose) incoming.setQuantize(false);
      move.awaitingPlay = !incoming.state.playing;
    }
    move.cross = this.cross;
    this.status.phase = 'mixing';
    move.started = this.clock();
    move.length = move.remaining = move.match ? mixLength(old, this.bars) : 4;
    this.status.beats = move.match ? move.length * old.trackBpm! / 60 : null;
    this.together = !move.awaitingPlay;
    this.assist(move.from, move.match);
  }

  private finish({ from, to, match }: Move): void {
    const old = this.engine.decks[from];
    const incoming = this.engine.decks[to];
    if (this.cross !== end(to)) this.position(end(to));
    if (match && !this.help[to].handsOff && this.glide?.last !== 0) incoming.setTempo(0);
    this.unsync(from, old.state.synced);
    if (old.state.playing) old.pause();
    this.finished = from;
    this.stopping = from;
    this.stopDeadline = this.clock() + ANSWER_SECONDS;
    this.from = to;
    this.together = false;
    this.glide = undefined;
    this.neutral();
    this.stopMove();
  }

  /** One of the two songs is gone. The other one plays on alone. */
  private recover(): void {
    const { move, glide } = this;
    const { a: first, b: second } = this.engine.decks;
    const left = first.state.playing ? 'a' : second.state.playing ? 'b' : null;
    const help = left && this.help[left];
    const borrowed = !!help && !help.handsOff && (help.owned || glide?.to === left);
    this.stopMove();
    this.clearHelp();
    this.from = left;
    if (!left) return;
    const tempo = glide && glide.to !== left ? glide.before : 0;
    if (borrowed && this.engine.decks[left].state.tempo !== tempo) this.engine.decks[left].easeTempo(tempo, EASE_SECONDS);
    // A crossfader that the owner has set stays there: it may keep this song silent.
    if (move) this.position(end(left));
  }

  private advance(move: Move): void {
    const old = this.engine.decks[move.from].state;
    const incoming = this.engine.decks[move.to].state;
    const { distance, turns } = travel(move.previous, move.turns, old);
    move.turns = turns;
    move.previous = old.position;
    if (!old.playing) {
      if (old.position >= old.duration && old.loaded && incoming.loaded) {
        if (this.status.phase === 'waiting') this.start(move);
        this.finish(move);
      } else this.recover();
      return;
    }
    if (old.reverse) {
      this.stopMove();
      return;
    }
    if (this.status.phase === 'waiting') {
      if (move.match) this.prepare(move.from, move.to);
      move.remaining -= distance;
      const { at, cross } = move.pressed;
      const glide = cross + (end(move.from) - cross) * unit((this.clock() - at) / GLIDE_SECONDS);
      if (this.cross !== glide) this.position(glide);
      this.status.beats = old.trackBpm ? Math.max(0, move.remaining * old.trackBpm / 60) : null;
      if (move.remaining <= 1e-9 || incoming.playing) this.start(move);
      return;
    }
    const elapsed = this.clock() - move.started;
    if (incoming.playing) {
      move.awaitingPlay = false;
      this.together = true;
    } else if (!move.awaitingPlay || elapsed > ANSWER_SECONDS) {
      this.recover();
      return;
    }
    move.remaining = move.match ? move.remaining - distance : move.length - elapsed;
    const progress = move.remaining <= 1e-9 ? 1 : unit(1 - move.remaining / move.length);
    this.status.progress = progress;
    this.status.beats = move.match ? Math.max(0, move.remaining * old.trackBpm! / 60) : null;
    const value = move.cross + (end(move.to) - move.cross) * progress;
    if (this.cross !== value) this.position(value);
    this.assist(move.from, move.match);
    if (progress === 1) this.finish(move);
  }

  crossfaderMoved(value: number): void {
    if (this.move) this.stopMove();
    this.cross = value;
    if (!this.from && Math.abs(value) === 1) this.from = value < 0 ? 'a' : 'b';
    this.update();
  }

  update(): void {
    const waitingForGrid = this.help.a.loaded && this.help.b.loaded && (!this.help.a.bpm || !this.help.b.bpm);
    const firstChanged = this.observe('a', waitingForGrid);
    const secondChanged = this.observe('b', waitingForGrid);
    const { a: first, b: second } = this.engine.decks;
    if (this.stopping) {
      if (this.engine.decks[this.stopping].state.playing && this.clock() < this.stopDeadline) return;
      this.stopping = null;
    }
    if (this.move) {
      if (firstChanged || secondChanged) this.recover();
      else this.advance(this.move);
      return;
    }
    if (!this.smart) return;
    if (first.state.playing && second.state.playing) {
      this.finished = null;
      const from = this.from ??= this.engine.leading ?? 'a';
      const to = other(from);
      const gridArrived = waitingForGrid && !!first.state.trackBpm && !!second.state.trackBpm;
      if (!this.together || gridArrived) this.prepare(from, to, gridArrived);
      this.together = true;
      this.assist(from, canMatch(this.engine.decks[from].state.bpm, this.engine.decks[to].state.trackBpm), gridArrived);
    } else if (this.together) {
      this.recover();
    } else {
      this.neutral();
      const playing = first.state.playing ? 'a' : second.state.playing ? 'b' : null;
      if (playing) {
        this.from = playing;
        if (this.finished !== other(playing)) this.prepare(playing, other(playing));
      }
    }
  }

  release(): void {
    this.smart = false;
    this.stopMove();
  }
}
