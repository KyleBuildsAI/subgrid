import type { TrackAnalysis } from '../audio/analysis-core';
import type { AudioEngine } from '../audio/engine';
import type { GridOverride } from '../audio/features';
import { analysedGrid } from '../audio/tempo';
import type { DjPlayer } from '../dj/dj-engine';
import { DECK_IDS, type DeckAudio, type DeckId, type Recycle } from '../dj/dj-types';
import type { DjConsole } from '../dj/ui/dj-console';
import { sanitizeDjSettings } from '../dj/ui/dj-settings';
import type { DjWaves } from '../dj/ui/dj-waves';
import { setPressed } from '../ui/controls';
import { Knob } from '../ui/knob';
import { QUEUE_DRAG, type LoadedTracks } from '../ui/queue';
import type { Track } from './operator';
import type { OperatorRefs } from './operator-dom';
import { trackNames, type Platform, type TrackSource } from './platform';
import { TrackLoader } from './track-loader';
import { ShowKeys, type ShowKey } from './visual-keys';
import { MAX_DJ_SECONDS, rememberHotCues, type PersistedState } from './state';

export interface DjSong {
  track: Track;
  analysis: TrackAnalysis | null;
  analysing?: boolean;
  grid: GridOverride | null;
}

export interface DjHost {
  audio: AudioEngine;
  platform: Platform;
  loads?: TrackLoader;
  openPlayback?(track: Track): Promise<{ url: string; bytes?: ArrayBuffer }>;
  preload?(track: Track): void;
  state: PersistedState;
  refs: OperatorRefs;
  find(id: number): Track | undefined;
  current(): Track | undefined;
  selected(): Track | undefined;
  analysis(): TrackAnalysis | null;
  add(sources: TrackSource[]): Track[];
  begin(): void;
  sharedKey(key: ShowKey, shift: boolean): void;
  follow(song: DjSong | null): void;
  restore(song: DjSong | null, bytes?: ArrayBuffer): void;
  refresh(): void;
  sendTrack(): void;
  volume(value: number): void;
  save(): void;
  notify(message: string, isError?: boolean): void;
}

interface Prepared {
  buffer: DeckAudio;
  recycle?: Recycle;
  gain: number;
  song: DjSong;
  ready: Promise<TrackAnalysis | null>;
}

interface Session {
  engine: DjPlayer;
  panel: DjConsole;
  waves: DjWaves;
}

interface Slot {
  song: DjSong | null;
  request: number;
  pending: number | null;
  confirm: { action: string; until: number } | null;
}

function emptySlot(): Slot {
  return { song: null, request: 0, pending: null, confirm: null };
}

