import { FrameMeter, frameTime, type FrameStats } from '../ui/frame-pacing';
import type { VizFrame } from '../viz/frame';
import type { Palette } from '../viz/palette';
import { onDemand } from '../viz/scene-list';
import { Visualizer } from '../viz/visualizer';
import { Mixer, sizeMixer } from './mixer';
import { NATIVE_SCENE_COUNT, sceneEnabled } from './scene-order';
import { devicePixelSize, FrameCap, LIT_LEVEL, nativeVisual, progressAt, StageTicket, type PixelSize } from './stage-logic';
import {
  DEFAULT_VISUAL_SETTINGS, type CueLook, type SceneFailure, type StageVisual, type Transition,
  type VisualId, type VisualSettings, type VisualStage,
} from './visual';

export interface StageSource {
  features(nowMs: number): VizFrame;
}

export interface StageViewOptions {
  maxPixelRatio: number;
}

interface Mix {
  /** A null source holds the last composite after an interrupted transition. */
  from: StageVisual | null;
  transition: Transition;
  startMs: number | null;
}

const STARTUP_SPACING = 2;

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class Preparation {
  cue: StageTicket<CueLook | null> | null = null;
  show: StageTicket<true> | null = null;
  transition: Transition | null = null;
  loading = false;
  ready = false;

  constructor(readonly visual: StageVisual) {}

  cancel(): void {
    this.cue?.resolve(false);
    this.show?.resolve(false);
  }
}

