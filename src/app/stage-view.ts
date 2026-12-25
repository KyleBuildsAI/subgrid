import { MilkEngine } from '../milk/milk-engine';
import {
  DEFAULT_VISUAL_SETTINGS,
  MILK_MESH_SIZES,
  type MilkMotion,
  type MilkPcm,
  type MilkPrecision,
  type MilkPresetFailure,
  type MilkStats,
  type MilkTextureFile,
  type VisualSettings,
} from '../milk/milk-types';
import { FrameMeter, frameTime, type FrameStats } from '../ui/frame-pacing';
import type { VizFrame } from '../viz/frame';
import type { Palette } from '../viz/palette';
import { Visualizer } from '../viz/visualizer';
import { Mixer } from './mixer';
import { NATIVE_SCENE_COUNT } from './scene-order';
import {
  cueLook, devicePixelSize, FrameCap, idleDeck, litShare, nativeVisual, progressAt,
  StageTicket, WarmClock, type PixelSize,
} from './stage-logic';
import type { CueLook, StageVisual, Transition, VisualId, VisualStage } from './visual';

/** A window supplies one set of features and at most one block of samples per frame. */
export interface StageSource {
  features(nowMs: number): VizFrame;
  pcm(nowMs: number): MilkPcm | null;
}

/** Native resolution limit and the sample rate of the audio tap in Hz. */
export interface StageViewOptions {
  maxPixelRatio: number;
  sampleRate(): number;
  /** The lab includes deferred ticks in the cost of the frame that scheduled them. */
  synchronousTicks?: boolean;
}

interface TextureImage {
  name: string;
  image: ImageBitmap;
}

interface Deck {
  slot: number;
  engine: MilkEngine;
  images: TextureImage[];
  undecoded: string[];
  failed: boolean;
}

interface Picture {
  visual: StageVisual;
  deck: Deck | null;
}

function description({ id, name, kind }: StageVisual) {
  return { id, name, kind };
}

interface Mix {
  /** Null keeps the last A texture while its deck is busy, or after a hold. */
  from: Picture | null;
  transition: Transition;
  startMs: number | null;
}

/** Presented pictures between expensive startup jobs. Count the frames after a job finishes. */
const STARTUP_SPACING = 2;

/** A microtask would still run in the middle of the same animation callback. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class Preparation {
  cue: StageTicket<CueLook | null> | null = null;
  show: StageTicket<true> | null = null;
  transition: Transition | null = null;
  loading = false;
  warming = false;
  ready = false;
  clock = new WarmClock();
  readonly glances: Promise<Uint8Array | null>[] = [];
  look: CueLook | null = null;
  deck: Deck | null = null;

  constructor(readonly visual: StageVisual) {}

  cancel(): void {
    this.cue?.resolve(false);
    this.show?.resolve(false);
  }
}

type Probe = (slot: 'a' | 'b' | 'mix', canvas: HTMLCanvasElement, progress: number) => void;

/** A failure to create a whole deck must not blacklist the selected preset. */
export class StageEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StageEngineError';
  }
}

function closeImages(images: readonly TextureImage[]): void {
  for (const texture of images) texture.image.close();
}

async function decodeTextures(files: readonly MilkTextureFile[]): Promise<{ images: TextureImage[]; failed: string[] }> {
  const images: TextureImage[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      const image = await createImageBitmap(new Blob([file.bytes], { type: file.mime }), { premultiplyAlpha: 'none' });
      images.push({ name: file.name, image });
    } catch {
      // Missing images have a substitute in the engine. Keep their names for the library.
      failed.push(file.name);
    }
  }
  return { images, failed };
}

function layer(anchor: HTMLCanvasElement, name: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = name;
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block', visibility: 'hidden' });
  anchor.after(canvas);
  return canvas;
}

/** Pauses before each attempt at a new renderer. A driver needs a moment to come back. */
const REPLACE_DELAYS_MS = [500, 1000, 2000, 5000, 10000];

/** One visible canvas. Only a mix draws both live sources and the compositor. */
export class StageView implements VisualStage {
  onFrame: ((frame: VizFrame, nowMs: number) => void) | null = null;
  onPresetFailure: ((failure: MilkPresetFailure) => void) | null = null;

