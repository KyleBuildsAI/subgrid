import { createFrame, type VizFrame } from './frame';
import { PALETTES, type Palette } from './palette';
import { NATIVE_SCENES } from './scene-info';
import { smoothstep } from './scene-types';
import { Visualizer } from './visualizer';

const BPM = 174;
const BEAT = 60 / BPM; // Seconds per quarter note.
const BAR = 4 * BEAT;
const START = 2; // Bars of breakdown before the drums enter.
const BUILD = 16; // Bars from the start of the signal.
const DROP = 18 * BAR; // Seconds. A two-bar build ends on the downbeat.
const BENCHMARK_FRAMES = 32; // Amortise the cost of a single queue fence.
const TILE_WIDTH = 640; // Pixels per contact-sheet column.
const CAPTION = 38; // Pixels below each tile, kept out of the picture.

/** Seconds on the virtual clock, chosen to cover every particle body and scanner program. */
export const MOMENTS = [
  { id: 'calm', label: 'Calm', time: 1.2 },
  { id: 'groove-1', label: 'Groove I', time: 6.45 * BAR },
  { id: 'groove-2', label: 'Groove II', time: 8.57 * BAR },
  { id: 'kick', label: 'Kick +85 ms', time: 12 * BAR + 2.5 * BEAT + 0.085 },
  { id: 'snare', label: 'Snare +65 ms', time: 14 * BAR + BEAT + 0.065 },
  { id: 'build', label: 'Build-up', time: DROP - 0.22 },
  { id: 'drop-100', label: 'Drop +100 ms', time: DROP + 0.1 },
  { id: 'drop-800', label: 'Drop +800 ms', time: DROP + 0.8 },
];

/** Synthetic features only. Event times and envelopes are independent of the sampling rate. */
export function signal(frame: VizFrame, seconds: number, dt: number): void {
  const beats = seconds / BEAT + 1e-9;
  const bar = Math.floor(beats / 4);
  const phase = beats - bar * 4;
  const drums = bar >= START;
  const rise = smoothstep(BUILD, DROP / BAR, beats / 4);
  const energy = 0.08 + 0.62 * smoothstep(START - 0.45, START + 0.4, beats / 4) + 0.3 * rise;
  const kick = drums ? Math.exp(-(phase >= 2.5 ? phase - 2.5 : phase) * BEAT / 0.16) : 0;
  const snare = drums && beats >= START * 4 + 1 ? Math.exp(-((phase + 1) % 2) * BEAT / 0.11) : 0;
  const hats = Math.exp(-(phase % 0.5) * BEAT / 0.062);
  const wobble = 0.5 + 0.5 * Math.sin(beats * Math.PI + Math.sin(1.7 * seconds));
  frame.dt = dt;
  frame.time = seconds;
  frame.playing = frame.hasGrid = true;
  frame.bpm = BPM;
  frame.beat = Math.floor(beats);
  frame.beatPhase = beats - frame.beat;
  frame.barBeat = frame.beat % 4;
  frame.bar = bar;
  frame.kickCount = drums ? (bar - START) * 2 + (phase >= 2.5 ? 2 : 1) : 0;
  frame.snareCount = drums ? (bar - START) * 2 + Math.floor((phase + 1) / 2) : 0;
  frame.dropCount = seconds >= DROP ? 1 : 0;
  frame.kick = kick;
  frame.snare = snare;
  frame.drop = frame.dropCount ? Math.exp(-(seconds - DROP) / 1.4) : 0;
  frame.intensity = energy;
  frame.sub = energy * (0.32 + 0.37 * wobble + 0.31 * kick);
  frame.bass = energy * (0.35 + 0.42 * wobble + 0.23 * kick);
  frame.lowMid = energy * (0.41 + 0.32 * (1 - wobble));
  frame.mid = energy * (0.32 + 0.24 * wobble + 0.4 * snare);
  frame.high = energy * (0.24 + 0.43 * hats + 0.33 * snare);
  frame.air = frame.high * 0.77;
  frame.level = frame.loudness = energy * (0.56 + 0.22 * wobble + 0.12 * kick + 0.1 * snare);
  for (let i = 0; i < frame.spectrum.length; i++) {
    const u = i / (frame.spectrum.length - 1);
    const root = (u - 0.11 - 0.022 * wobble) * 17;
    const peak = (u - 0.29 - 0.27 * wobble) * 9;
    const ripple = 0.78 + 0.14 * Math.sin(0.49 * i - seconds * 3.2) + 0.08 * Math.cos(1.63 * i + seconds * 2);
    const lows = frame.sub * Math.exp(-root * root) + frame.bass * Math.exp(-peak * peak);
    const mids = frame.mid * (0.44 + 0.23 * Math.cos(32 * u + seconds));
    frame.spectrum[i] = Math.min(1, (lows + mids + frame.high * u * u) * ripple);
  }
}

