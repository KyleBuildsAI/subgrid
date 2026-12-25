import ShaderUtils from "./shaders/shaderUtils";
import { buildProgram } from "./shaders/program";

/**
 * Lines wider than one pixel. WebGL rasterises lines one pixel wide whatever gl.lineWidth says,
 * so on a feedback image larger than the 1080 lines the presets were drawn for, waves and
 * outlines would thin out. Here every segment becomes a quad widened along its minor axis: an
 * x-major segment covers `width` pixels in each column it crosses, a y-major one `width` pixels
 * in each row, which is the rule GL defines for wide aliased lines. Consecutive segments of one
 * orientation share an edge, so a strip covers no pixel twice at its joints and blends like the
 * one-pixel strip it replaces.
 *
 * Usage per strip: begin(), draw() once per copy (a "thick" strip is drawn four times with an
 * offset), end().
 */
export default class WideLines {
  constructor(gl) {
    this.gl = gl;

    const floatPrecision = ShaderUtils.getFragmentFloatPrecision(gl);
    const vertexSource = `#version 300 es
      in vec2 aStart;
      in vec2 aEnd;
      in vec4 aStartColor;
      in vec4 aEndColor;
      uniform vec2 uOffset;
      uniform vec2 uPixel;
      uniform float uWidth;
      out vec4 vColor;
      void main(void) {
        bool atEnd = (gl_VertexID & 1) == 1;
        float side = float(gl_VertexID >> 1) - 0.5;
        vec2 run = (aEnd - aStart) / uPixel;
        vec2 widen = abs(run.x) >= abs(run.y) ? vec2(0.0, uPixel.y) : vec2(uPixel.x, 0.0);
        vec2 position = (atEnd ? aEnd : aStart) + widen * (side * uWidth) + uOffset;
        vColor = atEnd ? aEndColor : aStartColor;
        gl_Position = vec4(position, 0.0, 1.0);
      }`;
    const fragmentSource = `#version 300 es
      precision ${floatPrecision} float;
      in vec4 vColor;
      out vec4 fragColor;
      void main(void) {
        fragColor = clamp(vColor, 0.0, 1.0);
      }`;
    this.shaderProgram = buildProgram(
      gl,
      "wide lines",
      vertexSource,
      fragmentSource
    );
    this.startLoc = gl.getAttribLocation(this.shaderProgram, "aStart");
    this.endLoc = gl.getAttribLocation(this.shaderProgram, "aEnd");
    this.startColorLoc = gl.getAttribLocation(
      this.shaderProgram,
      "aStartColor"
    );
    this.endColorLoc = gl.getAttribLocation(this.shaderProgram, "aEndColor");
    this.offsetLoc = gl.getUniformLocation(this.shaderProgram, "uOffset");
    this.pixelLoc = gl.getUniformLocation(this.shaderProgram, "uPixel");
    this.widthLoc = gl.getUniformLocation(this.shaderProgram, "uWidth");

    // One instance per segment. The vertex array keeps the instancing divisors away from the
    // attribute state of the other passes, which share the default vertex array.
    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    [
      this.startLoc,
      this.endLoc,
      this.startColorLoc,
      this.endColorLoc,
    ].forEach((location) => gl.vertexAttribDivisor(location, 1));
    gl.enableVertexAttribArray(this.startLoc);
    gl.enableVertexAttribArray(this.endLoc);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.gl.deleteProgram(this.shaderProgram);
    this.gl.deleteVertexArray(this.vertexArray);
  }

  /**
   * @param {WebGLBuffer} positionBuffer Filled with x, y, z per point in clip space.
   * @param {WebGLBuffer | null} colorBuffer Filled with r, g, b, a per point, or null to draw
   *   everything in `color`.
   * @param {ArrayLike<number> | null} color Used when there is no colour buffer.
   * @param {number} step Points from the start of one segment to the start of the next: 1 for
   *   a strip, 2 for separate segments.
   * @param {number} texsizeX Size of the target in pixels.
   * @param {number} texsizeY
   * @param {number} width Line width in pixels.
   */
  begin(positionBuffer, colorBuffer, color, step, texsizeX, texsizeY, width) {
    const gl = this.gl;
    const positionBytes = 3 * Float32Array.BYTES_PER_ELEMENT;
    const colorBytes = 4 * Float32Array.BYTES_PER_ELEMENT;

    gl.useProgram(this.shaderProgram);
    gl.bindVertexArray(this.vertexArray);

    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.vertexAttribPointer(
      this.startLoc,
      2,
      gl.FLOAT,
      false,
      step * positionBytes,
      0
    );
    gl.vertexAttribPointer(
      this.endLoc,
      2,
      gl.FLOAT,
      false,
      step * positionBytes,
      positionBytes
    );

    if (colorBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.enableVertexAttribArray(this.startColorLoc);
      gl.enableVertexAttribArray(this.endColorLoc);
      gl.vertexAttribPointer(
        this.startColorLoc,
        4,
        gl.FLOAT,
        false,
        step * colorBytes,
        0
      );
      gl.vertexAttribPointer(
        this.endColorLoc,
        4,
        gl.FLOAT,
        false,
        step * colorBytes,
        colorBytes
      );
    } else {
      gl.disableVertexAttribArray(this.startColorLoc);
      gl.disableVertexAttribArray(this.endColorLoc);
      gl.vertexAttrib4f(
        this.startColorLoc,
        color[0],
        color[1],
        color[2],
        color[3]
      );
      gl.vertexAttrib4f(
        this.endColorLoc,
        color[0],
        color[1],
        color[2],
        color[3]
      );
    }

    gl.uniform2f(this.pixelLoc, 2 / texsizeX, 2 / texsizeY);
    gl.uniform1f(this.widthLoc, width);
  }

  /**
   * @param {number} segments Number of segments to draw from the start of the buffers.
   * @param {number} offsetX Shift of the whole strip in clip units.
   * @param {number} offsetY
   */
  draw(segments, offsetX, offsetY) {
    if (segments < 1) {
      return;
    }
    this.gl.uniform2f(this.offsetLoc, offsetX, offsetY);
    this.gl.drawArraysInstanced(this.gl.TRIANGLE_STRIP, 0, 4, segments);
  }

  end() {
    this.gl.bindVertexArray(null);
  }
}
