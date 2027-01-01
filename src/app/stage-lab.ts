import { Mixer, sizeMixer } from './mixer';
import { createFrame, type VizFrame } from '../viz/frame';
import { PALETTES } from '../viz/palette';
import { flashAt, motionBetween, nativeVisual, selection } from './stage-logic';
import { StageView, type StageSource } from './stage-view';
import { CUT, TRANSITION_STYLES, type StageVisual, type Transition, type TransitionStyle } from './visual';

/** Same clock for the strips, the frame differences and the 4K timings. */
const HZ = 240;
const FRAME_MS = 1000 / HZ;
const BPM = 174;
const BEAT_MS = 60000 / BPM;
/** Downsample the whole field, keeping enough fine lines for a movement measurement. */
const SAMPLE_WIDTH = 96;
const SAMPLE_HEIGHT = 54;
/** Leave room for two rows of five shots, even on a UHD run. */
const MAX_TILE_WIDTH = 1920;
const PAIRS = ['scene-scene', 'grid-flight', 'flight-sculpture'] as const;
type Pair = typeof PAIRS[number];
type Slot = 'a' | 'b' | 'mix';

const magnetic = nativeVisual(0);
const grid = nativeVisual(2);
const flight = nativeVisual(16);
const sculpture = nativeVisual(58);

function subjects(pair: Pair): [StageVisual, StageVisual] {
  if (pair === 'scene-scene') return [magnetic, grid];
  if (pair === 'grid-flight') return [grid, sculpture];
  return [flight, sculpture];
}

/** The drop lands exactly on a sample, even though one beat isn't a whole number of frames. */
export function labTransition(style: TransitionStyle): Transition {
  if (style === 'cut') return CUT;
  const beat = Math.round(HZ * 60 / BPM);
  const frames = style === 'slam' ? 3 * beat : style === 'whip' ? HZ * 0.45 : 2 * beat;
  return { style, seconds: frames / HZ, landing: style === 'slam' ? 1 / 3 : style === 'shock' ? 0 : style === 'slice' ? 1 : 0.5, seed: 0.634, direction: 1 };
}

/** Virtual samples are input data only. The lab creates no audio device or player. */
class Signal implements StageSource {
  private readonly frame = createFrame();
  private last = 0;
  private dropAt = Infinity;
  private dropped = false;

  dropAtTime(now: number): void {
    this.dropAt = now;
    this.dropped = false;
  }

  features(now: number): VizFrame {
    const frame = this.frame;
    frame.dt = (now - this.last) / 1000;
    this.last = now;
    frame.time = now / 1000;
    frame.playing = frame.hasGrid = true;
    frame.bpm = BPM;
    const beat = now / BEAT_MS;
    frame.beat = Math.floor(beat);
    frame.beatPhase = beat - frame.beat;
    frame.bar = Math.floor(frame.beat / 4);
    frame.barBeat = frame.beat % 4;
    frame.kick = Math.exp(-5 * frame.beatPhase);
    frame.kickCount = frame.beat;
    frame.snare = frame.beat % 2 ? frame.kick : 0;
    frame.snareCount = Math.floor((frame.beat + 1) / 2);
    if (now >= this.dropAt && !this.dropped) {
      frame.dropCount++;
      this.dropped = true;
    }
    frame.drop = this.dropped ? Math.exp((this.dropAt - now) / BEAT_MS) : 0;
    frame.intensity = 0.68 + 0.28 * frame.drop;
    frame.level = frame.loudness = 0.42 + 0.5 * frame.kick;
    frame.sub = frame.bass = frame.level;
    frame.lowMid = 0.35 + 0.2 * frame.kick;
    frame.mid = 0.38 + 0.3 * frame.snare;
    frame.high = frame.air = 0.24 + 0.15 * Math.sin(beat * Math.PI * 4);
    for (let i = 0; i < frame.spectrum.length; i++) {
      frame.spectrum[i] = (0.75 + 0.24 * Math.sin(i * 0.37 + beat * 3)) * (frame.level * Math.exp(-i / 46) + frame.high * 0.45);
    }
    for (let i = 0; i < frame.wave.length; i++) frame.wave[i] = frame.level * Math.sin(i * 0.086 + beat);
    return frame;
  }
}