function checkDuration(seconds: number | null): void {
  if (seconds !== null && seconds > MAX_DJ_SECONDS) throw new Error('DJ tracks are limited to 20 minutes.');
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Both paths meet before the program volume. Keep that control untouched during the handoff. */
async function crossfade(audio: AudioEngine, entering: boolean): Promise<void> {
  const started = performance.now();
  const duration = 40;
  for (;;) {
    const progress = Math.min(1, (performance.now() - started) / duration);
    const mix = entering ? progress : 1 - progress;
    audio.djInput.gain.value = mix;
    audio.element.volume = 1 - mix;
    if (progress >= 1) return;
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
}

export class DjMode {
  private session: Session | null = null;
  private switching = false;
  private readonly slots: Record<DeckId, Slot> = { a: emptySlot(), b: emptySlot() };
  private following: DjSong | null = null;
  private devices: { id: string; label: string }[] = [];
  private phonesRequest = 0;
  readonly loaded: LoadedTracks = { a: null, b: null };
  bpm = 0;

  private readonly loads: TrackLoader;

  constructor(private readonly host: DjHost) {
    this.loads = host.loads ?? new TrackLoader(host.platform);
  }

  get active(): boolean { return this.session !== null; }
  get engine(): DjPlayer | undefined { return this.session?.engine; }

  grid(id: DeckId): GridOverride | null {
    return this.slots[id].song?.grid ?? null;
  }

  async toggle(): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    const { refs } = this.host;
    refs.djButton.disabled = true;
    // Decoding a long song takes seconds. The lamp blinks while the song plays on.
    refs.djButton.setAttribute('aria-busy', 'true');
    try {
      if (this.session) await this.leave(this.session);
      else await this.enter();
    } catch (error) {
      this.host.notify('Could not switch DJ deck. ' + reason(error), true);
    } finally {
      this.switching = false;
      refs.djButton.disabled = false;
      refs.djButton.setAttribute('aria-busy', 'false');
      setPressed(refs.djButton, this.active);
    }
  }

  private async enter(): Promise<void> {
    const { audio, state, refs, notify } = this.host;
    const [{ createDjEngine }, { DjConsole }, { DjWaves }, { SmartMix }] = await Promise.all([
      import('../dj/dj-engine'), import('../dj/ui/dj-console'), import('../dj/ui/dj-waves'), import('../dj/smart-mix'),
      import('../styles/dj.css'), import('../styles/dj-mode.css'),
      audio.ctx.state === 'running' ? undefined : audio.ctx.resume(),
    ]);
    const track = this.host.current();
    const prepared = track && await this.prepare(track, () => this.host.current() === track, this.host.analysis());
    if (track && !prepared) throw new Error('The playing track changed. Try again.');
    const engine = await createDjEngine(audio);
    engine.onError = (message) => notify(message, true);
    try {
      const panel = new DjConsole(engine, {
        onLoadRequest: (id) => {
          const selected = this.host.selected();
          if (selected) void this.load(id, selected.id, 'title');
          else void this.files(id, this.host.platform.pickFiles());
        },
        onDropTrack: (id, data) => {
          const row = data.getData(QUEUE_DRAG);
          if (row) void this.load(id, Number(row), 'drop');
          else void this.files(id, this.host.platform.sourcesFromDrop(data));
        },
        onHotCuesChanged: (id, pads) => void this.saveCues(id, pads),
        onPhonesDevice: (device) => void this.phones(device),
        onSettingsChanged: () => {
          state.dj = panel.settings();
          this.host.save();
        },
        notify,
      }, (moveCrossfader) => new SmartMix(engine, moveCrossfader));
      panel.applySettings(sanitizeDjSettings(state.dj));
      const waves = new DjWaves(engine);
      const master = new Knob({
        label: 'MASTER', unit: '%', size: 'sm', value: state.volume, defaultValue: 0.85,
        format: (value) => String(Math.round(value * 100)), onInput: this.host.volume,
      });
      master.el.classList.add('dj-master');
      panel.el.append(master.el);
      const session = { engine, panel, waves };
      this.bindTransportKeys(panel.el, waves.el);
      // Wait for the worklet before sampling the media clock. Neither the decode nor module startup costs a beat.
      await engine.snapshot();
      if (track !== this.host.current()) {
        throw new Error('The playing track changed. Try again.');
      }
      audio.djInput.gain.value = 0;
      if (prepared) {
        const playing = audio.playing;
        const position = Math.max(0, audio.position - (playing ? audio.clockLead : 0));
        this.install(session, 'a', prepared, position, playing);
        await engine.snapshot();
        if (playing) {
          // Transferring a long buffer can miss a render block. Correct it while the DJ bus is still silent.
          engine.update();
          const target = Math.max(0, audio.position - audio.clockLead);
          if (Math.abs(engine.decks.a.state.position - target) > 0.015) {
            engine.decks.a.seek(target);
            await engine.snapshot();
          }
          await crossfade(audio, true);
        }
        if (track !== this.host.current()) throw new Error('The playing track changed. Try again.');
      }
      this.host.begin();
      audio.pause();
      audio.unload();
      audio.element.volume = 1;
      audio.djInput.gain.value = 1;
      this.session = session;
      refs.wave.after(waves.el);
      refs.deck.append(panel.el);
      refs.settings.setExtra(panel.settingsPanel);
      refs.app.classList.toggle('is-dj', true);
      this.update();
      this.draw(performance.now());
      this.host.refresh();
      void this.listDevices(session);
    } catch (error) {
      audio.element.volume = 1;
      this.close(engine);
      throw error;
    }
  }

  /** Local scratch, pad and fader handlers also listen for these keys. Reserve the program shortcuts first. */
  private bindTransportKeys(...surfaces: HTMLElement[]): void {
    const keys = new ShowKeys(this.host.sharedKey);
    for (const surface of surfaces) {
      surface.addEventListener('keydown', (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
        const key = event.key;
        if (key === ' ' || (event.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight'))) {
          if (keys.handle(event)) event.stopPropagation();
        } else if (this.shortcut(event)) event.stopPropagation();
      }, true);
    }
  }

  shortcut(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase();
    if (key === 'd') {
      if (!event.repeat) void this.toggle();
    } else if (!this.active || (key !== 'pageup' && key !== 'pagedown' && key !== 't')) return false;
    event.preventDefault();
    return true;
  }

  private async leave(session: Session): Promise<void> {
    const { audio } = this.host;
    const { engine } = session;
    for (const id of DECK_IDS) {
      this.slots[id].request++;
      this.setPending(id, null);
    }
    await engine.snapshot();
    engine.update();
    const id = this.leader();
    const song = this.slots[id].song;
    let bytes: ArrayBuffer | undefined;
    if (song) {
      try {
        const playback = this.host.openPlayback
          ? await this.host.openPlayback(song.track)
          : await this.loads.openPlayback(song.track, audio);
        bytes = playback.bytes;
        await engine.snapshot();
        engine.update();
        if (song !== this.slots[id].song || id !== this.leader()) throw new Error('The leading deck changed. Try again.');
        const { position, playing } = engine.decks[id].state;
        audio.element.currentTime = position;
        if (playing) {
          audio.element.volume = 0;
          await audio.play();
          await crossfade(audio, false);
        }
      } catch (error) {
        this.loads.releasePlayback();
        audio.pause();
        audio.element.volume = 1;
        audio.djInput.gain.value = 1;
        throw error;
      }
    } else audio.unload();
    this.close(engine);
    this.host.restore(song, bytes);
    this.host.refresh();
  }

  private close(engine: DjPlayer): void {
    this.phonesRequest++;
    this.session?.panel.el.remove();
    this.session?.waves.el.remove();
    this.host.refs.settings.setExtra(null);
    this.session = null;
    this.host.refs.app.classList.toggle('is-dj', false);
    this.following = null;
    this.bpm = 0;
    for (const id of DECK_IDS) {
      engine.decks[id].pause();
      engine.decks[id].unload();
      this.loaded[id] = null;
      this.slots[id] = emptySlot();
    }
    engine.dispose();
    this.host.audio.setStandIn(null);
    this.host.audio.djInput.gain.value = 1;
  }

  private savedGrid(track: Track): GridOverride | null {
    return track.source.kind === 'path' ? this.host.state.grids[track.source.path] ?? null : null;
  }

  private async prepare(track: Track, current: () => boolean, analysis: TrackAnalysis | null = null): Promise<Prepared | undefined> {
    checkDuration(track.duration ?? track.meta?.duration ?? null);
    const prepared = await this.loads.prepare(track, this.host.audio.ctx, current, analysis);
    if (!prepared || !current()) return;
    const { buffer, gain, ready, analysis: known } = prepared;
    checkDuration(buffer.duration);
    return { buffer, gain, ready, recycle: prepared.recycle, song: { track, analysis: known, grid: null, analysing: !known } };
  }

  private install(session: Session, id: DeckId, prepared: Prepared, start = 0, playing = false): void {
    const { buffer, gain, song } = prepared;
    const { track } = song;
    // The player can still receive a correction while the worklet starts.
    const grid = song.grid = this.savedGrid(track) ?? analysedGrid(song.analysis);
    const deck = session.engine.decks[id];
    track.duration = buffer.duration;
    track.bpm = grid?.bpm ?? track.meta?.bpm ?? null;
    track.error = null;
    session.engine.mixer.setAutoGain(id, gain);
    if (prepared.recycle) deck.load(buffer, grid, start, prepared.recycle);
    else deck.load(buffer, grid, start);
    const cues = track.source.kind === 'path' && this.host.state.hotCues[track.source.path];
    if (playing) deck.play();
    if (cues) deck.setHotCues(cues);
    this.slots[id].song = song;
    this.loaded[id] = track.id;
    const info = this.info(song);
    session.panel.setTrack(id, info);
    session.waves.setTrack(id, info);
    if (song.analysing) void prepared.ready.then(result => this.finishAnalysis(session, id, song, result));
    this.host.preload?.(track);
  }

  private finishAnalysis(session: Session, id: DeckId, song: DjSong, result: TrackAnalysis | null): void {
    // A rejected replacement can invalidate a request while the original record is still playing.
    // Only an actual replacement, removal or close detaches this song from its deck.
    if (this.slots[id].song !== song) return;
    song.analysing = false;
    song.analysis = result;
    const grid = this.savedGrid(song.track) ?? analysedGrid(result);
    if (grid !== song.grid) {
      song.grid = grid;
      song.track.bpm = grid?.bpm ?? song.track.meta?.bpm ?? null;
      session.engine.decks[id].setGrid(grid);
    }
    const info = this.info(song);
    session.panel.setTrack(id, info, true);
    session.waves.setTrack(id, info, true);
    if (!result) this.host.notify(song.track.name + ': Track analysis failed. Playback is available.', true);
    if (session !== this.session) return; // Entry publishes the prepared deck only after the handoff.
    if (this.following === song && this.leader() === id) this.host.follow(song);
    this.host.refresh();
  }

  private info({ track, grid, analysis, analysing }: DjSong) {
    return { ...trackNames(track.name, track.meta, this.host.state.artistNames), grid, analysis, analysing };
  }

  refreshNames(trackId?: number): void {
    for (const id of DECK_IDS) {
      const song = this.slots[id].song;
      if (song && (trackId === undefined || song.track.id === trackId)) this.session?.panel.setTrack(id, this.info(song), true);
    }
  }

  /** The loading lamp goes out as soon as PLAY is safe, even when the grid is still pending. */
  private setPending(id: DeckId, track: Track | null): void {
    this.slots[id].pending = track?.id ?? null;
    this.session?.panel.setLoading(id, track && trackNames(track.name, track.meta, this.host.state.artistNames).title);
  }

  private async files(id: DeckId, sources: Promise<TrackSource[]>): Promise<void> {
    const slot = this.slots[id];
    const request = ++slot.request;
    slot.confirm = null;
    this.setPending(id, null);
    try {
      const files = await sources;
      if (!files.length) {
        this.host.notify('No supported audio files selected.');
        return;
      }
      const [first] = this.host.add(files);
      if (request === slot.request && first) await this.load(id, first.id, 'drop');
    } catch (error) {
      this.host.notify('Could not add files. ' + reason(error), true);
    }
  }

  loadOther(trackId: number): Promise<void> {
    const other = this.loaded.a !== null && this.leader() === 'a' ? 'b' : 'a';
    return this.load(other, trackId, 'row');
  }

  async load(id: DeckId, trackId: number, action: 'button' | 'row' | 'title' | 'drop' = 'button'): Promise<void> {
    const session = this.session;
    const track = this.host.find(trackId);
    if (!session || !track || this.switching) return;
    const slot = this.slots[id];
    const request = ++slot.request;
    this.setPending(id, null);
    const current = () => request === slot.request && this.host.find(trackId) === track;
    const key = action + trackId;
    const confirmed = slot.confirm?.action === key && performance.now() <= slot.confirm.until;
    slot.confirm = null;
    const protectedDeck = () => {
      if (confirmed || !session.engine.decks[id].state.playing || session.engine.mixer.weight(id) <= 0) return false;
      const letter = id.toUpperCase();
      // A drop has no button to repeat. Arm the new row's matching button.
      slot.confirm = { action: action === 'drop' ? 'button' + trackId : key, until: performance.now() + 3000 };
      const repeat = action === 'drop' ? 'Click ' + letter + ' on the track' : 'Repeat the same load';
      this.host.notify('Deck ' + letter + ' is live. ' + repeat + ' within 3 seconds to replace it.');
      return true;
    };
    if (protectedDeck()) return;
    this.setPending(id, track);
    try {
      const prepared = await this.prepare(track, current);
      if (!prepared || !current()) return;
      // A play command may still be in flight between animation frames.
      if (slot.song && !confirmed) {
        await session.engine.snapshot();
        if (!current()) return;
        session.engine.update();
        if (protectedDeck()) return;
      }
      this.install(session, id, prepared);
      this.host.refresh();
      // A busy scene can postpone the next visual frame. Show the new controls,
      // clock and waveform as soon as the audio thread confirms this song.
      await session.engine.snapshot();
      if (this.session !== session || slot.song !== prepared.song) return;
      session.engine.update();
      this.draw(performance.now());
    } catch (error) {
      if (current()) this.host.notify(track.name + ': ' + reason(error), true);
    } finally {
      if (current()) this.setPending(id, null);
    }
  }

  remove(trackId?: number): void {
    for (const id of DECK_IDS) {
      const slot = this.slots[id];
      if (trackId === undefined || slot.pending === trackId) {
        slot.request++;
        this.setPending(id, null);
      }
      if (!slot.song || (trackId !== undefined && slot.song.track.id !== trackId)) continue;
      this.session?.engine.decks[id].unload();
      this.session?.panel.setTrack(id, null);
      this.session?.waves.setTrack(id, null);
      slot.song = slot.confirm = null;
      this.loaded[id] = null;
    }
    this.update();
  }

  private async saveCues(id: DeckId, pads: number[]): Promise<void> {
    const source = this.slots[id].song?.track.source;
    const engine = this.engine;
    if (!engine || source?.kind !== 'path') return;
    try {
      const report = await engine.snapshot();
      rememberHotCues(this.host.state.hotCues, source.path, report[id].hotCues, pads);
      this.host.save();
    } catch (error) {
      this.host.notify('Could not save hot cues. ' + reason(error), true);
    }
  }

  private async listDevices(session: Session): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (session !== this.session) return;
      this.devices = devices.filter((device) => device.kind === 'audiooutput' && device.deviceId)
        .map(({ deviceId, label }, index) => ({ id: deviceId, label: label || 'Output ' + (index + 1) }));
      session.panel.setPhones(this.devices, null);
      const saved = this.host.state.phonesDevice;
      if (saved && this.devices.some((device) => device.id === saved)) await this.phones(saved);
      else if (saved) this.host.notify('Saved headphone output unavailable. Choose another output.', true);
    } catch (error) {
      this.host.notify('Could not list headphone devices. ' + reason(error), true);
    }
  }

  private async phones(device: string | null): Promise<void> {
    const session = this.session;
    if (!session) return;
    const request = ++this.phonesRequest;
    try {
      await session.engine.mixer.setPhonesDevice(device);
      if (request !== this.phonesRequest) return;
      session.panel.setPhones(this.devices, device);
      this.host.state.phonesDevice = device;
      this.host.save();
    } catch (error) {
      if (request !== this.phonesRequest) return;
      session.panel.setPhones(this.devices, null);
      this.host.notify('Could not open headphone output. ' + reason(error), true);
    }
  }

  private leader(): DeckId {
    if (this.engine?.leading) return this.engine.leading;
    const second = this.slots.b.song;
    return second && (!this.slots.a.song || this.following === second) ? 'b' : 'a';
  }

  togglePlay(): void {
    const deck = this.engine?.decks[this.leader()];
    if (deck?.state.playing) deck.pause();
    else deck?.play();
  }

  seek(delta: number): void {
    const deck = this.engine?.decks[this.leader()];
    deck?.seekBy(delta);
  }

  update(): void {
    const engine = this.engine;
    if (!engine) return;
    engine.update();
    const id = this.leader();
    const song = this.slots[id].song;
    const clock = engine.decks[id].state;
    // Each deck keeps its clock object, so the stand-in follows it between changes of leader.
    const bpm = song ? clock.bpm ?? song.grid?.bpm ?? 0 : 0;
    const changed = this.bpm !== bpm;
    this.bpm = bpm;
    if (song !== this.following) {
      this.following = song;
      this.host.audio.setStandIn(song ? clock : null);
      this.host.follow(song);
    } else if (changed) this.host.sendTrack();
  }

  draw(now: number): void {
    this.session?.panel.update(now);
    this.session?.waves.update(now);
  }

  markDirty(): void {
    this.session?.waves.markDirty();
  }
}
