import type { TrackAnalysis } from '../../audio/analysis-core';
import type { EqBand } from '../../audio/engine';
import type { GridOverride } from '../../audio/features';
import { emptyDeck } from '../dj-core';
import { DECK_IDS, HOT_CUES, LOOP_BEATS, type BeatFx, type ColorFx, type DeckId, type DjDeck, type DjEngine, type DjMixer, type FaderCurve, type DjAssistant, type MixBars, type MixStatus, type TempoRange } from '../dj-types';

/** Peaks only. Vary the kick, bass and breaks independently so the two grids can be judged by eye. */
export function labTrack(id: DeckId) {
  const first = id === 'a';
  const bpm = first ? 126 : 130;
  const duration = first ? 252 : 198;
  const beat = 60 / bpm;
  const offset = first ? 0.16 : 0.34;
  const frameRate = 22050 / 256;
  const count = Math.ceil(duration * frameRate);
  const kicks = Float32Array.from({ length: Math.ceil((duration - offset) / beat) }, (_, index) => offset + index * beat);
  const snares = kicks.filter((_, index) => index % 2 === 1);
  const analysis: TrackAnalysis = {
    sampleRate: 22050, hop: 256, frameRate, duration, bpm, beatOffset: offset, downbeat: 0, tempoConfidence: 1,
    kicks, kickStrength: new Float32Array(kicks.length).fill(1), snares, snareStrength: new Float32Array(snares.length).fill(0.8),
    drops: new Float32Array([kicks[64], kicks[224], kicks[352]]), intensity: new Float32Array(duration * 10),
    wavePeak: new Float32Array(count), waveLow: new Float32Array(count), waveMid: new Float32Array(count), waveHigh: new Float32Array(count),
  };
  for (let frame = 0; frame < count; frame++) {
    const seconds = frame / frameRate;
    const beats = (seconds - offset) / beat;
    if (beats < 0) continue;
    const phase = beats % 1;
    const pulse = Math.exp(-phase * (first ? 8 : 13));
    const breakBeat = (beats + (first ? 32 : 0)) % 128;
    const energy = Math.min(1, 0.25 + beats / 32, (duration - seconds) / 10, breakBeat < 100 ? 1 : 0.24 + (breakBeat - 100) / 60);
    const bass = Math.sin(beats * Math.PI * (first ? 2 : 3)) ** 2;
    const detail = Math.sin(frame * (first ? 9.1 : 5.7)) ** 2;
    const low = energy * (0.08 + 0.76 * pulse + bass * (first ? 0.26 : 0.12));
    const mid = energy * (0.11 + 0.26 * detail + (beats % 2 > 1 ? 0.46 * pulse : 0));
    const high = energy * (0.1 * detail + 0.75 * Math.exp(-(phase % 0.25) * 30));
    analysis.waveLow[frame] = low;
    analysis.waveMid[frame] = mid;
    analysis.waveHigh[frame] = high;
    analysis.wavePeak[frame] = Math.min(1, low + 0.8 * mid + high * (first ? 0.32 : 0.56));
    analysis.intensity[Math.floor(seconds * 10)] = energy;
  }
  return { title: first ? 'Lab track one' : 'Lab track two', artist: first ? 'North Relay' : 'Half Circuit', analysis, grid: { bpm, offset, downbeat: 0 } };
}

/** A silent transport. There is no audio output delay in the lab. */
class LabDeck implements DjDeck {
  readonly state = emptyDeck();
  private offset = 0;
  private initialCuePending = false;
  private bend = 0;
  private previewPoint = 0;
  private previewPad: number | null = null;
  private slipPosition = 0;

  constructor(readonly id: DeckId, private readonly engine: LabEngine) {}

  private get beat(): number { return this.state.trackBpm ? 60 / this.state.trackBpm : 0; }
  private get other(): LabDeck { return this.engine.players[this.id === 'a' ? 'b' : 'a']; }

  load(audio: Pick<AudioBuffer, 'duration'>, grid: GridOverride | null, startAt = 0): void {
    this.unload();
    this.state.loaded = true;
    this.state.loadId++;
    this.initialCuePending = true;
    this.state.duration = audio.duration;
    this.setGrid(grid);
    if (!this.other.state.master) this.setMaster();
    this.seek(startAt);
  }