/** Absolute RGB error as a fraction of full scale, without alpha. */
export function difference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (!a.length || a.length !== b.length || a.length % 4) throw new Error('Expected matching RGBA frames.');
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return sum / (a.length / 4 * 3 * 255);
}

/** Ignore the dark background and count near-white pixels separately from saturated colours. */
export function exposure(data: Uint8ClampedArray) {
  let lit = 0;
  let white = 0;
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (Math.max(r, g, b) > 42) lit++;
    if (Math.min(r, g, b) >= 245) white++;
    total += r + g + b;
  }
  const pixels = data.length / 4;
  return { lit: lit / pixels, white: white / pixels, mean: total / (pixels * 3 * 255) };
}

// The desktop build does not load global WebGPU declarations.
interface LabDevice {
  queue: { onSubmittedWorkDone(): Promise<void> };
  createShaderModule(descriptor: { label?: string }): {
    getCompilationInfo(): Promise<{ messages: { lineNum: number; message: string }[] }>;
  };
  addEventListener(type: 'uncapturederror', listener: (event: { error: Error }) => void): void;
}

// Dev-only access. Advance the real camera, dust, flash and scene on every tick, but only
// submit the requested frames. Grain is set inside renderFrame, just before pipeline.render().
interface LabAccess {
  renderer: { backend: { device?: LabDevice; gl?: WebGL2RenderingContext } };
  grain: { value: number };
  pipeline: { render(): void } | null;
  resize(): void;
}

function surface(width: number, height: number, read = false): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: read });
  if (!context) throw new Error('Cannot capture the visualizer canvas.');
  return context;
}

function size(host: HTMLElement, width: number, height: number): void {
  host.style.width = width + 'px';
  host.style.height = height + 'px';
}

class Replay {
  private readonly state: LabAccess;
  private readonly frame = createFrame();
  private index = 0;
  private frameNumber = 0;
  private readonly checks: Promise<void>[] = [];
  private readonly problems: string[] = [];
  private present = false;
  private clean = false;
  private time = 0;
  private moment = 'initialisation';

  constructor(readonly viz: Visualizer, private readonly host: HTMLElement, readonly hz: number) {
    const state = this.state = viz as unknown as LabAccess;
    if (!state.pipeline) throw new Error('The scene post-processing pipeline is unavailable.');
    const draw = state.pipeline.render.bind(state.pipeline);
    state.pipeline.render = () => {
      if (!this.present) return;
      if (this.clean) state.grain.value = 0;
      draw();
    };
    const { device, gl } = state.renderer.backend;
    if (device) {
      const create = device.createShaderModule.bind(device);
      device.createShaderModule = (descriptor) => {
        const shader = create(descriptor);
        const where = this.moment;
        this.checks.push(shader.getCompilationInfo().then((info) => {
          for (const message of info.messages) {
            this.problems.push(where + ' ' + descriptor.label + ' line ' + message.lineNum + ' ' + message.message);
          }
        }));
        return shader;
      };
      device.addEventListener('uncapturederror', (event) => this.problems.push(this.moment + ' ' + event.error.message));
    } else if (gl) {
      const compile = gl.compileShader.bind(gl);
      gl.compileShader = (shader) => {
        compile(shader);
        const log = gl.getShaderInfoLog(shader)?.trim();
        if (log) {
          const stage = gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER ? 'vertex' : 'fragment';
          this.problems.push(this.moment + ' ' + stage + ' ' + log);
        }
      };
    } else throw new Error('Cannot wait for this renderer.');
  }

