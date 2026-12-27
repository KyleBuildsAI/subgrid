import type { TrackAnalysis } from '../audio/analysis-core';
import { MAX_ANALYSIS_SECONDS } from '../audio/analyze-track';
import { ClockCheck } from '../audio/clock-check';
import { AudioEngine, DELAY_DIVISIONS, eqKnobToDb, type EqBand } from '../audio/engine';
import { FeatureExtractor, type GridOverride } from '../audio/features';
import { addTap, analysedGrid, gridFromTaps, MAX_BPM, MIN_BPM, sameGrid, scaleGrid, TAP_PAUSE_MS, TAPS_NEEDED, type Tap } from '../audio/tempo';
import type { MilkPcm, VisualSettings } from '../milk/milk-types';
import { createMilkPcm } from '../milk/pcm-tap';
import { PresetLibrary, type LibraryChange } from '../milk/preset-library';
import { pillWell } from '../ui/controls';
import { formatClock, formatTime, h } from '../ui/dom';
import { FeedWatchdog, RateGate } from '../ui/frame-pacing';
import type { NowPlaying } from '../ui/hud';
import { icon } from '../ui/icons';
import { Knob } from '../ui/knob';
import { PresetPanel } from '../ui/preset-panel';
import { QueueView } from '../ui/queue';
import { wireUpdateButton } from '../ui/update-button';
import { VisualDisplay } from '../ui/visual-display';
import { VisualsMenu } from '../ui/visuals-menu';
import { WaveformView } from '../ui/waveform';
import { createFrame, type VizFrame } from '../viz/frame';
import { paletteById } from '../viz/palette';
import { DjMode, type DjSong } from './dj-mode';
import { Director } from './director';
import { onLinkPort, type LinkMessage, type LinkReply, type OutputStats } from './link';
import { OutputStage } from './output-stage';
import { buildOperatorDom, type OperatorRefs } from './operator-dom';
import { sourceFileName, sourceName, trackNames, type Platform, type TrackMeta, type TrackSource } from './platform';
import { Ratings } from './ratings';
import { sceneShortcut } from './scene-order';
import { Show, type Showing } from './show';
import { StageView } from './stage-view';
import { DEFAULT_MILK_PRESET, DEFAULT_STATE, sanitizeState, type PersistedState } from './state';
import type { ShowSettings } from './visual';
import { runShowKey, ShowKeys, type ShowKey } from './visual-keys';
import { VisualList } from './visual-list';
import { loadVisual, restoreVisual } from './visual-loader';
import { TrackLoader } from './track-loader';
import { VisualSync } from './visual-sync';
import { wireWindowButtons } from './window-buttons';

export interface Track {
  id: number;
  source: TrackSource;
  name: string;
  meta: TrackMeta | null;
  duration: number | null;
  bpm: number | null;
  error: string | null;
}

/** Text, meters and the waveform change at most this often; the visuals run at the display rate. */
const INTERFACE_HZ = 60;
const READOUT_HZ = 4;
/** Extra time a reply from the output window may take beyond the time it was asked to measure. */
const OUTPUT_REPLY_GRACE_MS = 5000;
/** The filter does nothing this close to the centre (same dead zone as the audio engine). */
const FILTER_DEAD_ZONE = 0.03;
const MINUS = '\u2212';
const TIMES = '\u00d7';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFlat(value: number): boolean {
  return Math.abs(eqKnobToDb(value)) < 0.25;
}

