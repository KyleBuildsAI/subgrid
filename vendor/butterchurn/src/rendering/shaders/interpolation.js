import ShaderUtils from "./shaderUtils";
import { buildProgram } from "./program";

/**
 * Motion faster than this share of the picture per tick is not followed: the two images are
 * crossfaded there instead. It only happens where a mesh tears the picture apart, and following
 * such a jump would drag unrelated content across the screen.
 */
const FLOW_FADE_START = 0.2;
const FLOW_FADE_END = 0.3;

/**
 * Builds the picture between two simulation ticks for smooth motion.
 *
 * The warp mesh of a tick says, for every vertex, where the new image took its content from in
 * the previous one: d = warped uv - own uv. A point of the previous image therefore travels by
 * -d during the tick. At phase t (0 = previous tick, 1 = this tick) the previous image is
 * advected forward by t, this tick's image is pulled back by 1 - t, and the two are mixed. Both
 * then show a moving feature at the same place, so it stays single instead of double exposed.
 * With the flow switched off the pass is a plain crossfade.
 */
export default class InterpolationShader {
  constructor(gl) {
    this.gl = gl;

    const floatPrecision = ShaderUtils.getFragmentFloatPrecision(gl);
    const vertexSource = `#version 300 es
      in vec2 aPos;
      in vec2 aWarpUv;
      uniform float uFlow;
      out vec2 vUv;
      out vec2 vFlow;
      void main(void) {
        gl_Position = vec4(aPos, 0.0, 1.0);
        vUv = aPos * 0.5 + 0.5;
        vec2 flow = aWarpUv - vUv;
        float followed = 1.0 - smoothstep(${FLOW_FADE_START}, ${FLOW_FADE_END}, length(flow));
        vFlow = flow * (uFlow * followed);
      }`;
    const fragmentSource = `#version 300 es
      precision ${floatPrecision} float;
      precision highp sampler2D;
      in vec2 vUv;
      in vec2 vFlow;
      out vec4 fragColor;
      uniform sampler2D uPrevious;
      uniform sampler2D uCurrent;
      uniform float uPhase;
      void main(void) {
        vec4 previous = texture(uPrevious, vUv + uPhase * vFlow);
        vec4 current = texture(uCurrent, vUv - (1.0 - uPhase) * vFlow);
        fragColor = clamp(mix(previous, current, uPhase), 0.0, 1.0);
      }`;
    this.shaderProgram = buildProgram(
      gl,
      "interpolation",
      vertexSource,
      fragmentSource
    );
    this.positionLoc = gl.getAttribLocation(this.shaderProgram, "aPos");
    this.warpUvLoc = gl.getAttribLocation(this.shaderProgram, "aWarpUv");
    this.previousLoc = gl.getUniformLocation(this.shaderProgram, "uPrevious");
    this.currentLoc = gl.getUniformLocation(this.shaderProgram, "uCurrent");
    this.phaseLoc = gl.getUniformLocation(this.shaderProgram, "uPhase");
    this.flowLoc = gl.getUniformLocation(this.shaderProgram, "uFlow");

    // The pass keeps its own copy of the tick's mesh: the warp shader's buffers change with the
    // mesh setting and the preset, while this one must keep drawing the tick it was given.
    this.positionBuf = gl.createBuffer();
    this.warpUvBuf = gl.createBuffer();
    this.indexBuf = gl.createBuffer();
    this.vertices = null;
    this.indexCount = 0;

    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuf);
    gl.vertexAttribPointer(this.positionLoc, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(this.positionLoc);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.warpUvBuf);
    gl.vertexAttribPointer(this.warpUvLoc, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(this.warpUvLoc);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bindVertexArray(null);

    // Level 0 only: the two images are sampled almost one to one, and a mesh that tears would
    // otherwise pull in coarse mip levels along the tear.
    this.sampler = gl.createSampler();
    gl.samplerParameteri(this.sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.shaderProgram);
    gl.deleteBuffer(this.positionBuf);
    gl.deleteBuffer(this.warpUvBuf);
    gl.deleteBuffer(this.indexBuf);
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteSampler(this.sampler);
  }

  /**
   * Stores the warp mesh of the tick that has just been simulated.
   * @param {Float32Array} vertices x, y, z per vertex in clip space (WarpShader.vertices).
   * @param {Uint32Array} indices Triangle list (WarpShader.indices).
   * @param {Float32Array} warpUVs u, v per vertex as the warp pass used them.
   */
  setMesh(vertices, indices, warpUVs) {
    const gl = this.gl;
    gl.bindVertexArray(this.vertexArray);
    if (vertices !== this.vertices) {
      this.vertices = vertices;
      this.indexCount = indices.length;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuf);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.warpUvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, warpUVs, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
  }

  /**
   * Draws the in-between image into the bound framebuffer.
   * @param {WebGLTexture} previousTexture Image of the tick before the last.
   * @param {WebGLTexture} currentTexture Image of the last tick.
   * @param {number} phase 0..1, how far the presented moment is from the previous tick.
   * @param {boolean} followFlow False crossfades without moving anything.
   * @param {boolean} wrap Addressing outside the image, as the warp pass of the tick used it.
   */
  render(previousTexture, currentTexture, phase, followFlow, wrap) {
    const gl = this.gl;
    const addressing = wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE;

    gl.useProgram(this.shaderProgram);
    gl.bindVertexArray(this.vertexArray);

    gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_S, addressing);
    gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_T, addressing);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    gl.bindSampler(0, this.sampler);
    gl.uniform1i(this.previousLoc, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, currentTexture);
    gl.bindSampler(1, this.sampler);
    gl.uniform1i(this.currentLoc, 1);

    gl.uniform1f(this.phaseLoc, phase);
    gl.uniform1f(this.flowLoc, followFlow ? 1 : 0);

    gl.disable(gl.BLEND);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    gl.enable(gl.BLEND);

    gl.bindVertexArray(null);
  }
}