function surface(width: number, height: number, read = false): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: read });
  if (!context) throw new Error('Cannot capture the stage.');
  return context;
}

function mean(pixels: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
  return sum / (pixels.length / 4 * 3 * 255);
}

/** Record the number of different bytes and the worst error, including alpha. */
export function compareBytes(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  if (a.length !== b.length) throw new Error('Endpoint dimensions differ.');
  let count = 0;
  let maximum = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    count++;
    maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
  }
  return { count, maximum };
}

/** Mean per-channel change over one 240 Hz interval. A live source can itself jump on a kick. */
export function jumpBudget(style: TransitionStyle, impact: boolean, sourceStep: number): number {
  if (style === 'cut' || (style === 'slam' && impact)) return 1;
  const allowance = style === 'slice' ? 0.16 : style === 'whip' ? 0.12 : 0.065;
  return sourceStep + allowance;
}

/** Queue scaled copies to a single atlas. Only read it after all the frames have been submitted. */
class Samples {
  private readonly cols = 16;
  private readonly context: CanvasRenderingContext2D;
  private readonly progress: number[] = [];

  constructor(count: number) {
    this.context = surface(SAMPLE_WIDTH * this.cols * 3, SAMPLE_HEIGHT * Math.ceil(count / this.cols));
  }

  add(frame: number, slot: Slot, canvas: HTMLCanvasElement, p: number): void {
    const offset = slot === 'a' ? 0 : slot === 'b' ? 1 : 2;
    const x = (frame % this.cols * 3 + offset) * SAMPLE_WIDTH;
    const y = Math.floor(frame / this.cols) * SAMPLE_HEIGHT;
    this.context.drawImage(canvas, x, y, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    this.progress[frame] = p;
  }

  measure(transition: Transition) {
    const { width, height } = this.context.canvas;
    const pixels = this.context.getImageData(0, 0, width, height).data;
    const sample = (i: number, slot: number) => {
      const start = (i % this.cols * 3 + slot) * SAMPLE_WIDTH;
      const row = Math.floor(i / this.cols) * SAMPLE_HEIGHT;
      const result = new Uint8Array(SAMPLE_WIDTH * SAMPLE_HEIGHT * 4);
      for (let y = 0; y < SAMPLE_HEIGHT; y++) {
        const at = 4 * ((row + y) * width + start);
        result.set(pixels.subarray(at, at + SAMPLE_WIDTH * 4), 4 * y * SAMPLE_WIDTH);
      }
      return result;
    };
    const brightness = { failures: 0, min: 1, max: 0, worst: 0, frame: -1 };
    const jumps = { failures: 0, max: 0, maxExcess: 0, frame: -1 };
    let previous: Uint8Array[] = [];
    let difference = 0;
    for (let i = 0; i < this.progress.length; i++) {
      const p = this.progress[i];
      const pictures = [sample(i, 0), sample(i, 1), sample(i, 2)];
      const [a, b, output] = pictures.map(mean);
      difference = Math.max(difference, motionBetween(pictures[0], pictures[1]));
      const low = 0.45 * Math.min(a, b);
      const high = 1.3 * Math.max(a, b) + flashAt(p, transition);
      const excess = Math.max(low - output, output - high);
      brightness.min = Math.min(brightness.min, output);
      brightness.max = Math.max(brightness.max, output);
      if (excess > 0) brightness.failures++;
      if (excess > brightness.worst) {
        brightness.worst = excess;
        brightness.frame = i;
      }
      if (i) {
        const impact = this.progress[i - 1] < transition.landing && p >= transition.landing;
        const live = Math.max(motionBetween(previous[0], pictures[0]), motionBetween(previous[1], pictures[1]));
        const step = motionBetween(previous[2], pictures[2]);
        const over = step - jumpBudget(transition.style, impact, live);
        jumps.max = Math.max(jumps.max, step);
        if (over > 0) jumps.failures++;
        if (over > jumps.maxExcess) {
          jumps.maxExcess = over;
          jumps.frame = i;
        }
      }
      previous = pictures;
    }
    return { brightness, jumps, sourceDifference: difference, frames: this.progress.length };
  }
}

/** Full-resolution evidence at the exact handoffs, independent of JPEG compression. */
function read(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const { width, height } = canvas;
  const context = surface(width, height, true);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, width, height).data;
}