/** Cap text of an EQ band; the unit sits in the label. */
function formatDb(value: number): string {
  const db = eqKnobToDb(value);
  if (isFlat(value)) return '0';
  if (db <= -39.5) return 'KILL';
  return `${db > 0 ? '+' : MINUS}${Math.abs(db).toFixed(db > -10 ? 1 : 0)}`;
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}`;
}

function isFilterOff(value: number): boolean {
  return Math.abs(value) < FILTER_DEAD_ZONE;
}

function formatFilter(value: number): string {
  if (isFilterOff(value)) return 'OFF';
  return `${value < 0 ? 'LP' : 'HP'} ${Math.round(Math.abs(value) * 100)}`;
}

/** "1/8T" reads better on the pill as "1/8 T". */
function divisionText(division: string): string {
  return division.replace(/([A-Z])$/, ' $1');
}

/** Size of a canvas as the readout shows it. */
function sizeText(size: { width: number; height: number }, times: string): string {
  return `${size.width}${times}${size.height}`;
}

/** Files whose tags are read at the same time. */
const META_LANES = 4;
const QUEUE_RENDER_MS = 100;

/** The main window: queue, deck, waveform and the visual stage. */
export class OperatorApp {
  private readonly engine = new AudioEngine();
  private readonly features: FeatureExtractor;
  private readonly refs: OperatorRefs;
  private readonly waveform: WaveformView;
  private readonly queueView: QueueView;
  private readonly dj: DjMode;
  private readonly ratings: Ratings;
  private readonly library: PresetLibrary;
  private readonly list: VisualList;
  private readonly presetPanel: PresetPanel;
  private readonly visualsMenu: VisualsMenu;
  private readonly display: VisualDisplay;
  private readonly director = new Director(Math.random);
  // Installed with the stage, before any controls or animation callbacks are enabled.
  private show!: Show;
  private target: Showing | null = null;
  private stage: StageView | null = null;
  private tracks: Track[] = [];
  private nextId = 1;
  private currentId: number | null = null;
  private selectedId: number | null = null;
  private loadToken = 0;
  private cuePoint: number | null = null;
  private port: MessagePort | null = null;
  private stageOn = false;
  private taps: Tap[] = [];
  private tapTimer = 0;
  private timeText = '';
  private stepKey = '';
  private queueRestored = false;
  private presetsRead = false;
  private queueTimer = 0;
  private saveTimer = 0;
  private idleTimer = 0;
  private toastTimer = 0;
  private readonly interfaceGate = new RateGate(INTERFACE_HZ);
  private readonly readoutGate = new RateGate(READOUT_HZ);
  /** Feeds the output window from a timer while this window gets no animation frames (minimised). */
  private readonly outputFeed = new FeedWatchdog(() => {
    const now = performance.now();
    this.sendFrame(this.sampleFrame(now), now);
    this.stage?.warmHidden(now, (nowMs) => this.readPcm(nowMs));
  });
  private readonly loads: TrackLoader;
  private readonly clockCheck = new ClockCheck(this.engine, async (snippet, searchSeconds) =>
    this.analysis && !this.dj.active ? this.loads.locate(snippet, searchSeconds) : null);
  /** Samples for the MilkDrop engines of both windows, refilled from the audio tap at most once per frame. */
  private readonly pcm: MilkPcm = createMilkPcm();
  private pcmStamp = Number.NaN;
  private tapActive = false;
  private output: OutputStage | null = null;
  private readonly frameMessage: Extract<LinkMessage, { type: 'frame' }> = { type: 'frame', frame: createFrame() };
  private readonly statsRequests = new Map<number, (stats: OutputStats) => void>();
  private nextRequest = 1;
  /** Mean cost of posting one frame message while the automated check measures it; null otherwise. */
  private linkCost: { ms: number; messages: number } | null = null;
  private readoutFps = '';
  private readoutSize = '';
  private readoutMesh = '';
  private analysis: TrackAnalysis | null = null;
  private analysisMs = 0;
  private reverbOn = false;
  private delayOn = false;
  private volumeKnob: Knob | null = null;
  private readonly visualSync: VisualSync;

  private constructor(
    root: HTMLElement,
    private readonly platform: Platform,
    private readonly state: PersistedState,
  ) {
    this.loads = new TrackLoader(platform);
    this.features = new FeatureExtractor(this.engine);
    this.refs = buildOperatorDom(root, platform.isDesktop, platform.hasWindowButtons);
    this.visualSync = new VisualSync(
      state,
      async () => navigator.mediaDevices?.enumerateDevices() ?? [],
      (ms, label) => this.applySync(ms, label),
      () => this.persist(),
    );
    // Wired before the GPU starts: the window has no frame, so these are its only buttons from the first moment on.
    if (this.refs.windowButtons) wireWindowButtons(this.refs.windowButtons, platform);
    this.library = new PresetLibrary({
      source: platform,
      onChange: (change) => this.onLibraryChange(change),
      onError: () => this.toast('Could not refresh the preset folder.', true),
    });
    this.list = new VisualList(this.library, () => this.onLibraryChange('failures'));
    this.display = new VisualDisplay(this.refs);
    this.presetPanel = new PresetPanel({
      onPick: (id) => this.show.pick(id),
      onClose: () => this.refs.presetWell.classList.remove('is-open'),
    });
    this.refs.presetGroup.append(this.presetPanel.el);
    // A double-click on a row counts as one choice.
    this.presetPanel.el.addEventListener(
      'click',
      (event) => {
        if (event.detail > 1) event.stopPropagation();
      },
      true,
    );
    this.visualsMenu = new VisualsMenu(this.refs.visualsPanel, {
      isDesktop: platform.isDesktop,
      onChange: (settings) => this.applyVisuals(settings),
      onShowChange: (changes) => this.show.setSettings(changes),
      onChooseFolder: () => void this.changePresetFolder(true),
      onResetFolder: () => void this.changePresetFolder(false),
    });
    this.waveform = new WaveformView(this.refs.wave);
    this.ratings = new Ratings(platform, (source) => this.refreshRatings(source), (message) => this.toast(message, true));
    this.dj = new DjMode({
      audio: this.engine, platform, state, refs: this.refs,
      find: (id) => this.tracks.find((track) => track.id === id),
      current: () => this.current(),
      selected: () => this.tracks.find((track) => track.id === this.selectedId) ?? this.tracks[0],
      analysis: () => this.analysis,
      add: (sources) => this.addSources(sources, false),
      loads: this.loads,
      begin: () => {
        this.resetTransport();
        this.loads.releasePlayback();
      },
      openPlayback: (track) => this.loads.openPlayback(track, this.engine),
      preload: (track) => this.preloadNext(track, true),
      follow: (song) => this.followTrack(song),
      restore: (song, bytes) => this.restorePlayer(song, bytes),
      sharedKey: (key, shift) => this.sharedKey(key, shift),
      refresh: () => this.renderQueue(),
      sendTrack: () => this.sendTrack(),
      volume: (value) => this.volumeKnob?.setValue(value, true),
      save: () => this.persist(),
      notify: (message, error) => this.toast(message, error),
    });
    this.queueView = new QueueView(this.refs.queueList, this.refs.queueCount, {
      onPlay: (id) => void (this.dj.active ? this.dj.loadOther(id) : this.playTrack(id, true)),
      onLoad: (deck, id) => void this.dj.load(deck, id),
      onSelect: (id) => {
        this.selectedId = id;
        this.renderQueue();
        this.preloadNext(this.current(), this.dj.active, this.tracks.find(t => t.id === id));
      },
      onRemove: (id) => this.removeTrack(id),
      onRate: (id, changes) => {
        const track = this.tracks.find((item) => item.id === id);
        if (track && this.state.rateSongs) void this.ratings.set(track.source, changes, track.bpm);
      },
      position: () => this.engine.position,
    });
  }

  static async start(root: HTMLElement, platform: Platform): Promise<OperatorApp> {
    const app = new OperatorApp(root, platform, sanitizeState(await platform.loadState()));
    await app.init();
    return app;
  }

  private async init(): Promise<void> {
    const stage = await StageView.create(this.refs.stage, { maxPixelRatio: 1.5, sampleRate: () => this.engine.ctx.sampleRate });
    this.stage = stage;
    this.show = new Show({
      stage, director: this.director, list: this.list, settings: this.state.show, random: Math.random,
      load: (id) => loadVisual(id, this.list, this.library),
      onTarget: (target) => { this.target = target; },
      onChange: (change) => this.onVisualChange(change),
      onUpcoming: (next) => this.display.upcoming(next),
      onSettings: (settings) => this.onSettings(settings),
      onFailure: (message) => this.toast(message, true),
    });
    stage.onPresetFailure = (failure) => {
      this.toast(failure.message, true);
      this.show.stopped(failure);
    };
    this.engine.setVolume(this.state.volume);
    this.engine.setDelayDivision(this.state.division);
    this.engine.onEnded = () => { if (!this.dj.active) void this.next(true); };
    this.engine.onJump = () => { if (!this.dj.active) this.clockCheck.start(); };
    this.buildKnobs();
    this.bindControls();
    this.bindKeys();
    this.bindDrop();
    this.bindPlatform();
    this.applyPalette(this.state.palette);
    this.applyVisuals(this.state.visuals);
    this.visualsMenu.set(this.state.visuals);
    this.onSettings(this.show.settings);
    this.refs.hud.setVisual(this.list.entries[0].id);
    this.onLibraryChange('entries');
    this.library.start().catch(() => this.toast('Could not read the preset folder.', true));
    void this.library.ready.then(() => { this.presetsRead = true; });
    void restoreVisual(this.state.visual, this.library.ready, () => !!this.target, (id) => this.show.start(id));
    void this.visualSync.refresh();
    this.refs.hud.setFx(false, false);
    this.renderQueue();

    stage.onFrame = (frame, now) => this.onFrame(frame, now);
    stage.start({ features: (now) => this.sampleFrame(now), pcm: (now) => this.readPcm(now) });
    void stage.prepareAll();

    const launch = await this.platform.launchInfo();
    this.refs.settings.setVersion(launch.version);
    const params = new URLSearchParams(location.search);
    if (launch.smoke || params.get('mute') === '1') this.engine.setMonitorMuted(true);
    if (launch.smoke) this.show.setSettings({ auto: false });

    this.queueRestored = true;
    await this.restoreQueue(launch.files.length === 0 && !launch.crashed && !params.get('demo'));
    if (launch.crashed) this.toast('SUBGRID had to restart this window.', true);
    this.persist();
    if (launch.files.length) this.addSources(launch.files, true);
    else if (params.get('demo')) this.addSources([{ kind: 'url', url: params.get('demo') as string }], true);
    if (launch.smoke) {
      const { runSmoke } = await import('./smoke');
      void runSmoke({
        stage, dj: this.dj, show: this.show, director: this.director, list: this.list, library: this.library,
        engine: this.engine, features: this.features, refs: this.refs, presetPanel: this.presetPanel,
        analysis: () => this.analysis, analysisMs: () => this.analysisMs,
        outputShowing: () => this.output?.rendering?.id ?? null,
        outputSettled: () => this.output?.rendering?.transitioning === false,
        measureOutput: (ms) => this.measureOutput(ms),
        setLinkCost: (counter) => { this.linkCost = counter; },
        setStage: (on) => this.setStage(on),
        toggleOutput: () => this.toggleOutput(),
        applyPalette: () => this.applyPalette('magma'),
      });
    }
  }

  // ---------- Controls ----------

  private buildKnobs(): void {
    const eq = (label: string, band: EqBand) =>
      new Knob({ label, unit: 'dB', value: 0.5, defaultValue: 0.5, size: 'md', bipolar: true, isCentre: isFlat, format: formatDb, onInput: (v) => this.engine.setEq(band, v) });
    this.refs.eqSlot.append(eq('LOW', 'low').el, eq('MID', 'mid').el, eq('HIGH', 'high').el);

    const filter = new Knob({
      label: 'FILTER',
      value: 0,
      defaultValue: 0,
      min: -1,
      max: 1,
      size: 'lg',
      bipolar: true,
      isCentre: isFilterOff,
      centreIsOff: true,
      format: formatFilter,
      onInput: (v) => this.engine.setFilter(v),
    });
    this.refs.filterSlot.append(filter.el);

    const reverb = new Knob({
      label: 'RVRB',
      unit: '%',
      value: 0,
      defaultValue: 0,
      size: 'md',
      format: formatPercent,
      onInput: (v) => {
        this.engine.setReverb(v);
        this.setFx(v > 0.02, this.delayOn);
      },
    });
    const delay = new Knob({
      label: 'DLY',
      unit: '%',
      value: 0,
      defaultValue: 0,
      size: 'md',
      format: formatPercent,
      onInput: (v) => {
        this.engine.setDelay(v);
        this.setFx(this.reverbOn, v > 0.02);
      },
    });
    const divisionLabel = h('span', null, divisionText(this.state.division));
    const division = pillWell('button', 'division', divisionLabel, icon('caret'));
    division.title = 'Delay time (synced to BPM)';
    division.addEventListener('click', () => {
      const next = DELAY_DIVISIONS[(DELAY_DIVISIONS.indexOf(this.state.division) + 1) % DELAY_DIVISIONS.length];
      this.state.division = next;
      divisionLabel.textContent = divisionText(next);
      this.engine.setDelayDivision(next);
      this.persist();
    });
    this.refs.fxSlot.append(reverb.el, h('div', { class: 'fx-col' }, delay.el, division));

    this.volumeKnob = new Knob({
      label: 'VOLUME',
      unit: '%',
      value: this.state.volume,
      defaultValue: 0.85,
      size: 'lg',
      dots: true,
      format: formatPercent,
      onInput: (v) => {
        this.state.volume = v;
        this.engine.setVolume(v);
        this.persist();
      },
    });
    this.refs.outSlot.prepend(this.volumeKnob.el);
  }

  private bindControls(): void {
    const r = this.refs;
    r.djButton.addEventListener('click', () => void this.dj.toggle());
    r.play.el.addEventListener('click', () => void this.togglePlay());
    r.prevButton.addEventListener('click', () => void this.previous());
    r.nextButton.addEventListener('click', () => void this.next(false));
    r.cueButton.addEventListener('click', () => this.cue());
    r.addButton.addEventListener('click', () => void this.pick(false));
    r.folderButton.addEventListener('click', () => void this.pick(true));
    r.clearButton.addEventListener('click', () => this.clearQueue());
    r.stageButton.addEventListener('click', () => this.setStage(!this.stageOn));
    r.outputButton.addEventListener('click', () => void this.toggleOutput());
    this.display.bind(this.show);
    r.presetWell.addEventListener('click', () => this.togglePresetPanel());
    // The two buttons stand beside the open list and do not close it. A press must not take the focus
    // from its search field either, or the next key would be a shortcut instead of a letter of the search.
    for (const button of [r.presetPrev, r.presetNext]) {
      button.addEventListener('mousedown', (event) => {
        if (this.presetPanel.isOpen) event.preventDefault();
      });
    }
    r.halfButton.addEventListener('click', () => this.scaleTempo(0.5));
    r.doubleButton.addEventListener('click', () => this.scaleTempo(2));
    r.tapButton.addEventListener('click', () => this.tap());
    r.bpmReset.addEventListener('click', () => this.resetTempo());
    r.app.classList.toggle('stage-info', this.state.infoOnStage);
    r.settings.bind(this.state, (name, on) => {
      this.state[name] = on;
      if (name === 'infoOnStage') r.app.classList.toggle('stage-info', on);
      else if (name === 'infoInOutput') this.sendLook();
      else this.renderQueue();
      if (name === 'artistNames') {
        this.dj.refreshNames();
        this.sendTrack();
      } else if (name === 'rateSongs' && on) void this.loadRatings(this.tracks, true);
      this.persist();
    });
    for (const swatch of r.swatches) swatch.addEventListener('click', () => this.applyPalette(swatch.dataset.palette ?? 'acid'));
    r.syncInput.addEventListener('input', () => this.visualSync.set(Number(r.syncInput.value)));
    r.syncInput.addEventListener('change', () => this.persist(true));
    r.syncReset.addEventListener('click', () => {
      this.visualSync.set(DEFAULT_STATE.avOffsetMs);
      this.persist(true);
    });
    r.stage.addEventListener('dblclick', () => this.setStage(!this.stageOn));
    this.waveform.onSeek = (seconds) => this.engine.seek(seconds);
    window.addEventListener('mousemove', () => this.wake());
  }

  private sharedKey(key: ShowKey, shift: boolean): void {
    runShowKey(key, shift, this.show, (delta) => this.dj.active ? this.dj.seek(delta) : this.engine.seek(this.engine.position + delta), () => void this.togglePlay());
  }

  private bindKeys(): void {
    const shared = new ShowKeys((key, shift) => this.sharedKey(key, shift));
    window.addEventListener('keydown', (event) => {
      const key = event.key;
      // Only an editing field or the sync slider can claim horizontal arrows.
      if (shared.handle(event, true)) return;
      if (this.presetPanel.isOpen) {
        // The panel keeps the keys pressed inside it to itself, so this one was pressed with the focus
        // somewhere else. A character is meant for the search: back in its field, the character of this
        // very press is typed there. Any other key is left to what has the focus, as is Space on a button.
        const isCharacter = key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
        if (key === 'Escape') {
          this.closePresetPanel();
          event.preventDefault();
        } else if (isCharacter && !(key === ' ' && event.target instanceof HTMLButtonElement)) {
          this.presetPanel.open();
        }
        return;
      }
      if (this.refs.app.querySelector('.topbar .menu.is-open')) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (shared.handle(event)) return;
      if (event.ctrlKey && key.toLowerCase() === 'o') {
        event.preventDefault();
        void this.pick(false);
        return;
      }
      if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
      const preset = this.library.entry(this.state.lastPreset)?.id ?? DEFAULT_MILK_PRESET;
      const visual = sceneShortcut(key, this.target?.id ?? this.state.visual, preset, (id) => this.list.isFailed(id));
      // The remembered preset is in the folder, and falling back now would forget it.
      if (visual === preset && !this.presetsRead && this.state.lastPreset.startsWith('lib:')) this.toast('Still reading the preset folder.');
      else if (visual) this.show.pick(visual, key === '[' ? -1 : 1);
      else if (key === ',') this.show.step(-1);
      else if (key === '.') this.show.step(1);
      else if (key === 'p' || key === 'P') this.togglePresetPanel();
      else if (key === 'f' || key === 'F' || key === 'F11') this.setStage(!this.stageOn);
      else if (key === 'Escape' && this.stageOn) this.setStage(false);
      else if (this.dj.shortcut(event)) return;
      else if (key === 't' || key === 'T') {
        if (!event.repeat) this.tap();
      } else if (key === 'PageUp') void this.previous();
      else if (key === 'PageDown') void this.next(false);
      else if (key === 'Delete' && this.selectedId !== null) this.removeTrack(this.selectedId);
      else return;
      event.preventDefault();
    });
  }

  private bindDrop(): void {
    const app = this.refs.app;
    let depth = 0;
    // A deck handles its own drops and stops propagation before the window sees them.
    window.addEventListener('drop', () => {
      depth = 0;
      app.classList.remove('is-dragging');
    }, true);
    window.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      depth++;
      app.classList.add('is-dragging');
    });
    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) app.classList.remove('is-dragging');
    });
    window.addEventListener('drop', (event) => {
      event.preventDefault();
      if (!event.dataTransfer?.files.length) return;
      this.platform
        .sourcesFromDrop(event.dataTransfer)
        .then((sources) => {
          if (sources.length === 0) this.toast('No supported audio files in that drop', true);
          else this.addSources(sources, this.currentId === null);
        })
        .catch((error: unknown) => this.toast(`Could not add files: ${errorText(error)}`, true));
    });
  }

  private bindPlatform(): void {
    this.platform.onFilesOpened((sources) => this.addSources(sources, true));
    this.platform.onFullscreenChanged((on) => {
      if (!on && this.stageOn) this.setStage(false);
    });
    this.platform.onOutputClosed(() => {
      this.port?.close();
      this.port = null;
      this.output = null;
      this.show.setOutput(null);
      this.syncTap();
      this.statsRequests.clear();
      this.refs.outputButton.classList.remove('is-on');
      this.outputFeed.stop();
    });
    onLinkPort((port) => this.attachPort(port));
    const outputChanged = () => void this.visualSync.refresh(true);
    navigator.mediaDevices?.addEventListener('devicechange', outputChanged);
    this.engine.ctx.addEventListener('sinkchange', outputChanged);
    window.addEventListener('focus', () => {
      void this.visualSync.refresh();
      void this.loadRatings(this.tracks, true);
    });
    const settings = this.refs.settings;
    if (settings.updateButton) {
      wireUpdateButton(settings.updateButton, {
        source: this.platform,
        isPlaying: () => this.engine.playing,
        notify: (message, isError) => this.toast(message, isError),
        onWaiting: (waiting) => settings.setWaiting(waiting),
      });
    }
  }

  // ---------- Queue ----------

  private async pick(folder: boolean): Promise<void> {
    try {
      const sources = folder ? await this.platform.pickFolder() : await this.platform.pickFiles();
      if (sources.length) this.addSources(sources, this.currentId === null);
    } catch (error) {
      this.toast(`Could not open files: ${errorText(error)}`, true);
    }
  }

  private addSources(sources: TrackSource[], playFirst: boolean): Track[] {
    const added: Track[] = sources.map((source) => ({ id: this.nextId++, source, name: sourceName(source), meta: null, duration: null, bpm: null, error: null }));
    this.tracks.push(...added);
    this.renderQueue();
    this.persist();
    void this.loadMetas(added).then(() => {
      if (added.length && this.tracks.includes(added[0]) && (this.current() || this.dj.active || playFirst)) {
        this.preloadNext(this.current(), this.dj.active, added[0]);
      }
    });
    void this.loadRatings(added);
    if (playFirst && added.length && !this.dj.active) void this.playTrack(added[0].id, true);
    else if (added.length && this.currentId === this.tracks[this.tracks.length - added.length - 1]?.id) {
      this.preloadNext(this.current(), this.dj.active);
    }
    return added;
  }

  private async restoreQueue(loadCurrent: boolean): Promise<void> {
    if (!this.platform.isDesktop || this.state.queue.length === 0) return;
    const restored = this.addSources(this.state.queue.map((path, index) => ({ kind: 'path', path, folder: this.state.folders[index] ?? undefined })), false);
    const current = restored[this.state.current];
    if (current && loadCurrent) await this.playTrack(current.id, false);
  }

  private async loadRatings(tracks: Track[], refresh = false): Promise<void> {
    if (!this.state.rateSongs) return;
    await this.ratings.load(tracks.map((track) => track.source), refresh);
    this.refreshRatings();
  }

  /** The same song can be queued more than once. Change its controls in place, including on rollback. */
  private refreshRatings(changed?: TrackSource): void {
    if (!this.state.rateSongs) return;
    for (const { id, source } of this.tracks) {
      if (source.kind !== 'path' || (changed?.kind === 'path' && source.path.toLowerCase() !== changed.path.toLowerCase())) continue;
      const rating = this.ratings.get(source);
      if (rating) this.queueView.updateRating(id, rating);
    }
  }

  /** A few files at a time: a big folder must not open thousands of them at once. */
  private async loadMetas(tracks: readonly Track[]): Promise<void> {
    const waiting = tracks.values();
    const lane = async () => {
      for (const track of waiting) if (this.tracks.includes(track)) await this.loadMeta(track);
    };
    await Promise.all(Array.from({ length: META_LANES }, lane));
  }

  /** The list is rebuilt as a whole, so a burst of changes is drawn once. */
  private renderQueueSoon(): void {
    this.queueTimer ||= window.setTimeout(() => {
      this.queueTimer = 0;
      this.renderQueue();
    }, QUEUE_RENDER_MS);
  }

  private async loadMeta(track: Track): Promise<void> {
    try {
      track.meta = await this.platform.readMeta(track.source);
      if (track.meta?.duration && !track.duration) track.duration = track.meta.duration;
      if (track.meta?.bpm && !track.bpm) track.bpm = track.meta.bpm;
      this.renderQueueSoon();
      if (this.dj.active) this.dj.refreshNames(track.id);
      if (track.id === this.currentId) {
        this.sendTrack();
        this.refs.formatInfo.textContent = this.formatLabel(track);
      }
    } catch (error) {
      console.info('[subgrid] no tags for', track.name, error);
    }
  }

  private removeTrack(id: number): void {
    const index = this.tracks.findIndex((t) => t.id === id);
    if (index < 0) return;
    this.tracks.splice(index, 1);
    if (this.selectedId === id) this.selectedId = this.tracks[Math.min(index, this.tracks.length - 1)]?.id ?? null;
    if (this.dj.active) this.dj.remove(id);
    else if (this.currentId === id) this.stopCurrent();
    this.preloadNext(this.current(), this.dj.active);
    this.renderQueue();
    this.persist();
  }

  private clearQueue(): void {
    this.loads.cancelPreload();
    this.tracks = [];
    this.selectedId = null;
    if (this.dj.active) this.dj.remove();
    else this.stopCurrent();
    this.renderQueue();
    this.persist();
  }

  private stopCurrent(): void {
    this.resetTransport();
    this.engine.unload();
    this.loads.releasePlayback();
    this.loads.cancelPreload();
    this.waveform.clear();
    this.followTrack(null);
  }

  private renderQueue(): void {
    this.queueView.render(
      this.tracks.map((track) => {
        const { title, artist } = trackNames(track.name, track.meta, this.state.artistNames);
        return {
          id: track.id,
          title,
          artist: artist || (this.state.artistNames && track.meta?.album) || '',
          duration: track.duration,
          bpm: track.bpm,
          error: track.error,
          rating: this.state.rateSongs ? this.ratings.get(track.source) : undefined,
        };
      }),
      this.currentId,
      this.selectedId,
      this.dj.active ? this.dj.loaded : undefined,
    );
    this.refs.hud.showDropHint(this.tracks.length === 0);
  }

  // ---------- Transport ----------

  private current(): Track | undefined {
    return this.tracks.find((t) => t.id === this.currentId);
  }

  private preloadNext(track: Track | undefined, dj = false, priority?: Track): void {
    const start = priority ? this.tracks.indexOf(priority) : track ? this.tracks.indexOf(track) + 1 : 0;
    const queue = this.tracks.slice(start).concat(this.tracks.slice(0, start));
    this.loads.preload(dj ? queue.filter(t => t.id !== this.dj.loaded.a && t.id !== this.dj.loaded.b) : queue,
      dj ? this.engine.ctx : undefined);
  }

  private resetTransport(): number {
    this.clockCheck.stop();
    this.loads.resetClock();
    this.endTaps();
    this.cuePoint = null;
    this.waveform.setCue(null);
    this.refs.cueButton.classList.remove('is-on');
    return ++this.loadToken;
  }

  private restorePlayer(song: DjSong | null, bytes?: ArrayBuffer): void {
    if (!song) return this.stopCurrent();
    this.followTrack(song);
    // The regular clock was hidden while the DJ decks were playing.
    this.updateTime();
    if (song.analysis) this.waveform.setAnalysis(song.analysis, this.engine.duration, song.grid);
    else this.waveform.setLoading(this.engine.duration);
    void this.analyse(song.track, bytes, ++this.loadToken);
  }

  private followTrack(song: DjSong | null): void {
    const track = song?.track;
    this.currentId = track?.id ?? null;
    this.analysis = song?.analysis ?? null;
    const grid = song?.grid ?? null;
    this.features.reset();
    this.features.setAnalysis(this.analysis);
    this.features.setGrid(grid);
    this.director.setTrack(this.analysis, grid);
    this.refs.formatInfo.textContent = track ? this.formatLabel(track) : 'NO TRACK';
    this.engine.setTempo(grid?.bpm ?? 0);
    this.refreshBpm();
    this.sendTrack();
    this.renderQueue();
    this.persist();
  }

  private async playTrack(id: number, autoplay: boolean): Promise<void> {
    const track = this.tracks.find((t) => t.id === id);
    if (!track) return;
    const token = this.resetTransport();
    this.selectedId = id;
    this.waveform.setLoading(track.duration ?? 0);
    // A long mix can have a saved grid even though it gets no analysis.
    const grid = this.savedGrid(track);
    if (grid) track.bpm = grid.bpm;
    this.waveform.setGrid(grid);
    this.followTrack({ track, analysis: null, grid });

    let bytes: ArrayBuffer | undefined;
    try {
      ({ bytes } = await this.loads.openPlayback(track, this.engine));
    } catch (error) {
      if (token === this.loadToken) this.failTrack(track, error);
      return;
    }
    if (token !== this.loadToken) return;
    track.duration = this.engine.duration;
    track.error = null;
    this.waveform.setDuration(track.duration);
    this.renderQueue();
    this.persist();
    if (autoplay) await this.play();
    if (token === this.loadToken) await this.analyse(track, bytes, token);
  }

  private failTrack(track: Track, error: unknown): void {
    console.error('[subgrid] could not play', track.name, error);
    track.error = `Can't play: ${errorText(error)}`;
    this.waveform.setLive(0, 'CANNOT PLAY THIS FILE');
    this.renderQueue();
    this.toast(`${track.name}: ${errorText(error)}`, true);
  }

  private async analyse(track: Track, bytes: ArrayBuffer | undefined, token: number): Promise<void> {
    const duration = this.engine.duration;
    // 0 means the file does not say how long it is. Decoding hours of audio at once would exhaust the memory.
    if (duration <= 0 || duration > MAX_ANALYSIS_SECONDS) {
      this.waveform.setLive(duration, duration > 0 ? 'LONG MIX · LIVE ANALYSIS' : 'LIVE ANALYSIS');
      this.preloadNext(track);
      return;
    }
    const started = performance.now();
    try {
      const analysis = await this.loads.regular(track, () => token === this.loadToken, bytes);
      if (!analysis || token !== this.loadToken) return;
      this.analysisMs = performance.now() - started;
      this.analysis = analysis;
      this.features.setAnalysis(analysis);
      // The listener may have jumped while the track was still being analysed.
      this.clockCheck.start();
      const grid = this.savedGrid(track) ?? analysedGrid(analysis);
      this.director.setAnalysis(analysis, grid);
      this.applyGrid(track, grid);
      this.waveform.setAnalysis(analysis, duration, grid);
    } catch (error) {
      if (token !== this.loadToken) return;
      console.error('[subgrid] analysis failed', error);
      this.toast('Track analysis failed, using live beat detection', true);
      this.waveform.setLive(duration, 'LIVE ANALYSIS');
    } finally {
      if (token === this.loadToken) this.preloadNext(track);
    }
  }

  private async play(): Promise<void> {
    if (!this.engine.hasTrack) return;
    try {
      await this.engine.play();
    } catch (error) {
      console.info('[subgrid] playback needs a click first', error);
      this.toast('Press play to start audio');
    }
  }

  private async togglePlay(): Promise<void> {
    if (this.dj.active) return this.dj.togglePlay();
    if (this.currentId === null || !this.engine.hasTrack) {
      const id = this.selectedId ?? this.tracks[0]?.id;
      if (id !== undefined) await this.playTrack(id, true);
      else await this.pick(false);
      return;
    }
    if (this.engine.playing) this.engine.pause();
    else await this.play();
  }

  private async next(auto: boolean): Promise<void> {
    const index = this.tracks.findIndex((t) => t.id === this.currentId);
    const next = this.tracks[index + 1];
    if (next) await this.playTrack(next.id, true);
    else if (!auto) this.toast('End of queue');
  }

  private async previous(): Promise<void> {
    if (this.engine.position > 3 || !this.current()) {
      this.engine.seek(0);
      return;
    }
    const index = this.tracks.findIndex((t) => t.id === this.currentId);
    const prev = this.tracks[index - 1];
    if (prev) await this.playTrack(prev.id, true);
    else this.engine.seek(0);
  }

  private cue(): void {
    if (!this.engine.hasTrack) return;
    if (this.engine.playing && this.cuePoint !== null) {
      this.engine.seek(this.cuePoint);
      return;
    }
    this.cuePoint = this.engine.position;
    this.waveform.setCue(this.cuePoint);
    this.refs.cueButton.classList.add('is-on');
  }

  // ---------- Tempo ----------

  private gridKey(track: Track): string | null {
    return track.source.kind === 'path' ? track.source.path : null;
  }

  private savedGrid(track: Track): GridOverride | null {
    const key = this.gridKey(track);
    return (key && this.state.grids[key]) || null;
  }

  private applyGrid(track: Track, grid: GridOverride | null): void {
    this.features.setGrid(grid);
    this.engine.setTempo(grid?.bpm ?? 0);
    this.waveform.setGrid(grid);
    track.bpm = grid?.bpm ?? track.meta?.bpm ?? null;
    this.renderQueue();
    this.refreshBpm();
    this.refs.hud.setBpm(grid?.bpm ?? 0);
    this.sendTrack();
  }

  /** A tempo set by hand. It is remembered with the track until it is the measured one again. */
  private setTempo(track: Track, grid: GridOverride | null): void {
    this.director.setGrid(grid);
    const key = this.gridKey(track);
    if (key) {
      if (grid && !sameGrid(grid, analysedGrid(this.analysis))) this.state.grids[key] = grid;
      else delete this.state.grids[key];
      this.persist();
    }
    this.applyGrid(track, grid);
  }

  private scaleTempo(factor: number): void {
    const track = this.current();
    const grid = this.features.getGrid();
    if (!track || !grid) {
      this.toast(track ? 'No BPM yet. Tap along with TAP to set it.' : 'Play a track first.');
      return;
    }
    const scaled = scaleGrid(grid, factor);
    if (scaled) this.setTempo(track, scaled);
    else this.toast(`The BPM stays between ${MIN_BPM} and ${MAX_BPM}.`);
  }

  private resetTempo(): void {
    const track = this.current();
    this.endTaps();
    if (track) this.setTempo(track, analysedGrid(this.analysis));
  }

  private tap(): void {
    const track = this.current();
    if (!track) {
      this.toast('Play a track first, then tap along.');
      return;
    }
    const { tapButton } = this.refs;
    this.taps = addTap(this.taps, { at: performance.now(), position: this.engine.playing ? this.engine.audiblePosition : null });
    const count = this.taps.length;
    tapButton.textContent = count < TAPS_NEEDED ? `${count}/${TAPS_NEEDED}` : 'TAP';
    tapButton.classList.add('is-on');
    setTimeout(() => tapButton.classList.remove('is-on'), 90);
    window.clearTimeout(this.tapTimer);
    this.tapTimer = window.setTimeout(() => this.endTaps(), TAP_PAUSE_MS);
    const grid = gridFromTaps(this.taps, analysedGrid(this.analysis));
    if (grid) this.setTempo(track, grid);
    else if (count >= TAPS_NEEDED) this.toast(`The BPM stays between ${MIN_BPM} and ${MAX_BPM}.`);
  }

  private endTaps(): void {
    window.clearTimeout(this.tapTimer);
    this.taps = [];
    this.refs.tapButton.textContent = 'TAP';
  }

  private refreshBpm(): void {
    const grid = this.features.getGrid();
    this.refs.bpmValue.replaceChildren(grid ? grid.bpm.toFixed(1) : '---', h('small', null, 'BPM'));
    const isByHand = grid !== null && !sameGrid(grid, analysedGrid(this.analysis));
    this.refs.bpmReset.disabled = !isByHand;
    this.refs.bpmReset.classList.toggle('is-disabled', !isByHand);
    this.refs.bpmReset.classList.toggle('is-on', isByHand);
  }

  // ---------- Look ----------

  private onSettings(settings: Readonly<ShowSettings>): void {
    // LOCK is temporary, even when an unrelated setting is saved.
    this.state.show = { ...settings, locked: false };
    this.display.settings(settings, this.director.progress);
    this.visualsMenu.setShow(settings);
    this.persist();
  }

  private onVisualChange(change: Showing): void {
    this.state.visual = change.id;
    if (this.library.entry(change.id)) this.state.lastPreset = change.id;
    this.display.current(change.id, change.name, change.place, this.list.entries.length, change.direction);
    if (this.stageOn && !change.automatic) this.refs.hud.showName(change.name);
    this.presetPanel.setCurrent(change.id);
    this.sendDot();
    this.syncTap();
    this.persist();
  }

  private onLibraryChange(change: LibraryChange): void {
    const library = this.library;
    if (change === 'entries') {
      const entries = this.list.entries;
      const current = this.show.current ?? entries[0];
      this.display.rail(current.name, this.list.positionOf(current.id), entries.length);
      this.presetPanel.setEntries(entries);
      this.presetPanel.setCurrent(current.id);
    } else if (change === 'failures') {
      this.presetPanel.setFailures(this.list.failures(library.failures));
    } else if (library.status) {
      this.presetPanel.setStatus(library.status);
      this.visualsMenu.setStatus(library.status);
    }
    if (change !== 'status') this.show.refresh();
  }

  private togglePresetPanel(): void {
    if (this.presetPanel.isOpen) {
      this.closePresetPanel();
    } else {
      this.presetPanel.open();
      this.refs.presetWell.classList.add('is-open');
    }
  }

  private closePresetPanel(): void {
    this.presetPanel.close();
    this.refs.presetWell.classList.remove('is-open');
  }

  /** Another preset folder (the folder dialog), or back to the one that is found automatically. */
  private async changePresetFolder(choose: boolean): Promise<void> {
    try {
      const status = choose ? await this.platform.milkChooseFolder() : await this.platform.milkResetFolder();
      // Null: the dialog was cancelled.
      if (status) await this.library.refresh();
    } catch {
      this.toast('Could not change the preset folder.', true);
    }
  }

  /** Applies the VISUALS settings to this window, the output window, the audio tap and the saved state. */
  private applyVisuals(settings: VisualSettings): void {
    this.state.visuals = settings;
    this.stage?.setVisuals(settings);
    this.sendVisuals();
    this.syncTap();
    this.persist();
  }

  private needsPcm(): boolean {
    return !!(this.stage?.wantsPcm || this.output?.wantsPcm);
  }

  /** Lines the live sound up with what is heard. A second window can still be crossfading or warming after this one is done. */
  private syncTap(): void {
    this.engine.syncLiveLevels();
    this.tapActive = this.needsPcm();
    this.engine.pcmTap.setActive(this.tapActive);
    if (this.tapActive) this.engine.syncPcmTap(this.stage?.milkLatencySeconds ?? 0);
  }

  /** The newest samples from the tap; read once per frame however many consumers ask. */
  private readPcm(nowMs: number): MilkPcm {
    if (this.pcmStamp !== nowMs) {
      this.pcmStamp = nowMs;
      this.engine.pcmTap.read(this.pcm);
    }
    return this.pcm;
  }

  private applyPalette(id: string): void {
    const palette = paletteById(id);
    this.state.palette = palette.id;
    document.documentElement.dataset.theme = palette.id;
    this.stage?.setPalette(palette);
    for (const swatch of this.refs.swatches) swatch.classList.toggle('is-on', swatch.dataset.palette === palette.id);
    this.waveform.markDirty();
    this.dj.markDirty();
    this.sendLook();
    this.persist();
  }

  /** How long the visuals wait for the speakers. */
  private applySync(ms: number, label: string | null): void {
    this.engine.avOffset = ms / 1000;
    this.refs.syncInput.value = String(ms);
    this.refs.syncOutput.textContent = `${ms} ms`;
    this.refs.syncInput.title = label === null ? 'Output unidentified. Adjustment lasts for this session.' : `Visual sync for ${label || 'this output'}`;
    this.syncTap();
  }

  private setFx(reverb: boolean, delay: boolean): void {
    if (reverb === this.reverbOn && delay === this.delayOn) return;
    this.reverbOn = reverb;
    this.delayOn = delay;
    this.refs.hud.setFx(reverb, delay);
    this.sendLook();
  }

  private setStage(on: boolean): void {
    this.stageOn = on;
    this.closePresetPanel();
    this.refs.app.classList.toggle('is-stage', on);
    this.refs.stageButton.classList.toggle('is-on', on);
    void this.platform.setFullscreen(on);
    this.wake();
    // Not even the pointer, until the mouse moves.
    if (on) this.refs.app.classList.add('is-idle');
  }

  private wake(): void {
    this.refs.app.classList.remove('is-idle');
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.refs.app.classList.add('is-idle'), 2500);
  }

  // ---------- Output window ----------

  private async toggleOutput(): Promise<void> {
    if (this.port) {
      await this.platform.closeOutput();
      return;
    }
    const opened = await this.platform.openOutput();
    if (!opened) this.toast('The separate output window needs the desktop app. Use STAGE here.', true);
  }

  /** A new output window: it gets everything it needs to show what this window shows, in the order it needs it. */
  private attachPort(port: MessagePort): void {
    this.port?.close();
    this.port = port;
    port.onmessage = (event: MessageEvent<LinkReply>) => this.onReply(event.data);
    this.refs.outputButton.classList.add('is-on');
    this.sendTrack();
    this.sendVisuals();
    this.sendLook();
    this.sendDot();
    this.output = new OutputStage(port, () => this.show.current?.automatic === false);
    this.show.setOutput(this.output);
    this.outputFeed.start();
  }

  private send(message: LinkMessage): void {
    this.port?.postMessage(message);
  }

  /** Reuse the envelope. postMessage snapshots it before the next frame. */
  private sendFrame(frame: VizFrame, nowMs: number): void {
    const port = this.port;
    if (!port) return;
    const message = this.frameMessage;
    message.frame = frame;
    message.pcm = this.tapActive ? this.readPcm(nowMs) : undefined;
    const cost = this.linkCost;
    if (!cost) {
      port.postMessage(message);
      return;
    }
    const started = performance.now();
    port.postMessage(message);
    cost.ms += performance.now() - started;
    cost.messages += 1;
  }

  private sendVisuals(): void {
    this.send({ type: 'visuals', settings: this.state.visuals, sampleRate: this.engine.ctx.sampleRate });
  }

  private onReply(reply: LinkReply): void {
    if (!this.output) return;
    if (reply.type === 'rendering') {
      this.output.rendered(reply);
      this.syncTap();
    } else if (reply.type === 'visual-failed') {
      const name = this.output.failed(reply.id);
      if (name) this.toast('The output window could not show ' + name + '.', true);
    } else if (reply.type === 'key') {
      this.sharedKey(reply.key, reply.shift);
    } else {
      this.statsRequests.get(reply.request)?.(reply.stats);
      this.statsRequests.delete(reply.request);
    }
  }

  /** Frame statistics of the output window over the next `ms` milliseconds; null when it does not answer. */
  private measureOutput(ms: number): Promise<OutputStats | null> {
    if (!this.port) return Promise.resolve(null);
    const request = this.nextRequest++;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.statsRequests.delete(request);
        resolve(null);
      }, ms + OUTPUT_REPLY_GRACE_MS);
      this.statsRequests.set(request, (stats) => {
        window.clearTimeout(timer);
        resolve(stats);
      });
      this.send({ type: 'measure', request, ms });
    });
  }

  private nowPlaying(): NowPlaying | null {
    const track = this.current();
    if (!track) return null;
    return {
      number: this.tracks.indexOf(track) + 1,
      ...trackNames(track.name, track.meta, this.state.artistNames),
      bpm: this.dj.active ? this.dj.bpm : this.features.getGrid()?.bpm ?? 0,
    };
  }

  private sendTrack(): void {
    const np = this.nowPlaying();
    this.refs.hud.setTrack(np);
    this.send({ type: 'track', track: np });
  }

  private sendDot(): void {
    this.send({ type: 'dot', index: this.refs.hud.litDot });
  }

  private sendLook(): void {
    this.send({ type: 'look', infoInOutput: this.state.infoInOutput, palette: this.state.palette, reverb: this.reverbOn, delay: this.delayOn });
  }

  // ---------- Per frame ----------

  /** Decide before the draw so a hot cue starts on this frame, including the pull into a drop. */
  private sampleFrame(now: number): VizFrame {
    if (this.dj.active) this.dj.update();
    const frame = this.features.compute(now);
    if (this.dj.active) frame.bpm = this.dj.bpm;
    if (this.target) this.show.frame(frame.time, now / 1000, frame.playing);
    if (this.tapActive !== this.needsPcm()) this.syncTap();
    return frame;
  }

  /** Runs once per presented frame, after the stage has been drawn. `now` is the frame's timestamp. */
  private onFrame(f: VizFrame, now: number): void {
    this.outputFeed.frame();
    this.sendFrame(f, now);
    this.display.countdown(this.director.progress);
    // Everything else writes to the DOM. Nobody can read more than 60 updates a second there,
    // and at 240 Hz the main thread has about 4 ms per frame for the visuals.
    if (this.interfaceGate.due(now)) this.updateInterface(f, now);
    if (this.readoutGate.due(now)) this.updateReadout();
  }

  private updateInterface(f: VizFrame, now: number): void {
    const r = this.refs;
    r.arrows.update(f);
    r.hud.update(f);
    if (this.dj.active) return this.dj.draw(now);
    this.waveform.update(f.time);
    this.updateSteps(f);
    this.updateTime();
    r.meter.setLevel(f.loudness);
    r.play.setPlaying(f.playing);
    r.play.setKick(f.kick);
  }

  /** Presented frame rate, backing size of the canvas in the picture and, in MilkDrop, the warp mesh. Reads no layout. */
  private updateReadout(): void {
    const stage = this.stage;
    if (!stage) return;
    const fps = String(Math.round(stage.presentedFps()));
    if (fps !== this.readoutFps) {
      this.readoutFps = fps;
      this.refs.readoutFps.textContent = fps;
    }
    const size = sizeText(stage.canvasSize(), TIMES);
    if (size !== this.readoutSize) {
      this.readoutSize = size;
      this.refs.readoutSize.textContent = size;
    }
    const meshSize = stage.meshSize();
    const mesh = meshSize ? `${meshSize[0]}${TIMES}${meshSize[1]}` : '';
    if (mesh !== this.readoutMesh) {
      this.readoutMesh = mesh;
      this.refs.readoutExtra.replaceChildren(...(mesh ? [h('i', null, '/'), 'MESH ', h('b', null, mesh)] : []));
    }
    // The output latency follows the audio device; this keeps the live sound with it.
    this.syncTap();
  }

  private updateSteps(f: VizFrame): void {
    const active = f.hasGrid || f.kickCount > 0;
    const index = ((((f.bar % 2) + 2) % 2) * 4 + f.barBeat) | 0;
    const key = active && f.playing ? String(index) : 'off';
    if (key === this.stepKey) return;
    this.stepKey = key;
    this.refs.steps.forEach((step, i) => {
      step.classList.toggle('is-now', key !== 'off' && i === index);
      step.classList.toggle('is-past', key !== 'off' && i < index);
    });
  }

  private updateTime(): void {
    const position = this.engine.position;
    const duration = this.engine.duration;
    const text = `${formatClock(position)}|-${formatTime(Math.max(0, duration - position))}`;
    if (text === this.timeText) return;
    this.timeText = text;
    const [now, left] = text.split('|');
    this.refs.timeNow.textContent = now;
    this.refs.timeLeft.textContent = left;
  }

  // ---------- Misc ----------

  private formatLabel(track: Track): string {
    const m = track.meta;
    const ext = sourceFileName(track.source).split('.').pop()?.toUpperCase() ?? '';
    const parts = [m?.codec ? m.codec.split(' ')[0].toUpperCase() : ext];
    if (m?.bitsPerSample) parts.push(`${m.bitsPerSample}-BIT`);
    if (m?.sampleRate) parts.push(`${(m.sampleRate / 1000).toFixed(m.sampleRate % 1000 ? 1 : 0)} KHZ`);
    return parts.filter(Boolean).join(' · ');
  }

  private toast(message: string, isError = false): void {
    const el = this.refs.toast;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.classList.add('is-visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), isError ? 4500 : 2200);
  }

  private persist(immediate = false): void {
    // A slow launch message must never let the initial control values erase the saved queue.
    if (!this.queueRestored) return;
    window.clearTimeout(this.saveTimer);
    const save = () => {
      const queue: string[] = [];
      const folders: (string | null)[] = [];
      this.state.current = -1;
      for (const { id, source } of this.tracks) {
        if (source.kind !== 'path') continue;
        if (id === this.currentId) this.state.current = queue.length;
        queue.push(source.path);
        folders.push(source.folder?.trim() ? source.folder : null);
      }
      this.state.queue = queue;
      this.state.folders = folders;
      this.platform.saveState(this.state);
    };
    if (immediate) save();
    else this.saveTimer = window.setTimeout(save, 400);
  }
}
