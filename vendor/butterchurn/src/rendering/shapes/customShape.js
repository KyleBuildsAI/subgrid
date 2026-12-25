import Utils from "../../utils";
import ShaderUtils from "../shaders/shaderUtils";
import { buildProgram } from "../shaders/program";
import { scaleOpacity } from "../motionScale";

export default class CustomShape {
  /**
   * @param {number} index Which of the preset's four custom shapes this draws.
   * @param {WebGL2RenderingContext} gl
   * @param {object} opts Sizes and kept upstream behaviours, see Renderer.getParams().
   * @param {{ feedbackClamp: object, wideLines: object }} tools Shared by everything that draws
   *   into the feedback image.
   */
  constructor(index, gl, opts, tools) {
    this.index = index;
    this.gl = gl;
    this.tools = tools;
    this.motionScale = 1;
    // Upstream never moves the four draws of a thick outline apart.
    this.spreadOutline = !opts.defects.shapeOutline;

    const maxSides = 101;
    this.positions = new Float32Array((maxSides + 2) * 3);
    this.colors = new Float32Array((maxSides + 2) * 4);
    this.uvs = new Float32Array((maxSides + 2) * 2);
    this.borderPositions = new Float32Array((maxSides + 1) * 3);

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
    this.uvVertexBuf = this.gl.createBuffer();
    this.borderPositionVertexBuf = this.gl.createBuffer();

    this.floatPrecision = ShaderUtils.getFragmentFloatPrecision(this.gl);
    this.createShader();
    this.createBorderShader();

    this.mainSampler = this.gl.createSampler();

    gl.samplerParameteri(
      this.mainSampler,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_T, gl.REPEAT);
  }

