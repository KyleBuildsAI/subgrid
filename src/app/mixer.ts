import { waitForGpu } from '../viz/gpu-fence';
import { PALETTES, type Palette } from '../viz/palette';
import { ease, flashAt, selection, slamAmount, type PixelSize } from './stage-logic';
import { transitionShader, vertexShader } from './transition-shaders';
import { TRANSITION_STYLES, type Transition, type TransitionStyle } from './visual';

interface Picture {
  texture: WebGLTexture;
  width: number;
  height: number;
}

const uniforms = ['pictureA', 'pictureB', 'resolution', 'hot', 'progress', 'eased', 'seconds', 'direction', 'seed', 'slamAmount', 'landed', 'flash'] as const;
type Locations = Record<typeof uniforms[number], WebGLUniformLocation | null>;
interface Effect {
  program: WebGLProgram;
  location: Locations;
}

function picture(gl: WebGL2RenderingContext): Picture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('Could not create a transition texture.');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
  return { texture, width: 0, height: 0 };
}

function shader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const result = gl.createShader(type);
  if (!result) throw new Error('Could not build a transition shader.');
  gl.shaderSource(result, source);
  gl.compileShader(result);
  return result;
}

/** Resizing a WebGL canvas can drain commands already issued by both renderers.
 * Call before the two source draws, after holding any interrupted blend. */
export function sizeMixer(canvas: HTMLCanvasElement, size: PixelSize): void {
  if (canvas.width !== size.width) canvas.width = size.width;
  if (canvas.height !== size.height) canvas.height = size.height;
}

/** One opaque layer above both sources. The canvas retains its last draw so a key press
 * between frames can freeze the visible result without copying every frame into a third texture. */
export class Mixer {
  private generation = 0;
  private effects = new Map<TransitionStyle, Effect>();
  private pictures: Picture[] = [];
  private readonly hot = new Float32Array(3);
  private disposed = false;
  private readonly lost = (event: Event) => {
    event.preventDefault();
    this.generation++;
    this.effects.clear();
    this.pictures.length = 0;
  };
  private readonly restored = () => {
    this.build().catch((error: unknown) => console.error('[subgrid] transition effects unavailable', error));
  };

