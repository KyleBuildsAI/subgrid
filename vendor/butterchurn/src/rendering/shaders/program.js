/**
 * Shader program construction with status checks. A shader that does not compile or a program
 * that does not link raises an Error carrying the driver's info log; nothing fails silently.
 *
 * A program is made in two steps so that a preset's shaders can compile without holding the
 * animation loop: startProgram() hands the sources to the driver and returns at once,
 * finishProgram() checks the result. Asking for a compile or link status before the driver is
 * done blocks until it is, so a caller that must not block polls programReady() first.
 * buildProgram() does both steps in one go, for the engine's own small programs.
 */

const ERROR_LINE = /ERROR:\s*\d+:(\d+):/;

function describeFailure(log, source) {
  const cleaned = (log || "").split("\u0000").join("").trim();
  const match = ERROR_LINE.exec(cleaned);
  if (!match) {
    return cleaned;
  }
  const line = source.split("\n")[Number(match[1]) - 1];
  return line === undefined ? cleaned : `${cleaned}\n> ${line.trim()}`;
}

function startStage(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

function stageFailure(gl, shader, source, label, stage) {
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    return null;
  }
  const detail = describeFailure(gl.getShaderInfoLog(shader), source);
  return new Error(`${label}: ${stage} shader did not compile.\n${detail}`);
}

/**
 * The extension that reports whether a program has finished compiling and linking without
 * waiting for it, or null when the context does not have it.
 * @param {WebGL2RenderingContext} gl
 */
export function parallelCompile(gl) {
  return gl.getExtension("KHR_parallel_shader_compile");
}

/**
 * Hands both stages to the driver and asks for the link. Returns without waiting for either.
 * @param {WebGL2RenderingContext} gl
 * @param {string} label Names the program in error messages, for example "warp shader".
 * @param {string} vertexSource
 * @param {string} fragmentSource
 * @returns {object} What programReady(), finishProgram() and cancelProgram() take.
 */
export function startProgram(gl, label, vertexSource, fragmentSource) {
  const vertexShader = startStage(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = startStage(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  return {
    label,
    program,
    vertexShader,
    fragmentShader,
    vertexSource,
    fragmentSource,
  };
}

/**
 * Whether finishProgram() would return without waiting. Never blocks. Without the extension
 * there is no way to tell, so the answer is yes and finishProgram() does the waiting.
 * @param {WebGL2RenderingContext} gl
 * @param {object | null} parallel From parallelCompile().
 * @param {object} started From startProgram().
 */
export function programReady(gl, parallel, started) {
  if (!parallel || gl.isContextLost()) {
    return true;
  }
  return gl.getProgramParameter(started.program, parallel.COMPLETION_STATUS_KHR) === true;
}

function releaseStages(gl, started) {
  // The program keeps its own copy of the compiled stages.
  gl.detachShader(started.program, started.vertexShader);
  gl.detachShader(started.program, started.fragmentShader);
  gl.deleteShader(started.vertexShader);
  gl.deleteShader(started.fragmentShader);
}

/** Abandons a program that was started and is not wanted any more. */
export function cancelProgram(gl, started) {
  releaseStages(gl, started);
  gl.deleteProgram(started.program);
}

/**
 * Checks a started program and returns it. Blocks until the driver is done unless
 * programReady() said it is.
 * @param {WebGL2RenderingContext} gl
 * @param {object} started From startProgram(). Must not be used again.
 * @returns {WebGLProgram}
 * @throws {Error} When a stage did not compile or the program did not link; the message
 *   carries the info log and the offending source line. Nothing is left allocated.
 */
export function finishProgram(gl, started) {
  const { label, program } = started;
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS);
  let failure = null;
  if (!linked) {
    failure =
      stageFailure(gl, started.vertexShader, started.vertexSource, label, "vertex") ||
      stageFailure(gl, started.fragmentShader, started.fragmentSource, label, "fragment") ||
      new Error(
        `${label}: program did not link.\n${(gl.getProgramInfoLog(program) || "").trim()}`
      );
  }
  releaseStages(gl, started);
  if (failure) {
    gl.deleteProgram(program);
    throw failure;
  }
  return program;
}

/**
 * Compiles, links and checks in one go, waiting for the driver.
 * @param {WebGL2RenderingContext} gl
 * @param {string} label Names the program in error messages, for example "warp shader".
 * @param {string} vertexSource
 * @param {string} fragmentSource
 * @returns {WebGLProgram}
 */
export function buildProgram(gl, label, vertexSource, fragmentSource) {
  return finishProgram(gl, startProgram(gl, label, vertexSource, fragmentSource));
}
