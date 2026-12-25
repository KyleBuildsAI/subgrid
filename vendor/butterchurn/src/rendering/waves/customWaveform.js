import Utils from "../../utils";
import ShaderUtils from "../shaders/shaderUtils";
import WaveUtils from "./waveUtils";
import { buildProgram } from "../shaders/program";
import { scaleOpacity } from "../motionScale";

export default class CustomWaveform {
  /**
   * @param {number} index Which of the preset's four custom waves this draws.
   * @param {WebGL2RenderingContext} gl
   * @param {object} opts Sizes, see Renderer.getParams().
   * @param {{ feedbackClamp: object, wideLines: object }} tools Shared by everything that draws
   *   into the feedback image.
   */
  constructor(index, gl, opts, tools) {
    this.index = index;
    this.gl = gl;
    this.tools = tools;
    this.motionScale = 1;

    const maxSamples = 512;
    this.pointsData = [
      new Float32Array(maxSamples),
      new Float32Array(maxSamples),
    ];
    this.positions = new Float32Array(maxSamples * 3);
    this.colors = new Float32Array(maxSamples * 4);
    this.smoothedPositions = new Float32Array((maxSamples * 2 - 1) * 3);
    this.smoothedColors = new Float32Array((maxSamples * 2 - 1) * 4);

    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.lineWidth = opts.lineWidth;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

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
    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.lineWidth = opts.lineWidth;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;
  }

  /** @param {number} k Reference steps covered by one simulation step; 1 in the tick modes. */
  setMotionScale(k) {
    this.motionScale = k;
  }