/** Two frames on either side of a slam show where the outgoing picture disappears. */
export function shotFrames(transition: Transition): number[] {
  if (transition.style === 'cut') return [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4];
  const count = Math.round(transition.seconds * HZ);
  const hit = Math.round(count * transition.landing);
  const middle = transition.style === 'slam'
    ? [Math.round(hit / 2), hit - 1, hit, hit + 5, hit + 20, hit + 65]
    : [0.09, 0.22, 0.37, 0.53, 0.69, 0.84].map((p) => Math.round(p * count));
  return [-1, 0, ...middle, count, count + 1];
}

function yieldTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Sixteen pictures per row keep even a four-second capture inside the canvas size limit. */
const RAPID_COLUMNS = 16;
/** The longest allowed run of identical pictures after a key press, in milliseconds. */
const STILL_LIMIT_MS = 50;

/** Count unchanged frame intervals. The picture at the press is the reference, not a missed update. */
export function rapidStats(bytes: Uint8ClampedArray, frames: number, interruptions?: ReadonlySet<number>, width = SAMPLE_WIDTH, height = SAMPLE_HEIGHT) {
  const rowAt = (i: number, y: number) => ((Math.floor(i / RAPID_COLUMNS) * height + y) * RAPID_COLUMNS + i % RAPID_COLUMNS) * width * 4;
  let minimum = 1;
  let blackFrames = 0;
  let brokenHolds = 0;
  let still = 0;
  let longestStillFrames = 0;
  for (let i = 0; i < frames; i++) {
    let level = 0;
    let changed = false;
    for (let y = 0; y < height; y++) {
      const at = rowAt(i, y);
      const row = bytes.subarray(at, at + width * 4);
      level += mean(row) / height;
      if (i > 0 && !changed) {
        const previous = rowAt(i - 1, y);
        changed = motionBetween(row, bytes.subarray(previous, previous + row.length)) > 0;
      }
    }
    if (changed && interruptions?.has(i)) brokenHolds++;
    still = changed || i === 0 ? 0 : still + 1;
    longestStillFrames = Math.max(longestStillFrames, still);
    minimum = Math.min(level, minimum);
    if (level < 1 / 255) blackFrames++;
  }
  const longestStillMs = longestStillFrames * 1000 / HZ;
  return { minimum, blackFrames, brokenHolds, longestStillFrames, longestStillMs, moving: longestStillMs <= STILL_LIMIT_MS };
}