  unload(): void {
    this.setSync(false);
    const { loadId, keyLock, quantize, tempoRange, tempo } = this.state;
    Object.assign(this.state, emptyDeck(), { loadId, keyLock, quantize, tempoRange, tempo });
    if (this.other.state.loaded) this.other.setMaster();
    this.bend = 0;
  }

  setGrid(grid: GridOverride | null): void {
    this.state.trackBpm = grid && Number.isFinite(grid.bpm) && grid.bpm > 0 ? grid.bpm : null;
    if (!this.state.trackBpm) {
      if (this.state.synced) this.setSync(false);
      if (this.other.state.synced) this.other.setSync(false);
    }
    this.offset = grid?.offset ?? 0;
    if (this.beat && this.initialCuePending) {
      this.initialCuePending = false;
      this.state.cue = this.offset - Math.floor(this.offset / this.beat) * this.beat;
    }
    this.applyTempo(this.state.tempo);
  }

  play(): void {
    if (!this.state.loaded) return;
    this.state.previewing = false;
    this.state.playing = true;
  }

  pause(): void {
    this.state.playing = this.state.previewing = this.state.scratching = false;
    this.state.speed = 0;
  }

  cueDown(): void {
    const state = this.state;
    if (!state.loaded) return;
    this.initialCuePending = false;
    if (state.playing) {
      this.pause();
      this.seek(state.cue);
    } else if (Math.abs(state.position - state.cue) < 0.01) this.preview(state.cue);
    else state.cue = this.cuePoint();
  }

  private cuePoint(): number {
    if (!this.state.quantize || !this.state.trackBpm) return this.state.position;
    return Math.min(this.state.duration, Math.max(0, this.offset + this.beat * Math.round((this.state.position - this.offset) / this.beat)));
  }

  private preview(seconds: number, pad: number | null = null): void {
    this.seek(seconds);
    this.previewPoint = seconds;
    this.previewPad = pad;
    this.play();
    this.state.previewing = true;
  }

  private releasePreview(pad: number | null): void {
    if (!this.state.previewing || this.previewPad !== pad) return;
    this.pause();
    this.seek(this.previewPoint);
  }

  cueUp(): void { this.releasePreview(null); }

  hotCueDown(index: number): void {
    if (!this.state.loaded) return;
    const seconds = this.state.hotCues[index];
    if (seconds === null) this.state.hotCues[index] = this.cuePoint();
    else if (this.state.playing) this.seek(seconds);
    else this.preview(seconds, index);
  }

  hotCueUp(index: number): void { this.releasePreview(index); }
  clearHotCue(index: number): void { this.state.hotCues[index] = null; }
  setHotCues(cues: readonly (number | null)[]): void {
    this.state.hotCues = Array.from({ length: HOT_CUES }, (_, index) => cues[index] ?? null);
  }

  seek(seconds: number): void {
    const loop = this.state.loop;
    if (loop?.active && (seconds < loop.start || seconds >= loop.end)) loop.active = false;
    this.state.position = this.state.audiblePosition = Math.min(this.state.duration, Math.max(0, seconds));
  }

  seekBy(seconds: number): void { if (this.state.loaded) this.seek(this.state.position + seconds); }
  beatJump(beats: number): void { if (this.beat) this.seek(this.state.position + beats * this.beat); }
  nudge(amount: number): void { this.bend = Math.max(-1, Math.min(1, amount)) * 0.04; }
  scratchStart(): void {
    if (!this.state.loaded || this.state.scratching) return;
    this.slipPosition = this.state.position;
    this.state.scratching = this.state.loaded;
  }

  scratchBy(seconds: number): void { if (this.state.scratching) this.seek(this.state.position + seconds); }
  scratchEnd(): void {
    if (this.state.scratching && this.state.slip) this.seek(this.slipPosition);
    this.state.scratching = false;
  }

  setTempo(tempo: number): void {
    this.state.synced = false;
    this.applyTempo(tempo);
  }

  easeTempo(tempo: number): void { this.setTempo(tempo); }

  private applyTempo(tempo: number): void {
    const state = this.state;
    state.tempo = state.synced ? tempo : Math.max(-state.tempoRange, Math.min(state.tempoRange, tempo));
    state.bpm = state.trackBpm ? state.trackBpm * (1 + state.tempo) : null;
  }