  createShader() {
    const vertexSource = `
      #version 300 es
      uniform float uSize;
      uniform vec2 thickOffset;
      in vec3 aPos;
      in vec4 aColor;
      out vec4 vColor;
      void main(void) {
        vColor = aColor;
        gl_PointSize = uSize;
        gl_Position = vec4(aPos + vec3(thickOffset, 0.0), 1.0);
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
      "custom waveform",
      vertexSource,
      fragmentSource
    );

    this.aPosLocation = this.gl.getAttribLocation(this.shaderProgram, "aPos");
    this.aColorLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "aColor"
    );

    this.sizeLoc = this.gl.getUniformLocation(this.shaderProgram, "uSize");
    this.thickOffsetLoc = this.gl.getUniformLocation(
      this.shaderProgram,
      "thickOffset"
    );
  }

  generateWaveform(
    timeArrayL,
    timeArrayR,
    freqArrayL,
    freqArrayR,
    globalVars,
    presetEquationRunner,
    waveEqs,
    alphaMult
  ) {
    if (waveEqs.baseVals.enabled !== 0 && timeArrayL.length > 0) {
      const mdVSWaveFrame = presetEquationRunner.runWaveFrameEquations(
        this.index,
        globalVars
      );

      const maxSamples = 512;
      if (Object.prototype.hasOwnProperty.call(mdVSWaveFrame, "samples")) {
        this.samples = mdVSWaveFrame.samples;
      } else {
        this.samples = maxSamples;
      }

      if (this.samples > maxSamples) {
        this.samples = maxSamples;
      }
      this.samples = Math.floor(this.samples);

      const baseVals = presetEquationRunner.preset.waves[this.index].baseVals;

      const sep = Math.floor(mdVSWaveFrame.sep);
      const scaling = mdVSWaveFrame.scaling;
      const spectrum = mdVSWaveFrame.spectrum;
      const smoothing = mdVSWaveFrame.smoothing;
      const usedots = baseVals.usedots;
      const additive = baseVals.additive !== 0;

      const frameR = mdVSWaveFrame.r;
      const frameG = mdVSWaveFrame.g;
      const frameB = mdVSWaveFrame.b;
      const frameA = mdVSWaveFrame.a;

      const waveScale = presetEquationRunner.preset.baseVals.wave_scale;

      this.samples -= sep;

      if (this.samples >= 2 || (usedots !== 0 && this.samples >= 1)) {
        const useSpectrum = spectrum !== 0;
        const scale = (useSpectrum ? 0.15 : 0.004) * scaling * waveScale;
        const pointsLeft = useSpectrum ? freqArrayL : timeArrayL;
        const pointsRight = useSpectrum ? freqArrayR : timeArrayR;

        const j0 = useSpectrum
          ? 0
          : Math.floor((maxSamples - this.samples) / 2 - sep / 2);
        const j1 = useSpectrum
          ? 0
          : Math.floor((maxSamples - this.samples) / 2 + sep / 2);
        const t = useSpectrum ? (maxSamples - sep) / this.samples : 1;
        const mix1 = (smoothing * 0.98) ** 0.5;
        const mix2 = 1 - mix1;

        // Milkdrop smooths waveform forward, backward and then scales
        this.pointsData[0][0] = pointsLeft[j0];
        this.pointsData[1][0] = pointsRight[j1];
        for (let j = 1; j < this.samples; j++) {
          const left = pointsLeft[Math.floor(j * t + j0)];
          const right = pointsRight[Math.floor(j * t + j1)];
          this.pointsData[0][j] =
            left * mix2 + this.pointsData[0][j - 1] * mix1;
          this.pointsData[1][j] =
            right * mix2 + this.pointsData[1][j - 1] * mix1;
        }
        for (let j = this.samples - 2; j >= 0; j--) {
          this.pointsData[0][j] =
            this.pointsData[0][j] * mix2 + this.pointsData[0][j + 1] * mix1;
          this.pointsData[1][j] =
            this.pointsData[1][j] * mix2 + this.pointsData[1][j + 1] * mix1;
        }
        for (let j = 0; j < this.samples; j++) {
          this.pointsData[0][j] *= scale;
          this.pointsData[1][j] *= scale;
        }

        const varPool =
          presetEquationRunner.preset.globalPools[
            `wavePerFrame${this.index}`
          ];
        for (let j = 0; j < this.samples; j++) {
          const value1 = this.pointsData[0][j];
          const value2 = this.pointsData[1][j];

          varPool.sample.value = j / (this.samples - 1);
          varPool.value1.value = value1;
          varPool.value2.value = value2;
          varPool.x.value = 0.5 + value1;
          varPool.y.value = 0.5 + value2;
          varPool.r.value = frameR;
          varPool.g.value = frameG;
          varPool.b.value = frameB;
          varPool.a.value = frameA;

          if (waveEqs.point_eqs) {
            presetEquationRunner.preset.waves[this.index].point_eqs();
          }

          const x = (varPool.x.value * 2 - 1) * this.invAspectx;
          const y = (varPool.y.value * -2 + 1) * this.invAspecty;
          const r = varPool.r.value;
          const g = varPool.g.value;
          const b = varPool.b.value;
          const a = varPool.a.value;

          this.positions[j * 3 + 0] = x;
          this.positions[j * 3 + 1] = y;
          this.positions[j * 3 + 2] = 0;

          this.colors[j * 4 + 0] = r;
          this.colors[j * 4 + 1] = g;
          this.colors[j * 4 + 2] = b;
          this.colors[j * 4 + 3] = scaleOpacity(
            a * alphaMult,
            this.motionScale,
            additive
          );
        }

        mdVSWaveFrame.usedots = usedots;
        mdVSWaveFrame.thick = baseVals.thick;
        mdVSWaveFrame.additive = baseVals.additive;

        this.mdVSWaveFrame = mdVSWaveFrame;

        if (usedots === 0) {
          WaveUtils.smoothWaveAndColor(
            this.positions,
            this.colors,
            this.smoothedPositions,
            this.smoothedColors,
            this.samples
          );
        }

        return true;
      }
    }

    return false;
  }

  drawCustomWaveform(
    blendProgress,
    timeArrayL,
    timeArrayR,
    freqArrayL,
    freqArrayR,
    globalVars,
    presetEquationRunner,
    waveEqs
  ) {
    if (
      waveEqs &&
      this.generateWaveform(
        timeArrayL,
        timeArrayR,
        freqArrayL,
        freqArrayR,
        globalVars,
        presetEquationRunner,
        waveEqs,
        blendProgress
      )
    ) {
      const gl = this.gl;
      const waveUseDots = this.mdVSWaveFrame.usedots !== 0;
      const waveThick = this.mdVSWaveFrame.thick !== 0;
      const waveAdditive = this.mdVSWaveFrame.additive !== 0;
      const width = this.lineWidth;

      let positions;
      let colors;
      let numVerts;
      if (!waveUseDots) {
        positions = this.smoothedPositions;
        colors = this.smoothedColors;
        numVerts = this.samples * 2 - 1;
      } else {
        positions = this.positions;
        colors = this.colors;
        numVerts = this.samples;
      }

      this.tools.feedbackClamp.beforeDraw(waveAdditive);
      if (waveAdditive) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      } else {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, this.positionVertexBuf);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVertexBuf);
      gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

      // A thick line is drawn four times: in place and shifted by one line width right, up
      // and both. Thick dots are larger points instead.
      const copies = waveThick && !waveUseDots ? 4 : 1;
      const shiftX = (2 * width) / this.texsizeX;
      const shiftY = (2 * width) / this.texsizeY;

      if (!waveUseDots && width > 1) {
        const wideLines = this.tools.wideLines;
        wideLines.begin(
          this.positionVertexBuf,
          this.colorVertexBuf,
          null,
          1,
          this.texsizeX,
          this.texsizeY,
          width
        );
        for (let i = 0; i < copies; i++) {
          wideLines.draw(
            numVerts - 1,
            i % 2 === 1 ? shiftX : 0,
            i >= 2 ? shiftY : 0
          );
        }
        wideLines.end();
        return;
      }

      gl.useProgram(this.shaderProgram);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.positionVertexBuf);
      gl.vertexAttribPointer(this.aPosLocation, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(this.aPosLocation);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVertexBuf);
      gl.vertexAttribPointer(this.aColorLocation, 4, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(this.aColorLocation);

      if (waveUseDots) {
        // MilkDrop's own tiers (one pixel more from 1024 pixels of width on, one more when
        // thick), times the line width of this feedback size.
        const dotSize =
          (waveThick ? 2 : 1) + (this.texsizeX >= 1024 ? 1 : 0);
        gl.uniform1f(this.sizeLoc, dotSize * width);
      } else {
        gl.uniform1f(this.sizeLoc, 1);
      }

      const drawMode = waveUseDots ? gl.POINTS : gl.LINE_STRIP;
      for (let i = 0; i < copies; i++) {
        gl.uniform2f(
          this.thickOffsetLoc,
          i % 2 === 1 ? shiftX : 0,
          i >= 2 ? shiftY : 0
        );
        gl.drawArrays(drawMode, 0, numVerts);
      }
    }
  }
}