  private readonly cap = new FrameCap();
  private readonly meter = new FrameMeter();
  private readonly observer: ResizeObserver;
  private size: PixelSize;
  private visuals = DEFAULT_VISUAL_SETTINGS;
  private frameNumber = 0;
  private visible: HTMLCanvasElement;
  private readonly first: Picture = { visual: nativeVisual(0), deck: null };
  private current = this.first;
  private readout = description(this.current.visual);
  private readonly decks: (Deck | null)[] = [null, null];
  private readonly starting: (Promise<Deck> | null)[] = [null, null];
  private mixer: Mixer | null = null;
  private mixerStarting: Promise<void> | null = null;
  private palette: Palette | null = null;
  private prepared: Promise<void> | null = null;
  private waiting: { after: number; resume: () => void } | null = null;
  private preparation: Preparation | null = null;
  private queued: Preparation | null = null;
  private mix: Mix | null = null;
  private disposed = false;
  private source: StageSource | null = null;
  private lit: StageTicket<number | null> | null = null;

  private constructor(
    private readonly host: HTMLElement,
    private viz: Visualizer,
    private readonly mixCanvas: HTMLCanvasElement,
    private readonly options: StageViewOptions,
  ) {
    this.visible = viz.canvas;
    this.size = devicePixelSize({ contentRect: host.getBoundingClientRect() }, window.devicePixelRatio);
    this.observer = new ResizeObserver((entries) => {
      this.size = devicePixelSize(entries[entries.length - 1], window.devicePixelRatio);
    });
    try {
      this.observer.observe(host, { box: 'device-pixel-content-box' });
    } catch {
      // Without the device-pixel box, scale the CSS box by the display ratio.
      this.observer.observe(host);
    }
    viz.onLost = () => void this.replaceVisualizer(viz);
  }

  /**
   * A driver update or crash takes the graphics device of the native scenes for good. MilkDrop and the
   * mixer get their contexts back from the browser; the scenes need a new renderer.
   */
  private async replaceVisualizer(lost: Visualizer): Promise<void> {
    let cause: unknown = null;
    for (const delay of REPLACE_DELAYS_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (this.disposed || this.viz !== lost) return;
      try {
        const viz = await Visualizer.create(this.host, { maxPixelRatio: this.options.maxPixelRatio });
        if (this.disposed) viz.dispose();
        else this.adoptVisualizer(viz, lost);
        return;
      } catch (error) {
        cause = error;
      }
    }
    console.error('[subgrid] the 3D scenes could not be restored', cause);
  }

  private adoptVisualizer(viz: Visualizer, lost: Visualizer): void {
    this.viz = viz;
    viz.onLost = () => void this.replaceVisualizer(viz);
    if (this.palette) viz.setPalette(this.palette);
    if (this.visible === lost.canvas) this.visible = viz.canvas;
    else viz.canvas.style.visibility = 'hidden';
    if (this.source) this.start(this.source);
    const job = this.preparation;
    if (job?.visual.kind === 'scene' && !job.ready) {
      // Its shaders were compiling on the lost device.
      job.loading = false;
      this.advance(job);
    }
    try {
      lost.dispose();
    } catch (error) {
      console.info('[subgrid] the lost renderer did not close cleanly', error);
      lost.canvas.remove();
    }
  }

  /** Leave the graphics process free to draw the first native picture. */
  static async create(host: HTMLElement, options: StageViewOptions): Promise<StageView> {
    const viz = await Visualizer.create(host, { maxPixelRatio: options.maxPixelRatio });
    if (viz.sceneNames.length !== NATIVE_SCENE_COUNT) {
      viz.dispose();
      throw new Error('The scene list could not be loaded.');
    }
    return new StageView(host, viz, layer(viz.canvas, 'mix-canvas'), options);
  }

  private async startMixer(): Promise<void> {
    await nextTask();
    if (this.disposed) return;
    const mixer = await Mixer.create(this.mixCanvas).catch((error: unknown) => {
      console.error('[subgrid] transition effects unavailable', error);
      return null;
    });
    if (!mixer) this.mixCanvas.remove();
    else if (this.disposed) mixer.dispose();
    else {
      if (this.palette) mixer.setPalette(this.palette);
      this.mixer = mixer;
    }
  }

  /** Prepare each resource once, sharing even unfinished work with cue and show. */
  prepareAll(): Promise<void> {
    return this.prepared ??= this.prepareResources();
  }

  private get busy(): boolean {
    return !!this.mix || (!!this.preparation && !this.preparation.ready);
  }