  setTempoRange(range: TempoRange): void {
    this.state.tempoRange = range;
    this.applyTempo(this.state.tempo);
  }

  setKeyLock(on: boolean): void { this.state.keyLock = on; }
  setQuantize(on: boolean): void { this.state.quantize = on; }
  setSlip(on: boolean): void { this.state.slip = on; }
  setReverse(on: boolean): void { this.state.reverse = on; }
  setSync(on: boolean): void {
    if (on && (!this.beat || !this.other.beat)) {
      this.engine.onError?.('SYNC needs a beat grid on both decks.');
      return;
    }
    this.state.synced = on;
    if (on) {
      this.other.setMaster();
      this.matchTempo();
    } else this.applyTempo(this.state.tempo);
  }

  private matchTempo(): void {
    const natural = this.state.trackBpm;
    const master = this.other.state.bpm;
    if (!natural || master === null) return;
    const ratio = natural < master * 0.75 ? 0.5 : natural > master * 1.5 ? 2 : 1;
    this.applyTempo(master * ratio / natural - 1);
  }

  setMaster(): void {
    if (!this.state.loaded) return;
    this.other.state.master = false;
    this.state.master = true;
    this.setSync(false);
  }

  loopIn(): void {
    const start = this.cuePoint();
    this.state.loop = { start, end: start, active: false, beats: null };
  }

  loopOut(): void {
    const loop = this.state.loop;
    if (!loop || this.cuePoint() <= loop.start) return;
    loop.end = this.cuePoint();
    loop.beats = null;
    loop.active = true;
    this.seek(loop.start);
  }

  loopBeats(beats: number): void {
    if (!this.beat || !(beats > 0)) return;
    if (this.state.loop?.active && this.state.loop.beats === beats) return this.loopToggle();
    const start = this.cuePoint();
    const end = Math.min(this.state.duration, start + this.beat * beats);
    if (end > start) this.state.loop = { start, end, beats, active: true };
  }

  loopScale(factor: 0.5 | 2): void {
    const loop = this.state.loop;
    if (!loop?.active) return;
    if (!this.beat) {
      const end = loop.start + (loop.end - loop.start) * factor;
      if (end <= this.state.duration) loop.end = end;
      return;
    }
    const length = loop.beats ?? (loop.end - loop.start) / this.beat;
    const beats = Math.max(LOOP_BEATS[0], Math.min(LOOP_BEATS[LOOP_BEATS.length - 1], length * factor));
    loop.end = Math.min(this.state.duration, loop.start + beats * this.beat);
    if (loop.beats !== null) loop.beats = beats;
  }

  loopToggle(): void {
    const loop = this.state.loop;
    if (!loop || loop.end <= loop.start) return;
    loop.active = !loop.active;
    if (loop.active) this.seek(loop.start);
  }

  advance(seconds: number): void {
    const state = this.state;
    if (state.synced) this.matchTempo();
    const speed = (state.reverse ? -1 : 1) * (1 + state.tempo) * (1 + this.bend);
    state.speed = state.playing && !state.scratching ? speed : 0;
    if (state.scratching && state.playing) this.slipPosition += seconds * speed;
    if (!state.speed || !seconds) return;
    let position = state.position + seconds * state.speed;
    const loop = state.loop;
    if (loop?.active && (position >= loop.end || position < loop.start)) {
      const length = loop.end - loop.start;
      position = loop.start + ((position - loop.start) % length + length) % length;
    }
    this.seek(position);
    if (position >= state.duration || position <= 0) {
      this.pause();
      this.engine.onEnded?.(this.id);
    }
  }
}

function channel() {
  return {
    trim: 0.5, high: 0.5, mid: 0.5, low: 0.5, color: 0, fader: 1, cue: false, gain: 1, blend: { low: 1, echo: 0 },
    fxBeats: 0.5, fx: { echo: 0, reverb: 0, flanger: 0, roll: 0 },
  };
}

class LabMixer implements DjMixer {
  readonly channels = { a: channel(), b: channel() };
  cross = 0;
  curve: FaderCurve = 'smooth';
  colorFx: ColorFx = 'filter';
  mix = 0.5;
  levelPhones = 0.5;
  device: string | null = null;