  dispose() {
    this.gl.deleteProgram(this.shaderProgram);
    this.gl.deleteProgram(this.borderShaderProgram);
    this.gl.deleteBuffer(this.positionVertexBuf);
    this.gl.deleteBuffer(this.colorVertexBuf);
    this.gl.deleteBuffer(this.uvVertexBuf);
    this.gl.deleteBuffer(this.borderPositionVertexBuf);
    this.gl.deleteSampler(this.mainSampler);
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
      in vec3 aPos;
      in vec4 aColor;
      in vec2 aUv;
      out vec4 vColor;
      out vec2 vUv;
      void main(void) {
        vColor = aColor;
        vUv = aUv;
        gl_Position = vec4(aPos, 1.0);
      }
      `.trim();
    const fragmentSource = `
      #version 300 es
      precision ${this.floatPrecision} float;
      precision highp int;
      precision highp sampler2D;
      uniform sampler2D uTexture;
      uniform float uTextured;
      in vec4 vColor;
      in vec2 vUv;
      out vec4 fragColor;
      void main(void) {
        if (uTextured != 0.0) {
          fragColor = clamp(texture(uTexture, vUv) * vColor, 0.0, 1.0);
        } else {
          fragColor = clamp(vColor, 0.0, 1.0);
        }
      }
      `.trim();
    this.shaderProgram = buildProgram(
      this.gl,
      "custom shape",
      vertexSource,
      fragmentSource
    );

    this.aPosLocation = this.gl.getAttribLocation(this.shaderProgram, "aPos");
    this.aColorLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "aColor"
    );
    this.aUvLocation = this.gl.getAttribLocation(this.shaderProgram, "aUv");

    this.texturedLoc = this.gl.getUniformLocation(
      this.shaderProgram,
      "uTextured"
    );
    this.textureLoc = this.gl.getUniformLocation(
      this.shaderProgram,
      "uTexture"
    );
  }

  createBorderShader() {
    const vertexSource = `
      #version 300 es
      in vec3 aBorderPos;
      uniform vec2 thickOffset;
      void main(void) {
        gl_Position = vec4(aBorderPos +
                            vec3(thickOffset, 0.0), 1.0);
      }
      `.trim();
    const fragmentSource = `
      #version 300 es
      precision ${this.floatPrecision} float;
      precision highp int;
      precision highp sampler2D;
      out vec4 fragColor;
      uniform vec4 uBorderColor;
      void main(void) {
        fragColor = clamp(uBorderColor, 0.0, 1.0);
      }
      `.trim();
    this.borderShaderProgram = buildProgram(
      this.gl,
      "custom shape border",
      vertexSource,
      fragmentSource
    );

    this.aBorderPosLoc = this.gl.getAttribLocation(
      this.borderShaderProgram,
      "aBorderPos"
    );

    this.uBorderColorLoc = this.gl.getUniformLocation(
      this.borderShaderProgram,
      "uBorderColor"
    );
    this.thickOffsetLoc = this.gl.getUniformLocation(
      this.borderShaderProgram,
      "thickOffset"
    );
  }

  drawCustomShape(
    blendProgress,
    globalVars,
    presetEquationRunner,
    shapeEqs,
    prevTexture
  ) {
    if (shapeEqs.baseVals.enabled !== 0) {
      this.setupShapeBuffers(
        presetEquationRunner.preset.globalPools.perFrame.wrap.value
      );

      const baseVals =
        presetEquationRunner.preset.shapes[this.index].baseVals;
      const varPool =
        presetEquationRunner.preset.globalPools[`shapePerFrame${this.index}`];
      Utils.setWasm(varPool, globalVars, presetEquationRunner.globalKeys);

      // If we aren't setting these every instance, set them initially
      if (!presetEquationRunner.preset.shapes[this.index].frame_eqs) {
        presetEquationRunner.preset.restore_qs();
      }

      Utils.setWasm(
        varPool,
        presetEquationRunner.mdVSTShapeInits[this.index],
        presetEquationRunner.ts
      );
      presetEquationRunner.preset.save_ts();

      varPool.x.value = baseVals.x;
      varPool.y.value = baseVals.y;
      varPool.rad.value = baseVals.rad;
      varPool.ang.value = baseVals.ang;
      varPool.r.value = baseVals.r;
      varPool.g.value = baseVals.g;
      varPool.b.value = baseVals.b;
      varPool.a.value = baseVals.a;
      varPool.r2.value = baseVals.r2;
      varPool.g2.value = baseVals.g2;
      varPool.b2.value = baseVals.b2;
      varPool.a2.value = baseVals.a2;
      varPool.border_r.value = baseVals.border_r;
      varPool.border_g.value = baseVals.border_g;
      varPool.border_b.value = baseVals.border_b;
      varPool.border_a.value = baseVals.border_a;
      varPool.thickoutline.value = baseVals.thickoutline;
      varPool.textured.value = baseVals.textured;
      varPool.tex_zoom.value = baseVals.tex_zoom;
      varPool.tex_ang.value = baseVals.tex_ang;
      varPool.additive.value = baseVals.additive;
      presetEquationRunner.preset.shapes[this.index].frame_eqs_save();

      const numInst = Utils.clamp(baseVals.num_inst, 1, 1024);
      for (let j = 0; j < numInst; j++) {
        varPool.instance.value = j;

        if (presetEquationRunner.preset.shapes[this.index].frame_eqs) {
          presetEquationRunner.preset.shapes[this.index].frame_eqs_restore();
          presetEquationRunner.preset.restore_qs();
          presetEquationRunner.preset.restore_ts();
          presetEquationRunner.preset.shapes[this.index].frame_eqs();
        }

        let sides = varPool.sides.value;
        sides = Utils.clamp(sides, 3, 100);
        sides = Math.floor(sides);

        const rad = varPool.rad.value;
        const ang = varPool.ang.value;

        const x = varPool.x.value * 2 - 1;
        const y = varPool.y.value * -2 + 1;

        const r = varPool.r.value;
        const g = varPool.g.value;
        const b = varPool.b.value;
        const a = varPool.a.value;
        const r2 = varPool.r2.value;
        const g2 = varPool.g2.value;
        const b2 = varPool.b2.value;
        const a2 = varPool.a2.value;

        const additive = varPool.additive.value;
        const isAdditive = Math.abs(additive) >= 1;
        const motionScale = this.motionScale;

        const borderR = varPool.border_r.value;
        const borderG = varPool.border_g.value;
        const borderB = varPool.border_b.value;
        const borderA = varPool.border_a.value;
        this.borderColor = [
          borderR,
          borderG,
          borderB,
          scaleOpacity(borderA * blendProgress, motionScale, isAdditive),
        ];

        const thickoutline = varPool.thickoutline.value;

        const textured = varPool.textured.value;
        const texZoom = varPool.tex_zoom.value;
        const texAng = varPool.tex_ang.value;

        const hasBorder = this.borderColor[3] > 0;
        const isTextured = Math.abs(textured) >= 1;
        const isBorderThick = Math.abs(thickoutline) >= 1;

        this.positions[0] = x;
        this.positions[1] = y;
        this.positions[2] = 0;

        this.colors[0] = r;
        this.colors[1] = g;
        this.colors[2] = b;
        this.colors[3] = scaleOpacity(
          a * blendProgress,
          motionScale,
          isAdditive
        );
        const edgeAlpha = scaleOpacity(
          a2 * blendProgress,
          motionScale,
          isAdditive
        );

        if (isTextured) {
          this.uvs[0] = 0.5;
          this.uvs[1] = 0.5;
        }

        const quarterPi = Math.PI * 0.25;
        for (let k = 1; k <= sides + 1; k++) {
          const p = (k - 1) / sides;
          const pTwoPi = p * 2 * Math.PI;

          const angSum = pTwoPi + ang + quarterPi;
          this.positions[k * 3 + 0] =
            x + rad * Math.cos(angSum) * this.aspecty;
          this.positions[k * 3 + 1] = y + rad * Math.sin(angSum);
          this.positions[k * 3 + 2] = 0;

          this.colors[k * 4 + 0] = r2;
          this.colors[k * 4 + 1] = g2;
          this.colors[k * 4 + 2] = b2;
          this.colors[k * 4 + 3] = edgeAlpha;

          if (isTextured) {
            const texAngSum = pTwoPi + texAng + quarterPi;
            this.uvs[k * 2 + 0] =
              0.5 + ((0.5 * Math.cos(texAngSum)) / texZoom) * this.aspecty;
            this.uvs[k * 2 + 1] = 0.5 + (0.5 * Math.sin(texAngSum)) / texZoom;
          }

          if (hasBorder) {
            this.borderPositions[(k - 1) * 3 + 0] = this.positions[k * 3 + 0];
            this.borderPositions[(k - 1) * 3 + 1] = this.positions[k * 3 + 1];
            this.borderPositions[(k - 1) * 3 + 2] = this.positions[k * 3 + 2];
          }
        }

        this.drawCustomShapeInstance(
          prevTexture,
          sides,
          isTextured,
          hasBorder,
          isBorderThick,
          isAdditive
        );
      }
    }
  }

  setupShapeBuffers(wrap) {
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.positionVertexBuf);
    this.gl.bufferData(
      this.gl.ARRAY_BUFFER,
      this.positions,
      this.gl.DYNAMIC_DRAW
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
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this.colors, this.gl.DYNAMIC_DRAW);

    this.gl.vertexAttribPointer(
      this.aColorLocation,
      4,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.aColorLocation);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.uvVertexBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this.uvs, this.gl.DYNAMIC_DRAW);

    this.gl.vertexAttribPointer(
      this.aUvLocation,
      2,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.aUvLocation);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.borderPositionVertexBuf);
    this.gl.bufferData(
      this.gl.ARRAY_BUFFER,
      this.borderPositions,
      this.gl.DYNAMIC_DRAW
    );

    this.gl.vertexAttribPointer(
      this.aBorderPosLoc,
      3,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.aBorderPosLoc);

    const wrapping = wrap !== 0 ? this.gl.REPEAT : this.gl.CLAMP_TO_EDGE;
    this.gl.samplerParameteri(
      this.mainSampler,
      this.gl.TEXTURE_WRAP_S,
      wrapping
    );
    this.gl.samplerParameteri(
      this.mainSampler,
      this.gl.TEXTURE_WRAP_T,
      wrapping
    );
  }

  drawCustomShapeInstance(
    prevTexture,
    sides,
    isTextured,
    hasBorder,
    isBorderThick,
    isAdditive
  ) {
    // The outline is drawn with the blend mode of the fill, as MilkDrop does.
    this.tools.feedbackClamp.beforeDraw(isAdditive);

    this.gl.useProgram(this.shaderProgram);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.positionVertexBuf);
    this.gl.bufferSubData(
      this.gl.ARRAY_BUFFER,
      0,
      this.positions,
      0,
      (sides + 2) * 3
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
    this.gl.bufferSubData(
      this.gl.ARRAY_BUFFER,
      0,
      this.colors,
      0,
      (sides + 2) * 4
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

    if (isTextured) {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.uvVertexBuf);
      this.gl.bufferSubData(
        this.gl.ARRAY_BUFFER,
        0,
        this.uvs,
        0,
        (sides + 2) * 2
      );

      this.gl.vertexAttribPointer(
        this.aUvLocation,
        2,
        this.gl.FLOAT,
        false,
        0,
        0
      );
      this.gl.enableVertexAttribArray(this.aUvLocation);
    }

    this.gl.uniform1f(this.texturedLoc, isTextured ? 1 : 0);

    this.gl.activeTexture(this.gl.TEXTURE0);
    this.gl.bindTexture(this.gl.TEXTURE_2D, prevTexture);
    this.gl.bindSampler(0, this.mainSampler);
    this.gl.uniform1i(this.textureLoc, 0);

    if (isAdditive) {
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE);
    } else {
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    }

    this.gl.drawArrays(this.gl.TRIANGLE_FAN, 0, sides + 2);

    if (hasBorder) {
      this.drawOutline(sides, isBorderThick);
    }
  }

  /**
   * The outline of the instance in `borderPositions`. A thick outline is drawn four times: in
   * place and shifted by one line width right, up and both.
   */
  drawOutline(sides, thick) {
    const gl = this.gl;
    const width = this.lineWidth;
    const copies = thick ? 4 : 1;
    const shiftX = this.spreadOutline ? (2 * width) / this.texsizeX : 0;
    const shiftY = this.spreadOutline ? (2 * width) / this.texsizeY : 0;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.borderPositionVertexBuf);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      this.borderPositions,
      0,
      (sides + 1) * 3
    );

    if (width > 1) {
      const wideLines = this.tools.wideLines;
      wideLines.begin(
        this.borderPositionVertexBuf,
        null,
        this.borderColor,
        1,
        this.texsizeX,
        this.texsizeY,
        width
      );
      for (let i = 0; i < copies; i++) {
        wideLines.draw(sides, i % 2 === 1 ? shiftX : 0, i >= 2 ? shiftY : 0);
      }
      wideLines.end();
      return;
    }

    gl.useProgram(this.borderShaderProgram);
    gl.vertexAttribPointer(this.aBorderPosLoc, 3, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(this.aBorderPosLoc);
    gl.uniform4fv(this.uBorderColorLoc, this.borderColor);

    for (let i = 0; i < copies; i++) {
      gl.uniform2f(
        this.thickOffsetLoc,
        i % 2 === 1 ? shiftX : 0,
        i >= 2 ? shiftY : 0
      );
      gl.drawArrays(gl.LINE_STRIP, 0, sides + 1);
    }
  }
}