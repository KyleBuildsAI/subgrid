import ShaderUtils from "../shaders/shaderUtils";
import { buildProgram } from "../shaders/program";
import { scaleOpacity } from "../motionScale";

/** Opacity of the dark spot per reference step, as in MilkDrop. */
const CENTER_ALPHA = 3 / 32;

export default class DarkenCenter {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {object} opts Sizes, see Renderer.getParams().
   * @param {{ feedbackClamp: object }} tools Shared by everything that draws into the feedback
   *   image.
   */
  constructor(gl, opts, tools) {
    this.gl = gl;
    this.tools = tools;

    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

    this.generatePositions();

    this.colors = new Float32Array([
      0,
      0,
      0,
      CENTER_ALPHA,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);

    this.positionVertexBuf = this.gl.createBuffer();
    this.colorVertexBuf = this.gl.createBuffer();

    this.floatPrecision = ShaderUtils.getFragmentFloatPrecision(this.gl);
    this.createShader();
  }

  dispose() {
    this.gl.deleteProgram(this.shaderProgram);
    this.gl.deleteBuffer(this.positionVertexBuf);
    this.gl.deleteBuffer(this.colorVertexBuf);
  }

  updateGlobals(opts) {
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

    this.generatePositions();
  }

  /** @param {number} k Reference steps covered by one simulation step; 1 in the tick modes. */
  setMotionScale(k) {
    this.colors[3] = scaleOpacity(CENTER_ALPHA, k, false);
  }

  generatePositions() {
    const halfSize = 0.05;
    this.positions = new Float32Array([
      0,
      0,
      0,
      -halfSize * this.aspecty,
      0,
      0,
      0,
      -halfSize,
      0,
      halfSize * this.aspecty,
      0,
      0,
      0,
      halfSize,
      0,
      -halfSize * this.aspecty,
      0,
      0,
    ]);
  }

  createShader() {
    const vertexSource = `
      #version 300 es
      in vec3 aPos;
      in vec4 aColor;
      out vec4 vColor;
      void main(void) {
        vColor = aColor;
        gl_Position = vec4(aPos, 1.0);
      }
      `.trim();
    const fragmentSource = `
      #version 300 es
      precision ${this.floatPrecision} float;
      precision highp int;
      precision highp sampler2D;
      in vec4 vColor;
      out vec4 fragColor;
      void main(void) {
        fragColor = clamp(vColor, 0.0, 1.0);
      }
      `.trim();
    this.shaderProgram = buildProgram(
      this.gl,
      "darken center",
      vertexSource,
      fragmentSource
    );

    this.aPosLocation = this.gl.getAttribLocation(this.shaderProgram, "aPos");
    this.aColorLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "aColor"
    );
  }

  drawDarkenCenter(mdVSFrame) {
    if (mdVSFrame.darken_center !== 0) {
      this.tools.feedbackClamp.beforeDraw(false);
      this.gl.useProgram(this.shaderProgram);

      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.positionVertexBuf);
      this.gl.bufferData(
        this.gl.ARRAY_BUFFER,
        this.positions,
        this.gl.STATIC_DRAW
      );

      this.gl.vertexAttribPointer(
        this.aPosLocation,
        3,
        this.gl.FLOAT,
        false,
        0,
        0
      );
      this.gl.enableVertexAttribArray(this.aPosLocation);

      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.colorVertexBuf);
      this.gl.bufferData(
        this.gl.ARRAY_BUFFER,
        this.colors,
        this.gl.STATIC_DRAW
      );

      this.gl.vertexAttribPointer(
        this.aColorLocation,
        4,
        this.gl.FLOAT,
        false,
        0,
        0
      );
      this.gl.enableVertexAttribArray(this.aColorLocation);

      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);

      this.gl.drawArrays(this.gl.TRIANGLE_FAN, 0, this.positions.length / 3);
    }
  }
}