/** Submit copies immediately, including while an uncued scene loads. Read the atlas just once. */
function rapidCapture(capacity: number) {
  const samples = surface(SAMPLE_WIDTH * RAPID_COLUMNS, SAMPLE_HEIGHT * Math.ceil(capacity / RAPID_COLUMNS));
  let frames = 0;
  return {
    add(canvas: HTMLCanvasElement) {
      samples.drawImage(canvas, frames % RAPID_COLUMNS * SAMPLE_WIDTH, Math.floor(frames / RAPID_COLUMNS) * SAMPLE_HEIGHT, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      frames++;
    },
    measure(interruptions?: ReadonlySet<number>) {
      const pixels = samples.getImageData(0, 0, samples.canvas.width, Math.ceil(frames / RAPID_COLUMNS) * SAMPLE_HEIGHT);
      return rapidStats(pixels.data, frames, interruptions);
    },
  };
}

/** Drive compilation and PBO callbacks without tying virtual time to the real monitor. */
class Lab {
  readonly signal = new Signal();
  private now = 0;
  private cutProgram: Mixer | null = null;

  constructor(readonly stage: StageView) {
    this.stage.setPalette(PALETTES[0]);
    this.stage.onSceneFailure = (failure) => { throw new Error(failure.id + ' ' + failure.message); };
  }

  private step(interval = FRAME_MS) {
    this.now += interval;
    return this.stage.step(this.now, this.signal);
  }

  /** Drive the same startup as the windows. Keep the one-off driver work out of cue timings. */
  async prepare(): Promise<this> {
    let done = false;
    const ready = this.stage.prepareAll().then(() => { done = true; });
    while (!done) {
      this.step(1000 / 60);
      await new Promise<void>((resolve) => setTimeout(resolve, 1000 / 60));
    }
    await ready;
    await this.stage.gpuDone();
    return this;
  }

  private async take(visual: StageVisual, transition: Transition): Promise<void> {
    const request = this.stage.show(visual, transition);
    if (!await request) throw new Error('Overtaken show ' + visual.name);
  }

  async strip(pair: Pair, style: TransitionStyle) {
    const [from, to] = subjects(pair);
    const transition = labTransition(style);
    const shots = shotFrames(transition);
    const end = Math.round(transition.seconds * HZ);
    const count = style === 'cut' ? 2 : end + 1;
    const samples = new Samples(count);
    let moment = 'preparation';
    try {
      await this.take(from, CUT);
      for (let i = 0; i < 12; i++) this.step(1000 / 60);
      const width = Math.min(innerWidth, MAX_TILE_WIDTH);
      const height = Math.round(innerHeight * width / innerWidth);
      const strip = surface(width * 5, height * 2);
      const paint = (canvas: HTMLCanvasElement, index: number) => {
        const shot = shots.indexOf(index);
        if (shot >= 0) strip.drawImage(canvas, shot % 5 * width, Math.floor(shot / 5) * height, width, height);
      };
      let reference: Uint8ClampedArray = new Uint8ClampedArray(0);
      const endpoints: ReturnType<typeof compareBytes>[] = [];
      let frame = 0;
      const record = (slot: Slot, canvas: HTMLCanvasElement, p: number) => {
        samples.add(frame, slot, canvas, p);
        if ((p === 0 && slot === 'a') || (p === 1 && slot === 'b')) reference = read(canvas);
        if ((p === 0 || p === 1) && slot === 'mix') endpoints.push(compareBytes(reference, read(canvas)));
      };

      if (style === 'cut') {
        // A real cut bypasses the mixer. Check its program separately against the two
        // actual adjacent canvases, including native pairs which share a backing store.
        this.cutProgram ??= await Mixer.create(document.createElement('canvas'));
        const mixer = this.cutProgram;
        if (!mixer) throw new Error('Cannot test the cut shader.');
        const a = surface(innerWidth, innerHeight);
        for (let i = -5; i < 0; i++) {
          const picture = this.step();
          paint(picture, i);
          if (i === -1) a.drawImage(picture, 0, 0);
        }
        await this.take(to, CUT);
        const b = this.step();
        paint(b, 0);
        sizeMixer(mixer.canvas, b);
        mixer.copy(0, a.canvas);
        mixer.copy(1, b);
        for (frame = 0; frame <= 1; frame++) {
          record('a', a.canvas, frame);
          record('b', b, frame);
          mixer.draw(CUT, frame);
          record('mix', mixer.canvas, frame);
        }
        for (let i = 1; i <= 4; i++) paint(this.step(), i);
      } else {
        paint(this.step(), -1);
        await this.take(to, transition);
        const start = this.now + FRAME_MS;
        if (style === 'slam') this.signal.dropAtTime(start + Math.round(end / 3) * FRAME_MS);
        for (frame = 0; frame <= end + 1; frame++) {
          moment = 'frame ' + frame + '/' + end;
          this.now = start + frame * FRAME_MS;
          const canvas = this.stage.step(this.now, this.signal, record);
          paint(canvas, frame);
        }
      }
      const metrics = samples.measure(transition);
      if (metrics.frames !== count || endpoints.length !== 2 || this.stage.transitioning || this.stage.showing?.id !== to.id) {
        throw new Error('Incomplete mixer output. Check the transition shader and handoff. Received ' + metrics.frames + '/' + count + ' frames.');
      }
      const ok = endpoints.every((sample) => sample.count === 0) && metrics.brightness.failures === 0 &&
        metrics.jumps.failures === 0 && metrics.sourceDifference > 0 && metrics.brightness.min > 0;
      return { ok, from: from.name, to: to.name, transition, shots, endpoints, ...metrics, jpeg: strip.canvas.toDataURL('image/jpeg', 0.94) };
    } catch (error) {
      throw new Error(`${from.name} to ${to.name}, ${style} shader, ${moment}: ${String(error)}`, { cause: error });
    }
  }

  /** Cold switches, immediate replacements and revisits use the real GPU queue.
   * Read the actual swap chain inside the draw. Waiting a task can discard it. */
  async visit(index: number, interrupted: boolean) {
    const probe = surface(192, 96, true);
    const still = surface(innerWidth, innerHeight, true);
    const target = nativeVisual(index);
    const sample = (canvas: HTMLCanvasElement) => {
      if (canvas.style.visibility === 'hidden') throw new Error('Stage returned a hidden canvas');
      probe.drawImage(canvas, 0, 0, 192, 96);
      return probe.getImageData(0, 0, 192, 96).data;
    };
    const levels: number[] = [];
    const measure = (pixels: Uint8ClampedArray) => {
      let count = 0, white = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) >= 32) count++;
        if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >= 249) white++;
      }
      if (white * 4 > pixels.length * 0.45) throw new Error('Washed out ' + target.name);
      levels.push(count * 4 / pixels.length);
    };
    const before = sample(this.step(1000 / 60));
    if (interrupted) {
      // Leave a real mix partially presented, then overtake a different cold request.
      await this.take(nativeVisual((index + 41) % this.stage.sceneCount), selection());
      this.step(16);
      this.step(132);
    }
    const start = performance.now();
    const overtaken = interrupted ? this.stage.show(nativeVisual((index + 17) % this.stage.sceneCount), selection()) : null;
    await this.take(target, selection());
    const loadMs = performance.now() - start;
    if (overtaken) await overtaken;
    for (const dt of [16, 120, 180, 180, 135]) measure(sample(this.step(dt)));
    if (this.stage.showing?.id !== target.id || this.stage.transitioning) throw new Error('Stale scene ' + target.name);
    const a = sample(this.step(33));
    for (let i = 0; i < 6; i++) this.step(1000 / 60);
    const canvas = this.step(1000 / 60);
    const b = sample(canvas);
    measure(a);
    measure(b);
    still.drawImage(canvas, 0, 0, innerWidth, innerHeight);
    const distance = (p: Uint8ClampedArray, q: Uint8ClampedArray) => {
      let diff = 0;
      for (let i = 0; i < p.length; i++) diff += Math.abs(p[i] - q[i]);
      return diff / (p.length * 0.75 * 255);
    };
    const motion = distance(a, b);
    const changed = distance(before, b);
    const minimum = Math.min(...levels);
    return {
      shot: still.canvas.toDataURL('image/jpeg', 0.94),
      report: { id: target.id, backend: this.stage.backend, loadMs, minimum, motion, changed, levels },
    };
  }

  /** Exercise the shipping show() path without warming the whole catalogue.
   * Include the visible outgoing picture while a cold shader compiles. */
  async alternate(index: number, control: number, cycles: number, afterMixer: boolean) {
    const a = nativeVisual(index), b = nativeVisual(control);
    const backend = this.stage.backend;
    await this.take(b, CUT);
    for (let i = 0; i < 12; i++) this.step();
    await this.stage.gpuDone();
    await yieldTask();
    // Optional diagnostic only. Compile zero extra scenes and wait for
    // the transition mixer started by the very first production draw.
    const mixerStart = performance.now();
    if (afterMixer) await this.stage.prepareAll(0);
    const mixerWaitMs = afterMixer ? performance.now() - mixerStart : 0;

    const cold = rapidCapture(HZ * 4 + 20);
    cold.add(this.step());
    const start = performance.now();
    let pending = true;
    const request = this.stage.show(a, CUT);
    const synchronousMs = performance.now() - start;
    void request.then(() => { pending = false; }, () => { pending = false; });
    let frames = 1, previousCold = start, gapMs = 0;
    const gaps: { frame: number; startMs: number; waitMs: number; submitMs: number; totalMs: number }[] = [];
    while (pending && frames <= HZ * 4) {
      // Pace the cold request to wall time. Submitting four seconds of GPU
      // work in under two seconds can starve asynchronous compilation.
      if (frames % 4 === 1) {
        const remaining = start + frames * FRAME_MS - performance.now();
        await new Promise<void>(resolve => setTimeout(resolve, Math.max(0, remaining)));
      }
      const beforeSubmit = performance.now();
      cold.add(this.step());
      const now = performance.now();
      if (now - previousCold >= 20) {
        // Record long gaps without pausing for a GPU readback in the loop.
        gaps.push({ frame: frames, startMs: previousCold - start,
          waitMs: beforeSubmit - (frames === 1 ? start + synchronousMs : previousCold),
          submitMs: now - beforeSubmit, totalMs: now - previousCold });
      }
      gapMs = Math.max(gapMs, now - previousCold);
      previousCold = now;
      frames++;
    }
    if (pending || !await request || this.stage.showing?.id !== a.id) {
      throw Error(JSON.stringify({ reason: 'Cold show failed', pending, frames, synchronousMs, gapMs,
        elapsed: performance.now() - start, showing: this.stage.showing?.id, ...cold.measure() }));
    }
    const readyMs = performance.now() - start;
    for (let i = 0; i < 12; i++) cold.add(this.step());
    await this.stage.gpuDone();
    const first = { synchronousMs, readyMs, gapMs, gaps, frames: frames + 12, ...cold.measure() };

    const series = async (transition: Transition, perSwitch: number) => {
      await this.take(b, CUT);
      this.step();
      await this.stage.gpuDone();
      const capture = rapidCapture(1 + 2 * cycles * perSwitch);
      const loads: number[] = [];
      let longestMs = 0, blends = 0;
      capture.add(this.step());
      let previous = performance.now();
      for (let i = 0; i < 2 * cycles; i++) {
        const target = i % 2 ? b : a;
        const before = performance.now();
        await this.take(target, transition);
        loads.push(performance.now() - before);
        if (this.stage.transitioning) blends++;
        for (let frame = 0; frame < perSwitch; frame++) {
          const canvas = this.step();
          if (canvas.style.visibility === 'hidden') throw Error('Hidden output');
          capture.add(canvas);
          const now = performance.now();
          longestMs = Math.max(longestMs, now - previous);
          previous = now;
        }
        if (this.stage.showing?.id !== target.id || this.stage.transitioning) throw Error('Stale ' + target.name);
      }
      await this.stage.gpuDone();
      const stats = capture.measure();
      const ok = !stats.blackFrames && stats.moving && longestMs <= STILL_LIMIT_MS &&
        blends === (transition.style === 'cut' ? 0 : 2 * cycles);
      return { ok, cycles, blends, frames: 1 + 2 * cycles * perSwitch, hz: HZ, perSwitch,
        maxShowMs: Math.max(...loads), longestMs, ...stats };
    };
    const cuts = await series(CUT, 20);
    const blends = await series(selection(0.15), 42);
    return { id: a.id, control: b.id, backend, afterMixer, mixerWaitMs, limitMs: STILL_LIMIT_MS, first, cuts, blends };
  }

  async rapid() {
    await this.take(magnetic, CUT);
    this.step();
    const gap = 80;
    const change: Transition = { ...selection(0.45), style: 'whip' };
    const start = this.now;
    const frames = Math.ceil((9 * gap + change.seconds * 1000) / FRAME_MS) + 2;
    const samples = rapidCapture(frames);
    let presses = 0;
    let target = magnetic;
    const interruptions = new Set<number>();
    for (let i = 0; i < frames; i++) {
      const elapsed = i * FRAME_MS;
      if (presses < 10 && elapsed >= presses * gap) {
        if (presses > 0) interruptions.add(i);
        target = nativeVisual(1 + presses % 3);
        await this.take(target, change);
        presses++;
      }
      this.now = start + elapsed;
      samples.add(this.stage.step(this.now, this.signal));
    }
    const { minimum, blackFrames, brokenHolds } = samples.measure(interruptions);
    const actual = this.stage.showing?.id;
    const scenesOk = presses === 10 && actual === target.id && !blackFrames && !brokenHolds && !this.stage.transitioning;
    const interrupt = await this.rapidScenes(change);
    return { ok: scenesOk && interrupt.ok, actual, expected: target.id, presses, gap, frames, minimum, blackFrames, brokenHolds, interrupt };
  }

  private async rapidScenes(change: Transition) {
    const target = nativeVisual(96);
    const mix: Transition = { ...selection(2), style: 'zoom' };
    const pressFrame = Math.round(0.3 * mix.seconds * HZ);
    // Allow four virtual seconds for compilation, warm-up and the final transition.
    const limit = 4 * HZ;
    const samples = rapidCapture(limit + 1);
    await this.take(flight, CUT);
    this.step();
    await this.take(sculpture, mix);
    let picture = this.step();
    for (let i = 0; i < pressFrame; i++) picture = this.step();
    if (!this.stage.transitioning) throw new Error('Zoom stopped before the third press.');
    samples.add(picture);

    // Never await the show before sampling. The outgoing deck must be reused while B keeps moving.
    let waiting = true;
    const request = this.stage.show(target, change);
    void request.then(() => { waiting = false; }, () => { waiting = false; });
    let frames = 1;
    while (frames <= limit) {
      // Give the loader time to progress while continuing to present all frames.
      if (waiting && (frames - 1) % 4 === 0) await yieldTask();
      samples.add(this.step());
      frames++;
      if (!waiting && !this.stage.transitioning) break;
    }
    if (waiting) throw new Error('Acid Lattice did not start within four seconds of the press.');
    const accepted = await request;
    const actual = this.stage.showing?.id;
    const stats = samples.measure();
    const ok = accepted && actual === target.id && !this.stage.transitioning && stats.moving && !stats.blackFrames;
    return {
      ok, from: flight.id, to: sculpture.id, seconds: mix.seconds, pressMs: pressFrame * 1000 / HZ,
      actual, expected: target.id, frames, limitMs: STILL_LIMIT_MS, ...stats,
    };
  }

  /**
   * The longest stretches in which nothing else can run on the main thread while a visual is cued, in
   * milliseconds, for each scene after the startup jobs have finished.
   */
  async blocks(only: string | null = null) {
    const results: { name: string; seconds: number; longest: number[] }[] = [];
    const visuals = Array.from({ length: this.stage.sceneCount }, (_, i) => nativeVisual(i));
    for (const visual of visuals) {
      if (only !== null && visual.name !== only) continue;
      const gaps: number[] = [];
      let last = performance.now();
      const started = last;
      const channel = new MessageChannel();
      const mark = () => {
        const now = performance.now();
        gaps.push(now - last);
        last = now;
      };
      channel.port1.onmessage = () => {
        mark();
        channel.port2.postMessage(null);
      };
      channel.port2.postMessage(null);
      let done = false;
      try {
        const request = this.stage.cue(visual);
        void request.then(() => { done = true; }, () => { done = true; });
        while (!done) {
          await yieldTask();
          if (!done) this.step(1000 / 60);
        }
        await request;
        mark();
      } finally {
        channel.port1.close();
        channel.port2.close();
      }
      results.push({ name: visual.name, seconds: (performance.now() - started) / 1000, longest: gaps.sort((a, b) => b - a).slice(0, 4).map((gap) => Math.round(gap * 10) / 10) });
    }
    return results;
  }

  async cost() {
    const stage = this.stage;
    const test = async (name: string, draw: () => void, fence: () => Promise<void>) => {
      try {
        return await timeFrames(draw, fence);
      } catch (error) {
        throw new Error(name + ' frame timing failed: ' + String(error), { cause: error });
      }
    };
    const measure = (name: string) => test(name, () => this.step(), () => stage.gpuDone());
    const backend = stage.backend;
    this.step();
    const size = stage.canvasSize();
    if (size.width !== 3840 || size.height !== 2160) throw new Error('Expected 3840x2160 backing stores.');
    const native = await measure(magnetic.name);
    const pairs: Partial<Record<Pair, Awaited<ReturnType<typeof timeFrames>>>> = {};
    let longestCueBlockMs = 0;
    const cue = async (visual: StageVisual) => {
      // A heartbeat catches synchronous work both in cue() and later driver callbacks.
      let last = performance.now();
      const mark = () => {
        const now = performance.now();
        longestCueBlockMs = Math.max(longestCueBlockMs, now - last);
        last = now;
      };
      const channel = new MessageChannel();
      const pulse = () => channel.port2.postMessage(null);
      channel.port1.onmessage = () => { mark(); pulse(); };
      pulse();
      try {
        const request = stage.cue(visual);
        let done = false;
        void request.then(() => { done = true; }, () => { done = true; });
        while (!done) {
          await yieldTask();
          if (!done) {
            this.step(1000 / 60);
            mark();
          }
        }
        await request;
        mark();
      } finally {
        channel.port1.close();
        channel.port2.close();
      }
    };
    for (const pair of PAIRS) {
      const [from, to] = subjects(pair);
      if (stage.showing?.id !== from.id) await this.take(from, CUT);
      this.step();
      await cue(to);
      await this.take(to, selection());
      // Centre the interval around the most expensive part of the cross zoom.
      this.step();
      this.step(200);
      pairs[pair] = await measure(pair + ' zoom');
      this.step(600);
    }
    const finalScene = await measure(sculpture.name);
    stage.dispose();
    return { backend, size, hz: HZ, style: 'zoom', scene: magnetic.name, finalName: sculpture.name, native, finalScene, pairs, longestCueBlockMs };
  }
}