type Probe = (slot: 'a' | 'b' | 'mix', canvas: HTMLCanvasElement, progress: number) => void;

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
  onSceneFailure: ((failure: SceneFailure) => void) | null = null;

  private readonly cap = new FrameCap();
  private readonly meter = new FrameMeter();
  private readonly observer: ResizeObserver;
  private size: PixelSize;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private visuals = DEFAULT_VISUAL_SETTINGS;
  private frameNumber = 0;
  private visible: HTMLCanvasElement;
  private current = nativeVisual(0);
  private failed: VisualId | null = null;
  private mixer: Mixer | null = null;
  private mixerStarting: Promise<void> | null = null;
  private palette: Palette | null = null;
  private sample: ((lit: number) => void) | null = null;
  private prepared: Promise<void> | null = null;
  private waiting: { after: number; resume: () => void } | null = null;
  private preparation: Preparation | null = null;
  private queued: Preparation | null = null;
  private mix: Mix | null = null;
  private disposed = false;
  private source: StageSource | null = null;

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
      this.prepareMixSize();
    });
    try {
      this.observer.observe(host, { box: 'device-pixel-content-box' });
    } catch {
      // Without the device-pixel box, scale the CSS box by the display ratio.
      this.observer.observe(host);
    }
    viz.onLost = () => void this.replaceVisualizer(viz);
  }

  /** A change from the deck to the stage can leave the mixer at the old size.
   * Let resizing settle, then pay for the new backing store while it is hidden.
   * An immediate switch still sizes in step(), after any hold(). */
  private prepareMixSize(): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = undefined;
    if (this.mixCanvas.width === this.size.width && this.mixCanvas.height === this.size.height) return;
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      if (this.disposed || this.mix || this.visible === this.mixCanvas || !this.mixer?.ready) return;
      try { sizeMixer(this.mixCanvas, this.size); }
      catch (error) { this.cutOnMixerError(error); }
    }, 100);
  }

  /** A device loss requires a fresh renderer. Keep the current selection and any pending cue. */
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
    if (job) {
      // Even completed pipelines belong to the previous graphics device.
      job.ready = false;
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
    // Allocate the presentation buffer at its first real size. Resizing a
    // live context twice during the first blend can stall both sources.
    sizeMixer(this.mixCanvas, this.size);
    const mixer = await Mixer.create(this.mixCanvas, this.viz.canvas).catch((error: unknown) => {
      console.error('[subgrid] transition effects unavailable', error);
      return null;
    });
    if (!mixer) this.mixCanvas.remove();
    else if (this.disposed) mixer.dispose();
    else {
      if (this.palette) mixer.setPalette(this.palette);
      this.mixer = mixer;
      this.prepareMixSize();
    }
  }

  /** On a CPU renderer a speculative shader compile can block the mixer for
   * seconds. Explicit cues, AUTO and the current picture still compile normally. */
  warmNeighbours(): Promise<void> {
    if (this.viz.software) return Promise.resolve();
    return this.prepared ??= this.prepareResources(4, true);
  }

  /** The GPU lab can also request the entire catalogue. */
  prepareAll(count = this.sceneCount): Promise<void> {
    return this.prepared ??= this.prepareResources(Math.min(count, this.sceneCount));
  }

  private get busy(): boolean {
    return !!this.mix || (!!this.preparation && !this.preparation.ready);
  }

  private async prepareResources(total: number, speculative = false): Promise<void> {
    let after = 1;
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
        const next = (this.current.scene + index) % this.sceneCount;
        // Scrolling past a CPU-heavy neighbour is not a cue.
        if (sceneEnabled(next) && (!speculative || !onDemand(next))) await this.viz.compileScene(next);
      } catch {
        // The shader cache evicts failed entries. Retry and report only on an explicit request.
        if (this.disposed) return;
      }
      after = this.frameNumber + STARTUP_SPACING;
    }
    await this.mixerStarting;
  }

  get showing(): StageVisual | null { return this.disposed ? null : this.current; }

  get cued(): VisualId | null {
    return this.preparation?.ready ? this.preparation.visual.id : null;
  }

  get transitioning(): boolean { return this.mix !== null; }

  /** A cue requested during a show must not cancel the song's incoming scene. */
  cue(visual: StageVisual): Promise<CueLook | null | false> {
    if (this.disposed || !sceneEnabled(visual.scene)) return Promise.resolve(false);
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

  show(visual: StageVisual, transition: Transition): Promise<boolean> {
    if (this.disposed || !sceneEnabled(visual.scene)) return Promise.resolve(false);
    this.queued?.cancel();
    this.queued = null;
    if (this.mix && this.current.id === visual.id && !this.failed) {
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
    if (job.ready || (job.show && !this.failed &&
        (this.current.id === job.visual.id || this.mix?.from?.id === job.visual.id))) {
      if (job.show && job.transition) {
        this.begin(job.visual, job.transition);
        job.show.resolve(true);
        this.next();
      } else job.cue?.resolve(null);
    } else if (!job.loading) {
      job.loading = true;
      const renderer = this.viz;
      void renderer.compileScene(job.visual.scene).then(() => {
        if (job !== this.preparation || renderer !== this.viz) return;
        job.ready = true;
        this.advance(job);
      }).catch((cause: unknown) => {
        if (job !== this.preparation || renderer !== this.viz) return;
        const error = new Error('This scene could not start.', { cause });
        job.cue?.reject(error);
        job.show?.reject(error);
        this.next();
      });
    }
  }

  private next(): void {
    this.preparation = this.queued;
    this.queued = null;
    if (this.preparation) this.advance(this.preparation);
  }

  private begin(picture: StageVisual, transition: Transition): void {
    const previous = this.current;
    if (previous.id === picture.id && !this.failed) return;
    const running = this.mix;
    this.current = picture;
    const recovering = !!this.failed;
    this.failed = null;
    if (recovering || transition.style === 'cut' || transition.seconds <= 0 || !this.mixer?.ready) {
      this.mix = null;
      return;
    }
    // Only now is the replacement ready. Hold the last visible mix, never the one at keydown.
    // A second key can also arrive before the first mix has drawn even once.
    let from: StageVisual | null = previous;
    if (running) {
      if (running.startMs === null) from = running.from;
      else {
        try {
          this.mixer.hold();
        } catch (error) {
          this.cutOnMixerError(error);
          return;
        }
        from = null;
      }
    }
    this.mix = from?.id === picture.id ? null : { from, transition, startMs: null };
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

  /** A failed outgoing scene must never blacklist the incoming scene. */
  private drawScene(picture: StageVisual, frame: VizFrame, now: number, slam: boolean): boolean {
    try {
      this.viz.renderFrame(frame, now, picture.scene, slam, this.frameNumber);
      return true;
    } catch (error) {
      this.mix = null;
      if (!this.failed) {
        if (picture === this.current) this.failed = picture.id;
        console.error('[subgrid] scene draw failed', picture.id, error);
        this.onSceneFailure?.({ id: picture.id, message: 'The scene stopped drawing.' });
      }
      return false;
    }
  }

  private cutOnMixerError(error: unknown): void {
    this.mix = null;
    console.error('[subgrid] transition failed, cutting to the new scene', error);
  }

  /** One presented frame. The hidden lab supplies its own clock and can sample before each copy. */
  step(now: number, source: StageSource, probe?: Probe): HTMLCanvasElement {
    const frame = source.features(now);
    this.frameNumber++;
    const mixer = this.mixer;
    if (!mixer?.ready) this.mix = null;
    else if (this.mix) {
      try { sizeMixer(mixer.canvas, this.size); }
      catch (error) { this.cutOnMixerError(error); }
    }
    const mix = this.mix;
    const canvas = this.viz.canvas;
    if (mix && mixer) {
      mix.startMs ??= now;
      const p = progressAt(mix.startMs, now, mix.transition);
      const slam = mix.transition.style === 'slam';
      // Both scenes share one renderer. Copy A before B replaces its pixels.
      if (mix.from && this.drawScene(mix.from, frame, now, slam)) {
        probe?.('a', canvas, p);
        try { mixer.copy(0, canvas); }
        catch (error) { this.cutOnMixerError(error); }
      }
      if (this.drawScene(this.current, frame, now, slam && !!this.mix)) {
        probe?.('b', canvas, p);
        if (this.mix) {
          try {
            mixer.copy(1, canvas);
            mixer.draw(mix.transition, p);
          } catch (error) {
            this.cutOnMixerError(error);
          }
          if (this.mix) probe?.('mix', mixer.canvas, p);
        }
        if (p === 1) this.mix = null;
        this.reveal(this.mix ? mixer.canvas : canvas);
      } else if (mix.from) {
        // The outgoing picture is still valid. Keep it visible while recovery loads.
        this.reveal(canvas);
      }
    } else {
      if (this.drawScene(this.failed ? nativeVisual(0) : this.current, frame, now, false)) this.reveal(canvas);
    }
    if (this.sample) this.finishSample();
    this.meter.mark(now);
    if (this.frameNumber === 1) this.mixerStarting = this.startMixer();
    this.onFrame?.(frame, now);
    if (this.waiting && this.frameNumber >= this.waiting.after && !this.busy) {
      this.waiting.resume();
      this.waiting = null;
    }
    return this.visible;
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
  }

  get visualSettings(): VisualSettings { return this.visuals; }
  get backend(): string { return this.viz.backend; }
  get sceneCount(): number { return this.viz.sceneNames.length; }
  presentedFps(): number { return this.meter.rollingFps(); }

  beginCapture(): void { this.meter.beginCapture(); }
  endCapture(): FrameStats { return this.meter.endCapture(); }

  canvasSize(): PixelSize {
    const canvas = this.visible;
    return { width: canvas.width, height: canvas.height };
  }

  /** Lab readback happens inside the draw, before a swap chain can discard its pixels. */
  measureLit(): Promise<number> {
    return new Promise((resolve) => {
      if (this.disposed) return resolve(0);
      const previous = this.sample;
      this.sample = (lit) => { previous?.(lit); resolve(lit); };
    });
  }

  private finishSample(): void {
    const callback = this.sample;
    this.sample = null;
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 54;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return callback?.(0);
    ctx.drawImage(this.visible, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.max(data[i], data[i + 1], data[i + 2]) >= LIT_LEVEL) count++;
    callback?.(count / (data.length / 4));
  }

  async gpuDone(): Promise<void> {
    await Promise.all([this.viz.gpuDone(), this.mix && this.mixer?.gpuDone()]);
  }

  dispose(): void {
    this.disposed = true;
    this.sample?.(0);
    this.sample = null;
    this.waiting?.resume();
    this.waiting = null;
    this.stop();
    this.queued?.cancel();
    this.preparation?.cancel();
    this.preparation = null;
    this.queued = null;
    this.mix = null;
    clearTimeout(this.resizeTimer);
    this.observer.disconnect();
    if (this.mixer) this.mixer.dispose();
    else this.mixCanvas.remove();
    this.viz.dispose();
  }
}