  begin(index: number, palette: Palette): void {
    this.viz.setPalette(palette);
    this.index = index;
    this.time = 0;
    this.tick(0, 1 / this.hz, false, false);
  }

  private tick(time: number, dt: number, present: boolean, clean: boolean): void {
    signal(this.frame, time, dt);
    this.present = present;
    this.clean = clean;
    this.viz.renderFrame(this.frame, time * 1000, this.index, false, this.frameNumber++);
    if (!this.state.pipeline) throw new Error('Post-processing failed for ' + this.moment);
    this.time = time;
  }

  draw(label: string, seconds: number, clean = false): void {
    this.moment = NATIVE_SCENES[this.index].name + ' ' + label + ' at ' + this.hz + ' Hz';
    const dt = 1 / this.hz;
    while (this.time + dt < seconds - 1e-8) this.tick(this.time + dt, dt, false, false);
    this.tick(seconds, Math.max(0, seconds - this.time), true, clean);
  }

  async finish(): Promise<void> {
    const { device, gl } = this.state.renderer.backend;
    if (device) await device.queue.onSubmittedWorkDone();
    if (gl) {
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) throw new Error('No WebGL fence for ' + this.moment);
      try {
        gl.flush();
        while (true) {
          const status = gl.clientWaitSync(fence, 0, 0);
          if (status === gl.WAIT_FAILED) throw new Error('WebGL fence failed for ' + this.moment);
          if (status !== gl.TIMEOUT_EXPIRED) break;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } finally {
        gl.deleteSync(fence);
      }
    }
    await Promise.all(this.checks.splice(0));
    if (this.problems.length) throw new Error(this.problems.join('\n'));
  }

  async benchmark(): Promise<number> {
    const { width, height } = this.viz.canvas;
    size(this.host, 3840, 2160);
    this.state.resize();
    if (this.viz.canvas.width !== 3840 || this.viz.canvas.height !== 2160) throw new Error('4K resize failed.');
    for (let i = 0; i < 4; i++) this.draw('4K warm-up', this.time + 1 / this.hz);
    await this.finish();
    const start = performance.now();
    for (let i = 0; i < BENCHMARK_FRAMES; i++) this.draw('4K timing', this.time + 1 / this.hz);
    await this.finish();
    const cost = (performance.now() - start) / BENCHMARK_FRAMES;
    size(this.host, width, height);
    this.state.resize();
    return cost;
  }
}

interface Request {
  scene: string;
  palette: string;
  hz: number;
  width: number;
  height: number;
  webgl: boolean;
}

// Reuse the same contexts for the entire run. Each cadence gets independent scene state.
const players = new Map<number, Replay>();

async function player(hz: number, request: Request): Promise<Replay> {
  const existing = players.get(hz);
  if (existing) return existing;
  const host = document.createElement('div');
  size(host, request.width, request.height);
  document.body.append(host);
  const viz = await Visualizer.create(host, { maxPixelRatio: 1 });
  if (request.webgl && viz.backend !== 'WebGL2') throw new Error('Could not force WebGL2.');
  const replay = new Replay(viz, host, hz);
  players.set(hz, replay);
  return replay;
}