/** Discard two tick periods. Time a multiple of four display frames so each trial includes
 * the same share of simulation work at 240 Hz. All times are milliseconds. */
async function timeFrames(draw: () => void, fence: () => Promise<void>) {
  const settle = 8;
  const count = 48;
  for (let i = 0; i < settle; i++) draw();
  await fence();
  const cpu: number[] = [];
  const complete: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    draw();
    cpu.push(performance.now() - start);
    await fence();
    complete.push(performance.now() - start);
  }
  function stats(times: number[]) {
    times.sort((a, b) => a - b);
    return { mean: times.reduce((sum, value) => sum + value, 0) / count, median: times[count / 2], p95: times[Math.ceil(count * 0.95) - 1], max: times[count - 1] };
  }
  return { frames: count, cpuMs: stats(cpu), throughFenceMs: stats(complete) };
}

/** Validate command-line filters before starting the graphics work. */
export function stripPlan(style: string | null, pair: string | null) {
  const pairs = PAIRS.filter((name) => pair === null || pair === name);
  const styles = TRANSITION_STYLES.filter((name) => style === null || style === name);
  if (!pairs.length) throw new Error('Choose --pair ' + PAIRS.join(' or '));
  if (!styles.length) throw new Error('Choose --style ' + TRANSITION_STYLES.join(' or '));
  return { pairs, styles };
}