  private async prepareResources(): Promise<void> {
    let after = 1;
    const total = this.decks.length + this.sceneCount;
    for (let index = 0; index < total; index++) {
      do {
        if (this.disposed) return;
        if (this.frameNumber < after || this.busy) {
          await new Promise<void>((resume) => { this.waiting = { after, resume }; });
        }
        if (this.disposed) return;
        await nextTask();
        // A key press or AUTO can win the race between the last frame and this task.
      } while (this.busy);
      if (this.disposed) return;
      try {
        if (index < this.decks.length) await this.deck(index);
        else await this.viz.compileScene(index - this.decks.length);
      } catch {
        // Both caches evict failed entries. Retry and report only on an explicit request.
        if (this.disposed) return;
      }
      after = this.frameNumber + STARTUP_SPACING;
    }
    await this.mixerStarting;
  }

  get showing(): { id: VisualId; name: string; kind: 'scene' | 'preset' } | null {
    return this.disposed ? null : this.readout;
  }

  get cued(): VisualId | null {
    return this.preparation?.ready ? this.preparation.visual.id : null;
  }

  get transitioning(): boolean { return this.mix !== null; }

  get wantsPcm(): boolean {
    return !this.disposed && (!!this.mix?.from?.deck || !!this.current.deck || !!this.preparation?.warming);
  }

  /** A future cue cannot take a deck from a show still on its way into the picture. */
  cue(visual: StageVisual): Promise<CueLook | null | false> {
    if (this.disposed) return Promise.resolve(false);
    const ticket = new StageTicket<CueLook | null>();
    this.queued?.cancel();
    if (this.preparation?.show) {
      this.queued = new Preparation(visual);
      this.queued.cue = ticket;
    } else {
      const job = this.prepare(visual);
      job.cue?.resolve(false);
      job.cue = ticket;
      this.advance(job);
    }
    return ticket.result;
  }