  private constructor(readonly canvas: HTMLCanvasElement, private readonly gl: WebGL2RenderingContext) {
    this.setPalette(PALETTES[0]);
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.restored);
  }

  /** Compile everything at startup. A machine without a spare context can still cut. */
  static async create(canvas: HTMLCanvasElement, source?: HTMLCanvasElement): Promise<Mixer | null> {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
      preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    if (!gl) return null;
    const mixer = new Mixer(canvas, gl);
    try {
      await mixer.build(source);
      return mixer;
    } catch (error) {
      mixer.dispose();
      throw error;
    }
  }

  private async build(source?: HTMLCanvasElement): Promise<void> {
    const gl = this.gl;
    const generation = ++this.generation;
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.pictures = [picture(gl), picture(gl)];
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const vertex = shader(gl, gl.VERTEX_SHADER, vertexShader);
    // Linking every style together can starve the renderer while ANGLE
    // starts a compiler thread for each one. Give the first live frames
    // headroom even if another scene is being prepared at the same time.
    const jobs: { style: TransitionStyle; fragment: WebGLShader; program: WebGLProgram }[] = [];
    const width = parallel ? 2 : TRANSITION_STYLES.length;
    try {
      for (let offset = 0; offset < TRANSITION_STYLES.length; offset += width) {
        if (generation !== this.generation || gl.isContextLost()) return;
        for (const style of TRANSITION_STYLES.slice(offset, offset + width)) {
          const program = gl.createProgram();
          if (!program) throw new Error(`Could not build the ${style} transition.`);
          const fragment = shader(gl, gl.FRAGMENT_SHADER, transitionShader(style));
          jobs.push({ style, fragment, program });
          gl.attachShader(program, vertex);
          gl.attachShader(program, fragment);
          gl.linkProgram(program);
        }
        if (parallel) {
          gl.flush();
          const pending = jobs.slice(offset);
          while (generation === this.generation && !gl.isContextLost() &&
              pending.some(({ program }) => !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR))) {
            await new Promise<void>((resolve) => setTimeout(resolve, 4));
          }
        }
      }
      // Querying one uniform may flush all programs on this context.
      if (generation !== this.generation || gl.isContextLost()) return;
      // A first canvas transfer can start a separate driver shader. Include
      // one pixel in the startup fence, before any blend is visible. Leave
      // both dimensions at zero so copy() allocates the real images later.
      for (const slot of [0, 1] as const) {
        this.bind(slot);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
      if (source?.width && source.height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      // A completed link can precede the driver's actual submission by
      // hundreds of ms. Yield here while the first scene keeps drawing.
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (fence) {
        gl.flush();
        try {
          while (generation === this.generation && !gl.isContextLost() &&
              gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
            await new Promise<void>((resume) => setTimeout(resume, 4));
          }
        } finally {
          if (generation === this.generation && !gl.isContextLost()) gl.deleteSync(fence);
        }
      }
      for (const { style, program, fragment } of jobs) {
        if (generation !== this.generation || gl.isContextLost()) return;
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
          throw new Error(`Transition ${style} shader: ${gl.getShaderInfoLog(vertex)} ${gl.getShaderInfoLog(fragment)} ${gl.getProgramInfoLog(program)}`);
        }
        const location = {} as Locations;
        for (const key of uniforms) location[key] = gl.getUniformLocation(program, key);
        gl.useProgram(program);
        gl.uniform1i(location.pictureA, 0);
        gl.uniform1i(location.pictureB, 1);
        this.effects.set(style, { program, location });
      }
      this.render(selection(), 0.5, { width: 1, height: 1 });
      gl.flush();
    } finally {
      if (generation === this.generation && !gl.isContextLost()) {
        gl.deleteShader(vertex);
        for (const { style, program, fragment } of jobs) {
          gl.deleteShader(fragment);
          if (!this.effects.has(style)) gl.deleteProgram(program);
        }
      }
    }
  }

  get ready(): boolean {
    return this.effects.size === TRANSITION_STYLES.length && !this.gl.isContextLost();
  }

  setPalette(palette: Palette): void {
    // Both input canvases already carry display bytes.
    for (let i = 0; i < 3; i++) this.hot[i] = parseInt(palette.hot.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  }

  private bind(slot: 0 | 1): Picture {
    const gl = this.gl;
    const target = this.pictures[slot];
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    return target;
  }

  /** Called immediately after a draw. A missed classic tick leaves its last texture intact. */
  copy(slot: 0 | 1, source: HTMLCanvasElement): void {
    const gl = this.gl;
    const target = this.bind(slot);
    if (target.width !== source.width || target.height !== source.height) {
      target.width = source.width;
      target.height = source.height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, target.width, target.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** The old mix becomes A. Framebuffer and texture already share the same vertical axis. */
  hold(): void {
    const gl = this.gl;
    const target = this.bind(0);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, this.canvas.width, this.canvas.height, 0);
    // A subsequent live copy needs RGBA storage again.
    target.width = 0;
  }

  draw(transition: Transition, p: number): void {
    this.render(transition, p, this.canvas);
  }

  private render(transition: Transition, p: number, size: PixelSize): void {
    const gl = this.gl;
    const effect = this.effects.get(transition.style);
    if (!effect) throw new Error(`Missing transition shader: ${transition.style}`);
    const u = effect.location;
    gl.viewport(0, 0, size.width, size.height);
    gl.useProgram(effect.program);
    gl.uniform2f(u.resolution, size.width, size.height);
    gl.uniform3fv(u.hot, this.hot);
    gl.uniform1f(u.progress, p);
    gl.uniform1f(u.eased, ease(transition.style, p));
    gl.uniform1f(u.seed, transition.seed);
    gl.uniform1f(u.seconds, transition.seconds);
    gl.uniform1f(u.direction, transition.direction);
    if (transition.style === 'slam') {
      gl.uniform1f(u.slamAmount, slamAmount(p, transition.landing));
      gl.uniform1f(u.landed, p >= transition.landing ? 1 : 0);
      gl.uniform1f(u.flash, flashAt(p, transition));
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Lab only. No fence or readback on the presentation path. */
  gpuDone(): Promise<void> {
    return waitForGpu(this.gl);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.restored);
    this.effects.clear();
    this.pictures.length = 0;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.remove();
  }
}