  constructor(private readonly engine: LabEngine) {}

  setTrim(id: DeckId, value: number): void { this.channels[id].trim = value; }
  setEq(id: DeckId, band: EqBand, value: number): void { this.channels[id][band] = value; }
  setColor(id: DeckId, value: number): void { this.channels[id].color = value; }
  setColorFx(type: ColorFx): void { this.colorFx = type; }
  setFader(id: DeckId, value: number): void { this.channels[id].fader = value; }
  setCrossfader(value: number): void { this.cross = value; }
  setCrossfaderCurve(curve: FaderCurve): void { this.curve = curve; }
  setDeckFx(id: DeckId, type: BeatFx, value: number): void { this.channels[id].fx[type] = value; }
  setDeckFxBeats(id: DeckId, beats: number): void { this.channels[id].fxBeats = beats; }
  setAutoGain(id: DeckId, gain: number): void { this.channels[id].gain = gain; }
  setBlend(id: DeckId, low: number, echo: number): void { this.channels[id].blend = { low, echo }; }
  setCue(id: DeckId, on: boolean): void { this.channels[id].cue = on; }
  setPhonesMix(value: number): void { this.mix = value; }
  setPhonesLevel(value: number): void { this.levelPhones = value; }
  async setPhonesDevice(deviceId: string | null): Promise<void> { this.device = deviceId; }

  level(id: DeckId): number {
    const state = this.engine.decks[id].state;
    if (!state.playing && !state.previewing) return 0;
    const strip = this.channels[id];
    const gain = strip.gain * strip.trim * 2 * (strip.high + strip.mid + strip.low) / 1.5;
    const beat = state.position * (state.trackBpm ?? 120) / 60;
    return Math.min(1, gain * (0.56 + 0.36 * Math.exp(-4 * (beat % 1)) + 0.08 * Math.sin(beat * 3)));
  }

  output(id: DeckId): number {
    const distance = 1 + (id === 'a' ? -this.cross : this.cross);
    return this.level(id) * this.channels[id].fader * Math.min(1, distance * (this.curve === 'smooth' ? 1 : 10));
  }

  masterLevel(): number { return Math.max(this.output('a'), this.output('b')); }
}

// Queue whole commands so that a second command sees the first even when the
// screen still has the old report. The lab clock also runs under the shot script.
function delayedDeck(player: LabDeck, send: (command: () => void) => void): Omit<DjDeck, 'load'> & Pick<LabDeck, 'load'> {
  return {
    id: player.id, state: player.state,
    load: (audio, grid, startAt) => send(() => player.load(audio, grid, startAt)),
    unload: () => send(() => player.unload()),
    setGrid: (grid) => send(() => player.setGrid(grid)),
    play: () => send(() => player.play()),
    pause: () => send(() => player.pause()),
    cueDown: () => send(() => player.cueDown()),
    cueUp: () => send(() => player.cueUp()),
    seek: (seconds) => send(() => player.seek(seconds)),
    seekBy: (seconds) => send(() => player.seekBy(seconds)),
    beatJump: (beats) => send(() => player.beatJump(beats)),
    nudge: (amount) => send(() => player.nudge(amount)),
    scratchStart: () => send(() => player.scratchStart()),
    scratchBy: (seconds) => send(() => player.scratchBy(seconds)),
    scratchEnd: () => send(() => player.scratchEnd()),
    setTempo: (tempo) => send(() => player.setTempo(tempo)),
    easeTempo: (tempo) => send(() => player.easeTempo(tempo)),
    setTempoRange: (range) => send(() => player.setTempoRange(range)),
    setKeyLock: (on) => send(() => player.setKeyLock(on)),
    setQuantize: (on) => send(() => player.setQuantize(on)),
    setSlip: (on) => send(() => player.setSlip(on)),
    setReverse: (on) => send(() => player.setReverse(on)),
    setSync: (on) => send(() => player.setSync(on)),
    setMaster: () => send(() => player.setMaster()),
    loopIn: () => send(() => player.loopIn()),
    loopOut: () => send(() => player.loopOut()),
    loopBeats: (beats) => send(() => player.loopBeats(beats)),
    loopScale: (factor) => send(() => player.loopScale(factor)),
    loopToggle: () => send(() => player.loopToggle()),
    hotCueDown: (index) => send(() => player.hotCueDown(index)),
    hotCueUp: (index) => send(() => player.hotCueUp(index)),
    clearHotCue: (index) => send(() => player.clearHotCue(index)),
    setHotCues(cues) {
      const copy = cues.slice();
      send(() => player.setHotCues(copy));
    },
  };
}