/** Drive the virtual clocks and return the shots and measurements for one scene. */
export async function shoot(request: Request) {
  const { scene, width, height, hz } = request;
  const index = NATIVE_SCENES.findIndex((info) => info.slug === scene);
  const palette = PALETTES.find((entry) => entry.id === request.palette);
  if (index < 0 || !palette) throw new Error('Unknown scene or palette.');
  // Match the renderer's adapter check even when the Chromium switch leaves navigator.gpu present.
  if (request.webgl && players.size === 0) Object.defineProperty(navigator, 'gpu', { value: undefined });
  const main = await player(hz, request);
  const slow = await player(60, request);
  const fast = await player(240, request);
  for (const replay of players.values()) replay.begin(index, palette);
  const tileHeight = Math.round(TILE_WIDTH * height / width);
  const sheet = surface(TILE_WIDTH * 2, (tileHeight + CAPTION) * 4);
  sheet.fillStyle = '#090b0f';
  sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height);
  sheet.imageSmoothingQuality = 'high';
  sheet.font = 'bold 16px Consolas, monospace';
  const capture = surface(width, height, true);
  function pixels(replay: Replay) {
    const canvas = replay.viz.canvas;
    if (canvas.width !== width || canvas.height !== height) throw new Error('Capture size changed.');
    capture.drawImage(canvas, 0, 0);
    return capture.getImageData(0, 0, width, height).data;
  }
  const pictures: Record<string, string> = {};
  const samples = [];
  const failures: string[] = [];
  for (const [i, { id, time, label }] of MOMENTS.entries()) {
    try {
      main.draw(id, time);
      const light = exposure(pixels(main));
      pictures[id] = capture.canvas.toDataURL('image/jpeg', 0.95);
      const x = (i % 2) * TILE_WIDTH;
      const y = Math.floor(i / 2) * (tileHeight + CAPTION);
      sheet.drawImage(capture.canvas, x, y, TILE_WIDTH, tileHeight);
      sheet.fillStyle = palette.main;
      sheet.fillText(scene.toUpperCase() + '  /  ' + palette.label, x + 12, y + tileHeight + 24);
      sheet.fillStyle = '#eef1f5';
      sheet.fillText(label + '     ' + time.toFixed(3) + ' s', x + 290, y + tileHeight + 24);
      if (light.lit < 0.02) failures.push(id + ' is too dark');
      if (light.white > 0.08 || light.mean > 0.82) failures.push(id + ' is washed out');

      // Capture immediately, before Chromium presents and invalidates the drawing buffer.
      let motion: number | undefined;
      let rateError: number | undefined;
      if (id === 'groove-1' || id === 'drop-800') {
        slow.draw(id, time, true);
        const a = pixels(slow);
        fast.draw(id, time, true);
        const b = pixels(fast);
        rateError = difference(a, b);
        if (rateError >= 0.02) failures.push(id + ' differs by at least 2% at 60 and 240 Hz');
        const before = main === slow ? a : main === fast ? b : pixelsAfterCleanDraw(main, id, time);
        main.draw(id + ' neighbour', time + 1 / hz, true);
        motion = difference(before, pixels(main));
        if (motion <= 0.00001) failures.push(id + ' is stationary');
      }
      samples.push({ id, time, ...light, motion, rateError });
    } catch (error) {
      throw new Error(scene + ' ' + id + ' ' + String(error));
    }
  }
  function pixelsAfterCleanDraw(replay: Replay, id: string, time: number) {
    replay.draw(id, time, true);
    return pixels(replay);
  }
  for (const replay of players.values()) await replay.finish();
  const ms4k = await main.benchmark();
  pictures.sheet = sheet.canvas.toDataURL('image/jpeg', 0.94);
  const report = { scene, palette: palette.id, hz, width, height, backend: main.viz.backend, ms4k, frames4k: BENCHMARK_FRAMES, samples, failures };
  return { pictures, report };
}

declare global {
  interface Window {
    sceneLab: { shoot: typeof shoot };
  }
}

if (typeof window !== 'undefined') window.sceneLab = { shoot };