let pending: Promise<Lab> | undefined;
function lab(): Promise<Lab> {
  const host = document.getElementById('stage');
  if (!host) throw new Error('Missing stage host.');
  return pending ??= StageView.create(host, { maxPixelRatio: 1 }).then((stage) => new Lab(stage).prepare());
}

/** Exercise the shipping stage before prepareAll(). The gallery uses a different
 * path from a running show, so sample the actual visible canvas after each pick. */
let inspection: Promise<Lab> | undefined;
function inspectStage(webgl: boolean) {
  if (!inspection) {
    if (webgl) Object.defineProperty(navigator, 'gpu', { value: undefined });
    const host = document.getElementById('stage');
    if (!host) throw new Error('Missing stage host.');
    inspection = StageView.create(host, { maxPixelRatio: 1 }).then(stage => new Lab(stage));
  }
  return inspection;
}

async function visit(index: number, webgl: boolean, interrupted: boolean) {
  return (await inspectStage(webgl)).visit(index, interrupted);
}

const api = {
  visit,
  async alternate(index: number, control: number, webgl: boolean, cycles: number, afterMixer = false) {
    return (await inspectStage(webgl)).alternate(index, control, cycles, afterMixer);
  },
  async plan(style: string | null, pair: string | null) {
    const plan = stripPlan(style, pair);
    return { ...plan, backend: (await lab()).stage.backend };
  },
  async strip(pair: Pair, style: TransitionStyle) { return (await lab()).strip(pair, style); },
  async rapid() { return (await lab()).rapid(); },
  async cost() { return (await lab()).cost(); },
  async blocks(only: string | null = null) { return (await lab()).blocks(only); },
};

if (typeof window !== 'undefined') Object.assign(window, { stageLab: api });