  /** Reuse a cue even mid-warm. A request for a different preset cannot affect the visible deck. */
  show(visual: StageVisual, transition: Transition): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    this.queued?.cancel();
    this.queued = null;
    if (this.mix && this.current.visual.id === visual.id && !this.current.deck?.failed) {
      this.preparation?.cancel();
      this.preparation = null;
      return Promise.resolve(true);
    }
    const job = this.prepare(visual);
    job.cancel();
    job.cue = null;
    const ticket = new StageTicket<true>();
    job.show = ticket;
    job.transition = transition;
    this.advance(job);
    return ticket.result;
  }

  private prepare(visual: StageVisual): Preparation {
    if (this.preparation?.visual.id === visual.id) return this.preparation;
    this.preparation?.cancel();
    this.preparation = new Preparation(visual);
    return this.preparation;
  }

  private advance(job: Preparation): void {
    if (job.show && job.visual.id === this.current.visual.id && !this.current.deck?.failed) {
      job.deck = this.current.deck;
      job.ready = true;
    } else if (job.show && this.mix?.from?.visual.id === job.visual.id && !this.mix.from.deck?.failed) {
      // Going back to a live source can start immediately, even on a third key press.
      job.deck = this.mix.from.deck;
      job.ready = true;
    }
    if (job.ready || (job.show && job.clock.quick)) {
      if (job.show && job.transition) {
        const picture = { visual: job.visual, deck: job.deck };
        this.begin(picture, job.transition);
        job.show.resolve(true);
        this.next();
      } else {
        job.cue?.resolve(job.look);
      }
    } else if (!job.loading && (!this.mix || job.show || job.visual.kind === 'scene')) {
      // Both decks are needed until A has been copied at least once.
      if (job.visual.kind === 'preset' && this.current.deck && this.mix?.from?.deck && this.mix.startMs === null) return;
      job.loading = true;
      this.load(job).catch((error: unknown) => this.fail(job, error));
    }
  }

  private next(): void {
    this.preparation = this.queued;
    this.queued = null;
    if (this.preparation) this.advance(this.preparation);
  }

  private fail(job: Preparation, cause: unknown): void {
    if (this.preparation !== job) return;
    const error = cause instanceof StageEngineError ? cause :
      new Error(job.visual.kind === 'scene' ? 'This scene could not start.' : 'This preset could not start.', { cause });
    job.cue?.reject(error);
    job.show?.reject(error);
    this.next();
  }

  private begin(picture: Picture, transition: Transition): void {
    const previous = this.current;
    if (previous.visual.id === picture.visual.id && previous.deck === picture.deck) return;
    const running = this.mix;
    this.finishLit();
    this.current = picture;
    this.readout = description(picture.visual);
    if (running?.from?.deck === picture.deck) picture.deck?.engine.requestPresent();
    else picture.deck?.engine.resume();
    if (transition.style === 'cut' || transition.seconds <= 0 || !this.mixer?.ready) {
      this.mix = null;
      return;
    }
    // Only now is the replacement ready. Hold the last visible mix, never the one at keydown.
    // A second key can also arrive before the first mix has drawn even once.
    let from: Picture | null = previous;
    if (running) {
      if (running.startMs === null) from = running.from;
      else {
        this.mixer.hold();
        from = null;
      }
    }
    this.mix = from?.visual.id === picture.visual.id ? null : { from, transition, startMs: null };
    from?.deck?.engine.requestPresent();
  }

  private async load(job: Preparation): Promise<void> {
    const visual = job.visual;
    if (visual.kind === 'scene') {
      await this.viz.compileScene(visual.scene);
      if (job !== this.preparation) return;
      job.ready = true;
      this.advance(job);
      return;
    }
    const slot = idleDeck(this.current.deck?.slot, this.mix?.from?.deck?.slot);
    if (this.mix?.from?.deck?.slot === slot) this.mix.from = null;
    const deck = await this.deck(slot);
    // Keep bitmap creation and texture uploads out of the caller's task.
    await nextTask();
    if (job !== this.preparation) return;
    const { images, failed } = await decodeTextures(visual.preset.textures);
    if (job !== this.preparation) {
      closeImages(images);
      return;
    }
    // This deck is private until the load and warm-up succeed. Even on failure the engine
    // may still reference these bitmaps during a context restore, until the next load.
    const previous = deck.images;
    deck.images = images;
    deck.undecoded = failed;
    deck.failed = false;
    try {
      if (images.length === 0 && previous.length) deck.engine.setTextures(images);
      // The image registry retains identical bitmaps. Upload one new image and its mipmaps
      // per task, even on presets that reference a whole set of large textures.
      for (let count = 1; count <= images.length; count++) {
        await nextTask();
        if (job !== this.preparation) return;
        deck.engine.setTextures(images.slice(0, count));
      }
    } finally {
      closeImages(previous);
    }
    await deck.engine.loadPreset(visual.preset.body, 0);
    // The first simulation and seed copy belong to a subsequent presented frame.
    await nextTask();
    if (job !== this.preparation) return;
    job.deck = deck;
    job.warming = true;
  }

  private deck(slot: number): Promise<Deck> {
    return this.starting[slot] ??= this.createDeck(slot).catch((error: unknown) => {
      this.starting[slot] = null;
      throw error;
    });
  }

  private async createDeck(slot: number): Promise<Deck> {
    const canvas = layer(this.viz.canvas, 'milk-canvas');
    canvas.width = this.size.width;
    canvas.height = this.size.height;
    const quality = this.visuals.quality;
    try {
      const engine = await MilkEngine.create(canvas, quality, {
        sampleRate: this.options.sampleRate(), synchronousTicks: this.options.synchronousTicks,
      });
      if (this.disposed) {
        engine.dispose();
        throw new StageEngineError('The stage has closed.');
      }
      if (quality !== this.visuals.quality) engine.setQuality(this.visuals.quality);
      const deck: Deck = { slot, engine, images: [], undecoded: [], failed: false };
      this.decks[slot] = deck;
      engine.onPresetError = (error) => this.stopped(deck, error);
      engine.onContextLost = () => {
        const job = this.preparation;
        if (job?.deck !== deck) return;
        job.clock = new WarmClock();
        job.glances.length = 0;
        job.ready = false;
        job.warming = true;
      };
      engine.onContextRestored = (error) => {
        if (error) this.stopped(deck, new StageEngineError('The picture could not be restored.'));
      };
      return deck;
    } catch (error) {
      canvas.remove();
      throw new StageEngineError(error instanceof StageEngineError ? error.message : 'The graphics device could not start a deck.');
    }
  }

  private stopped(deck: Deck, error: Error): void {
    deck.failed = true;
    const picture = this.current.deck === deck ? this.current : this.mix?.from;
    if (picture?.deck === deck) {
      this.onPresetFailure?.({ id: picture.visual.id, message: 'This preset stopped drawing.' });
    }
    if (this.preparation?.deck === deck) this.fail(this.preparation, error);
  }

  /** Only the first warm frame takes a seed. The live buffer must still exist at that instant. */
  private warm(job: Preparation, now: number, pcm: MilkPcm | null): void {
    const engine = job.deck?.engine;
    if (!engine || engine.contextLost) return;
    const clock = job.clock;
    this.resize(engine);
    if (!clock.started) {
      engine.startFrom(this.visible);
    }
    const drew = engine.frame(now / 1000, pcm);
    if (job !== this.preparation || clock !== job.clock) return;
    clock.advance(now);
    if (job.show && clock.quick) {
      this.advance(job);
      return;
    }
    if (drew && clock.sample()) {
      job.glances.push(engine.glance().catch((error: unknown) => {
        if (job.clock === clock) this.fail(job, error);
        return null;
      }));
    }
    if (!clock.done) return;
    job.warming = false;
    Promise.all(job.glances).then((samples) => {
      if (job !== this.preparation || job.clock !== clock) return;
      job.look = cueLook(samples.filter((sample): sample is Uint8Array => sample !== null));
      job.ready = true;
      this.advance(job);
    }).catch((error: unknown) => this.fail(job, error));
  }

  /**
   * Keeps the next preset warming from a timer while a minimised window gets one frame a second.
   * Nothing is shown here; the output window waits for this deck to be ready. The first warm frame
   * stays with step(): only there does the visible canvas still hold the picture that seeds it.
   */
  warmHidden(now: number, pcm: (nowMs: number) => MilkPcm | null): void {
    const job = this.preparation;
    if (!job?.warming || !job.clock.started || (this.mix && !job.show) || !job.clock.due(now)) return;
    try {
      this.warm(job, now, pcm(now));
    } catch (error) {
      this.fail(job, error);
    }
  }

  /** Start the window's only animation loop. */
  start(source: StageSource): void {
    this.source = source;
    this.viz.setFrameLoop((timestamp) => {
      const now = Number.isFinite(timestamp) ? timestamp : frameTime();
      if (this.cap.allows(now)) this.step(now, source);
    });
  }

  stop(): void {
    this.source = null;
    this.viz.setFrameLoop(null);
  }

  /** One presented frame. The hidden lab supplies its own clock and can sample before each copy. */
  step(now: number, source: StageSource, probe?: Probe): HTMLCanvasElement {
    const frame = source.features(now);
    this.frameNumber++;
    const mixer = this.mixer;
    if (this.mix && (!mixer?.ready || this.mix.from?.deck?.engine.contextLost || this.current.deck?.engine.contextLost)) {
      this.mix = null;
      this.current.deck?.engine.requestPresent();
    }
    const mix = this.mix;
    const job = this.preparation;
    const warming = job?.warming && (!mix || job.show) && job.clock.due(now);
    const pcm = warming || mix?.from?.deck || this.current.deck ? source.pcm(now) : null;

    if (mix && mixer) {
      mix.startMs ??= now;
      const p = progressAt(mix.startMs, now, mix.transition);
      const slam = mix.transition.style === 'slam';
      if (mix.from && this.draw(mix.from, frame, now, pcm, slam)) {
        const a = this.canvas(mix.from);
        probe?.('a', a, p);
        mixer.copy(0, a);
      }
      // A classic frame between ticks has no buffer to reveal on the final handoff.
      if (p === 1) this.current.deck?.engine.requestPresent();
      const b = this.canvas(this.current);
      if (this.draw(this.current, frame, now, pcm, slam)) {
        probe?.('b', b, p);
        mixer.copy(1, b);
      }
      mixer.draw(mix.transition, p, this.size);
      probe?.('mix', mixer.canvas, p);
      if (p === 1) {
        this.mix = null;
        this.reveal(b);
      } else {
        this.reveal(mixer.canvas);
      }
    } else {
      const live = this.current.deck?.engine.contextLost ? this.first : this.current;
      if (warming && !job.clock.started) live.deck?.engine.requestPresent();
      if (this.draw(live, frame, now, pcm, false)) this.reveal(this.canvas(live));
    }

    if (warming && this.preparation === job) {
      try {
        this.warm(job, now, pcm);
      } catch (error) {
        this.fail(job, error);
      }
    }
    if (this.preparation && !this.preparation.loading && (!this.mix || this.preparation.show)) this.advance(this.preparation);
    this.meter.mark(now);
    if (this.frameNumber === 1) this.mixerStarting = this.startMixer();
    this.onFrame?.(frame, now);
    if (this.waiting && this.frameNumber >= this.waiting.after && !this.busy) {
      this.waiting.resume();
      this.waiting = null;
    }
    return this.visible;
  }

  private draw(picture: Picture, frame: VizFrame, now: number, pcm: MilkPcm | null, slam: boolean): boolean {
    if (picture.visual.kind === 'scene') {
      this.viz.renderFrame(frame, now, picture.visual.scene, slam, this.frameNumber);
      return true;
    }
    const engine = picture.deck?.engine;
    if (!engine) return false;
    this.resize(engine);
    const drew = engine.frame(now / 1000, pcm);
    if (drew && this.lit && picture === this.current) {
      const ticket = this.lit;
      this.lit = null;
      engine.glance().then((sample) => ticket.resolve(sample ? litShare(sample) : null), () => ticket.resolve(null));
    }
    return drew;
  }

  private canvas(picture: Picture): HTMLCanvasElement {
    return picture.deck?.engine.canvas ?? this.viz.canvas;
  }

  private resize(engine: MilkEngine): void {
    if (engine.canvas.width !== this.size.width || engine.canvas.height !== this.size.height) engine.resize(this.size.width, this.size.height);
  }

  private reveal(canvas: HTMLCanvasElement): void {
    if (this.visible === canvas) return;
    this.visible.style.visibility = 'hidden';
    canvas.style.visibility = 'visible';
    this.visible = canvas;
  }

  setPalette(palette: Palette): void {
    this.palette = palette;
    this.viz.setPalette(palette);
    this.mixer?.setPalette(palette);
  }

  setVisuals(settings: VisualSettings): void {
    this.visuals = settings;
    this.cap.set(settings.fpsCap);
    for (const deck of this.decks) deck?.engine.setQuality(settings.quality);
  }

  get visualSettings(): VisualSettings { return this.visuals; }
  get backend(): string { return this.viz.backend; }
  get sceneCount(): number { return this.viz.sceneNames.length; }
  get undecodedTextures(): readonly string[] { return this.current.deck?.undecoded ?? []; }
  get milkLatencySeconds(): number { return this.current.deck?.engine.latencySeconds ?? 0; }

  milkStats(): MilkStats | null {
    return this.current.deck?.engine.stats() ?? null;
  }

  milkMode(): { motion: MilkMotion; precision: MilkPrecision } | null {
    const engine = this.current.deck?.engine;
    return engine ? { motion: engine.motion, precision: engine.precision } : null;
  }

  presentedFps(): number {
    return this.current.deck?.engine.stats().framesPerSecond ?? this.meter.rollingFps();
  }

  beginCapture(): void { this.meter.beginCapture(); }
  endCapture(): FrameStats { return this.meter.endCapture(); }

  canvasSize(): PixelSize {
    const canvas = this.canvas(this.current);
    return { width: canvas.width, height: canvas.height };
  }

  meshSize(): readonly [number, number] | null {
    return this.current.deck ? MILK_MESH_SIZES[this.visuals.quality.mesh] : null;
  }

  /** Read only a completed picture. In classic mode wait for the next real tick. */
  async measureLit(): Promise<number | null> {
    this.finishLit();
    if (!this.current.deck || this.disposed || this.current.deck.engine.contextLost) return null;
    const ticket = new StageTicket<number | null>();
    this.lit = ticket;
    const value = await ticket.result;
    return value === false ? null : value;
  }

  private finishLit(): void {
    this.lit?.resolve(null);
    this.lit = null;
  }

  /** The cost lab times through the fences of every participating graphics queue. */
  async gpuDone(): Promise<void> {
    const pending: Promise<void>[] = [];
    const from = this.mix?.from;
    if (!this.current.deck || from?.visual.kind === 'scene') pending.push(this.viz.gpuDone());
    if (from?.deck) pending.push(from.deck.engine.gpuDone());
    if (this.current.deck) pending.push(this.current.deck.engine.gpuDone());
    if (this.preparation?.warming && this.preparation.deck) pending.push(this.preparation.deck.engine.gpuDone());
    if (this.mix && this.mixer) pending.push(this.mixer.gpuDone());
    await Promise.all(pending);
  }

  dispose(): void {
    this.disposed = true;
    this.waiting?.resume();
    this.waiting = null;
    this.stop();
    this.finishLit();
    this.queued?.cancel();
    this.preparation?.cancel();
    this.preparation = null;
    this.queued = null;
    this.mix = null;
    this.observer.disconnect();
    for (const deck of this.decks) {
      if (!deck) continue;
      deck.engine.dispose();
      deck.engine.canvas.remove();
      closeImages(deck.images);
    }
    if (this.mixer) this.mixer.dispose();
    else this.mixCanvas.remove();
    this.viz.dispose();
  }
}