export class LabEngine implements DjEngine {
  private readonly pending: { due: number; command: () => void }[] = [];
  readonly reportDelayMs = 20;
  private live = false;
  private readonly send = (command: () => void) => {
    const sent = this.live ? performance.now() : this.timeMs;
    this.pending.push({ due: sent + this.reportDelayMs, command });
  };
  readonly players = { a: new LabDeck('a', this), b: new LabDeck('b', this) };
  readonly decks = { a: delayedDeck(this.players.a, this.send), b: delayedDeck(this.players.b, this.send) };
  readonly mixer = new LabMixer(this);
  onEnded: DjEngine['onEnded'] = null;
  onError: DjEngine['onError'] = null;
  timeMs = 0;

  get leading(): DeckId | null {
    if (!this.mixer.masterLevel()) return null;
    return this.mixer.output('a') >= this.mixer.output('b') ? 'a' : 'b';
  }

  // Explicit timestamps give tests and pictures full control of the clock.
  update(timestamp?: number): void {
    this.live = timestamp === undefined;
    const nowMs = timestamp ?? performance.now();
    while (this.pending.length && this.pending[0].due <= nowMs) {
      const { due, command } = this.pending.shift()!;
      if (due > this.timeMs) this.advance(due);
      command();
    }
    this.advance(nowMs);
  }

  private advance(nowMs: number): void {
    const seconds = Math.max(0, nowMs - this.timeMs) / 1000;
    this.timeMs = nowMs;
    for (const id of DECK_IDS) this.players[id].advance(seconds);
  }
}

/** The lab stages a nine-beat lead-in so the waiting lamp can be inspected at any tempo. */
export class LabAssistant implements DjAssistant {
  readonly status: MixStatus = { phase: 'idle', from: null, to: null, beats: null, progress: 0 };
  smart = true;
  private bars: MixBars = 16;
  private start = 0;
  private beatMs = 0;
  private length = 0;

  constructor(private readonly engine: LabEngine, private readonly move: (value: number) => void) {}

  setSmart(on: boolean): void { this.smart = on; }
  setBars(bars: MixBars): void { this.bars = bars; }
  crossfaderMoved(_value: number): void { this.release(); }

  release(): void {
    Object.assign(this.status, { phase: 'idle', from: null, to: null, beats: null, progress: 0 });
  }

  press(): string | null {
    if (this.status.phase !== 'idle') {
      this.release();
      return null;
    }
    const from = this.engine.leading;
    if (!from) return 'Play a track first.';
    const to = from === 'a' ? 'b' : 'a';
    if (!this.engine.decks[to].state.loaded) return 'Load deck ' + to.toUpperCase() + '.';
    const tempo = this.engine.decks[from].state.bpm;
    this.beatMs = 60000 / (tempo && tempo > 0 ? tempo : 120);
    this.start = this.engine.timeMs + 9 * this.beatMs;
    this.length = this.bars * 4;
    Object.assign(this.status, { phase: 'waiting', from, to, beats: 9 });
    this.move(from === 'a' ? -1 : 1);
    return null;
  }

  stageMiddle(): void {
    if (this.status.to) {
      this.engine.players[this.status.to].play();
      this.start = this.engine.timeMs - this.length * this.beatMs / 2;
      this.update();
    }
  }

  update(): void {
    const { from, to } = this.status;
    if (!from || !to) return;
    const elapsed = (this.engine.timeMs - this.start) / this.beatMs;
    if (elapsed < 0) {
      this.status.beats = -elapsed;
      return;
    }
    if (this.status.phase === 'waiting') this.engine.decks[to].play();
    this.status.phase = 'mixing';
    this.status.progress = Math.min(1, elapsed / this.length);
    this.status.beats = this.length - elapsed;
    this.move((from === 'a' ? 1 : -1) * (2 * this.status.progress - 1));
    if (elapsed >= this.length) {
      this.engine.decks[from].pause();
      this.release();
    }
  }
}
