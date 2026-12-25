import { buildProgram } from "./shaders/program";

/**
 * Keeps a floating-point feedback image inside 0..1 the way an 8-bit one does by itself.
 *
 * Every shader that draws into the feedback image clamps its own output, which is what a
 * fixed-point target does to a fragment before blending. That covers alpha-blended draws. An
 * additive draw can still push the stored value above 1, where an 8-bit target would have
 * clipped the sum. Clipping after each of several additive draws equals clipping once after all
 * of them, so one full-screen pass with the MIN blend equation is enough: it runs before the
 * next draw that is not additive, and at the end of the tick.
 */
export default class FeedbackClamp {
  constructor(gl) {
    this.gl = gl;
    // Off for 8-bit targets, which clip on their own.
    this.enabled = false;
    this.pending = false;

    const vertexSource = `#version 300 es
      void main(void) {
        vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
        gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
      }`;
    const fragmentSource = `#version 300 es
      precision mediump float;
      out vec4 fragColor;
      void main(void) {
        fragColor = vec4(1.0);
      }`;
    this.shaderProgram = buildProgram(
      gl,
      "feedback clamp",
      vertexSource,
      fragmentSource
    );
    // The quad comes from gl_VertexID; an own vertex array keeps the attribute state the other
    // passes leave enabled out of this draw.
    this.vertexArray = gl.createVertexArray();
  }

  dispose() {
    this.gl.deleteProgram(this.shaderProgram);
    this.gl.deleteVertexArray(this.vertexArray);
  }

  /** @param {boolean} enabled True while the feedback image is a floating-point target. */
  setEnabled(enabled) {
    this.enabled = enabled;
    this.pending = false;
  }

  /**
   * Call before a draw into the feedback image, before setting up any GL state for it.
   * @param {boolean} additive Whether that draw adds to what is there (blend SRC_ALPHA, ONE).
   */
  beforeDraw(additive) {
    if (!this.enabled) {
      return;
    }
    if (additive) {
      this.pending = true;
    } else if (this.pending) {
      this.flush();
    }
  }

  /** Call when the tick has finished drawing into the feedback image. */
  finish() {
    if (this.enabled && this.pending) {
      this.flush();
    }
  }

  flush() {
    const gl = this.gl;
    gl.useProgram(this.shaderProgram);
    gl.bindVertexArray(this.vertexArray);
    gl.enable(gl.BLEND);
    // MIN ignores the blend factors: every channel becomes min(1, stored value).
    gl.blendEquation(gl.MIN);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.blendEquation(gl.FUNC_ADD);
    gl.bindVertexArray(null);
    this.pending = false;
  }
}
