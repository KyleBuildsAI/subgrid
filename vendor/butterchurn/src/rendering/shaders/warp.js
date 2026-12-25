import ShaderUtils from "./shaderUtils";
import { findTexsizeUniforms } from "./samplerNames";
import { cancelProgram, finishProgram, startProgram } from "./program";

export default class WarpShader {
  constructor(gl, noise, image, opts = {}) {
    this.gl = gl;
    this.noise = noise;
    this.image = image;

    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

    this.buildPositions();

    this.indexBuf = gl.createBuffer();
    this.positionVertexBuf = this.gl.createBuffer();
    this.warpUvVertexBuf = this.gl.createBuffer();
    this.warpColorVertexBuf = this.gl.createBuffer();

    this.floatPrecision = ShaderUtils.getFragmentFloatPrecision(this.gl);
    this.shaderProgram = null;
    this.adopt(this.build("", new Map()));

    this.mainSampler = this.gl.createSampler();
    this.mainSamplerFW = this.gl.createSampler();
    this.mainSamplerFC = this.gl.createSampler();
    this.mainSamplerPW = this.gl.createSampler();
    this.mainSamplerPC = this.gl.createSampler();

    gl.samplerParameteri(
      this.mainSampler,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_T, gl.REPEAT);

    gl.samplerParameteri(
      this.mainSamplerFW,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.samplerParameteri(this.mainSamplerFW, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.mainSamplerFW, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.samplerParameteri(this.mainSamplerFW, gl.TEXTURE_WRAP_T, gl.REPEAT);

    gl.samplerParameteri(
      this.mainSamplerFC,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.samplerParameteri(this.mainSamplerFC, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(
      this.mainSamplerFC,
      gl.TEXTURE_WRAP_S,
      gl.CLAMP_TO_EDGE
    );
    gl.samplerParameteri(
      this.mainSamplerFC,
      gl.TEXTURE_WRAP_T,
      gl.CLAMP_TO_EDGE
    );

    gl.samplerParameteri(
      this.mainSamplerPW,
      gl.TEXTURE_MIN_FILTER,
      gl.NEAREST_MIPMAP_NEAREST
    );
    gl.samplerParameteri(this.mainSamplerPW, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.samplerParameteri(this.mainSamplerPW, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.samplerParameteri(this.mainSamplerPW, gl.TEXTURE_WRAP_T, gl.REPEAT);

    gl.samplerParameteri(
      this.mainSamplerPC,
      gl.TEXTURE_MIN_FILTER,
      gl.NEAREST_MIPMAP_NEAREST
    );
    gl.samplerParameteri(this.mainSamplerPC, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.samplerParameteri(
      this.mainSamplerPC,
      gl.TEXTURE_WRAP_S,
      gl.CLAMP_TO_EDGE
    );
    gl.samplerParameteri(
      this.mainSamplerPC,
      gl.TEXTURE_WRAP_T,
      gl.CLAMP_TO_EDGE
    );
  }

  // based on https://github.com/mrdoob/three.js/blob/master/src/geometries/PlaneGeometry.js
  buildPositions() {
    const width = 2;
    const height = 2;

    const widthHalf = width / 2;
    const heightHalf = height / 2;

    const gridX = this.mesh_width;
    const gridY = this.mesh_height;

    const gridX1 = gridX + 1;
    const gridY1 = gridY + 1;

    const segmentWidth = width / gridX;
    const segmentHeight = height / gridY;

    const vertices = [];
    for (let iy = 0; iy < gridY1; iy++) {
      const y = iy * segmentHeight - heightHalf;
      for (let ix = 0; ix < gridX1; ix++) {
        const x = ix * segmentWidth - widthHalf;
        vertices.push(x, -y, 0);
      }
    }

    const indices = [];
    for (let iy = 0; iy < gridY; iy++) {
      for (let ix = 0; ix < gridX; ix++) {
        const a = ix + gridX1 * iy;
        const b = ix + gridX1 * (iy + 1);
        const c = ix + 1 + gridX1 * (iy + 1);
        const d = ix + 1 + gridX1 * iy;

        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }

    this.vertices = new Float32Array(vertices);
    this.indices = new Uint32Array(indices);
  }

  updateGlobals(opts) {
    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;
    this.invAspectx = 1.0 / this.aspectx;
    this.invAspecty = 1.0 / this.aspecty;

    this.buildPositions();
  }

  /**
   * Compiles the warp shader of a preset without touching the program in use and without
   * waiting for the driver.
   * @param {string} shaderText The preset's shader, or "" for the default one.
   * @param {Map<string, string>} randomPicks Shared by the shaders of one preset.
   * @returns {object} What finish() or cancel() take; its "pending" field goes to programReady().
   */
  start(shaderText, randomPicks) {
    const built = {};
    let fragShaderText;
    let fragShaderHeaderText;
    if (shaderText.length === 0) {
      fragShaderText = "ret = texture(sampler_main, uv).rgb * decay;";
      fragShaderHeaderText = "";
    } else {
      const shaderParts = ShaderUtils.getShaderParts(shaderText);
      fragShaderHeaderText = shaderParts[0];
      fragShaderText = shaderParts[1];
    }

    fragShaderText = fragShaderText.replace(/texture2D/g, "texture");
    fragShaderText = fragShaderText.replace(/texture3D/g, "texture");

    built.userTextures = this.image.createBindings(
      ShaderUtils.getUserSamplers(fragShaderHeaderText).map(
        ({ sampler }) => sampler
      ),
      randomPicks
    );
    built.texsizeUniforms = findTexsizeUniforms(
      fragShaderHeaderText
    ).map((texsizeName) =>
      this.image.createTexsizeBinding(texsizeName, built.userTextures)
    );

    const vertexSource = `
      #version 300 es
      precision ${this.floatPrecision} float;
      const vec2 halfmad = vec2(0.5);
      in vec2 aPos;
      in vec2 aWarpUv;
      in vec4 aWarpColor;
      out vec2 uv;
      out vec2 uv_orig;
      out vec4 vColor;
      void main(void) {
        gl_Position = vec4(aPos, 0.0, 1.0);
        uv_orig = aPos * halfmad + halfmad;
        uv = aWarpUv;
        vColor = aWarpColor;
      }
      `.trim();
    const fragmentSource = `
      #version 300 es
      precision ${this.floatPrecision} float;
      precision highp int;
      precision highp sampler2D;
      precision highp sampler3D;

      in vec2 uv;
      in vec2 uv_orig;
      in vec4 vColor;
      out vec4 fragColor;
      uniform sampler2D sampler_main;
      uniform sampler2D sampler_fw_main;
      uniform sampler2D sampler_fc_main;
      uniform sampler2D sampler_pw_main;
      uniform sampler2D sampler_pc_main;
      uniform sampler2D sampler_blur1;
      uniform sampler2D sampler_blur2;
      uniform sampler2D sampler_blur3;
      uniform sampler2D sampler_noise_lq;
      uniform sampler2D sampler_noise_lq_lite;
      uniform sampler2D sampler_noise_mq;
      uniform sampler2D sampler_noise_hq;
      uniform sampler2D sampler_pw_noise_lq;
      uniform sampler3D sampler_noisevol_lq;
      uniform sampler3D sampler_noisevol_hq;
      uniform float time;
      uniform float decay;
      uniform vec2 resolution;
      uniform vec4 aspect;
      uniform vec4 texsize;
      uniform vec4 texsize_noise_lq;
      uniform vec4 texsize_noise_mq;
      uniform vec4 texsize_noise_hq;
      uniform vec4 texsize_noise_lq_lite;
      uniform vec4 texsize_noisevol_lq;
      uniform vec4 texsize_noisevol_hq;

      uniform float bass;
      uniform float mid;
      uniform float treb;
      uniform float vol;
      uniform float bass_att;
      uniform float mid_att;
      uniform float treb_att;
      uniform float vol_att;

      uniform float frame;
      uniform float fps;

      uniform vec4 _qa;
      uniform vec4 _qb;
      uniform vec4 _qc;
      uniform vec4 _qd;
      uniform vec4 _qe;
      uniform vec4 _qf;
      uniform vec4 _qg;
      uniform vec4 _qh;

      #define q1 _qa.x
      #define q2 _qa.y
      #define q3 _qa.z
      #define q4 _qa.w
      #define q5 _qb.x
      #define q6 _qb.y
      #define q7 _qb.z
      #define q8 _qb.w
      #define q9 _qc.x
      #define q10 _qc.y
      #define q11 _qc.z
      #define q12 _qc.w
      #define q13 _qd.x
      #define q14 _qd.y
      #define q15 _qd.z
      #define q16 _qd.w
      #define q17 _qe.x
      #define q18 _qe.y
      #define q19 _qe.z
      #define q20 _qe.w
      #define q21 _qf.x
      #define q22 _qf.y
      #define q23 _qf.z
      #define q24 _qf.w
      #define q25 _qg.x
      #define q26 _qg.y
      #define q27 _qg.z
      #define q28 _qg.w
      #define q29 _qh.x
      #define q30 _qh.y
      #define q31 _qh.z
      #define q32 _qh.w

      uniform vec4 slow_roam_cos;
      uniform vec4 roam_cos;
      uniform vec4 slow_roam_sin;
      uniform vec4 roam_sin;

      uniform float blur1_min;
      uniform float blur1_max;
      uniform float blur2_min;
      uniform float blur2_max;
      uniform float blur3_min;
      uniform float blur3_max;

      uniform float scale1;
      uniform float scale2;
      uniform float scale3;
      uniform float bias1;
      uniform float bias2;
      uniform float bias3;

      uniform vec4 rand_frame;
      uniform vec4 rand_preset;

      float PI = ${Math.PI};

      ${fragShaderHeaderText}

      void main(void) {
        vec3 ret;
        float rad = length(uv_orig - 0.5);
        float ang = atan(uv_orig.x - 0.5, uv_orig.y - 0.5);

        ${fragShaderText}

        // An 8-bit feedback image clips what a preset writes; a floating-point one must be told.
        fragColor = vec4(clamp(ret, 0.0, 1.0), 1.0) * vColor;
      }
      `.trim();
    built.pending = startProgram(
      this.gl,
      "warp shader",
      vertexSource,
      fragmentSource
    );
    return built;
  }

  /** Abandons a shader made by start() that will not be finished. */
  cancel(built) {
    cancelProgram(this.gl, built.pending);
  }

  /**
   * Checks a shader made by start() and looks up its variables. Waits for the driver unless
   * programReady() said the program is done.
   * @returns {object} What adopt() installs. Throws an Error with the info log on failure.
   */
  finish(built) {
    const pending = built.pending;
    delete built.pending;
    built.shaderProgram = finishProgram(this.gl, pending);

    built.positionLocation = this.gl.getAttribLocation(
      built.shaderProgram,
      "aPos"
    );
    built.warpUvLocation = this.gl.getAttribLocation(
      built.shaderProgram,
      "aWarpUv"
    );
    built.warpColorLocation = this.gl.getAttribLocation(
      built.shaderProgram,
      "aWarpColor"
    );
    built.textureLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_main"
    );
    built.textureFWLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_fw_main"
    );
    built.textureFCLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_fc_main"
    );
    built.texturePWLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_pw_main"
    );
    built.texturePCLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_pc_main"
    );
    built.blurTexture1Loc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_blur1"
    );
    built.blurTexture2Loc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_blur2"
    );
    built.blurTexture3Loc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_blur3"
    );
    built.noiseLQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noise_lq"
    );
    built.noiseMQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noise_mq"
    );
    built.noiseHQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noise_hq"
    );
    built.noiseLQLiteLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noise_lq_lite"
    );
    built.noisePointLQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_pw_noise_lq"
    );
    built.noiseVolLQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noisevol_lq"
    );
    built.noiseVolHQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "sampler_noisevol_hq"
    );
    built.decayLoc = this.gl.getUniformLocation(built.shaderProgram, "decay");
    built.texsizeLoc = this.gl.getUniformLocation(built.shaderProgram, "texsize");
    built.texsizeNoiseLQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noise_lq"
    );
    built.texsizeNoiseMQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noise_mq"
    );
    built.texsizeNoiseHQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noise_hq"
    );
    built.texsizeNoiseLQLiteLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noise_lq_lite"
    );
    built.texsizeNoiseVolLQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noisevol_lq"
    );
    built.texsizeNoiseVolHQLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "texsize_noisevol_hq"
    );
    built.resolutionLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "resolution"
    );
    built.aspectLoc = this.gl.getUniformLocation(built.shaderProgram, "aspect");
    built.bassLoc = this.gl.getUniformLocation(built.shaderProgram, "bass");
    built.midLoc = this.gl.getUniformLocation(built.shaderProgram, "mid");
    built.trebLoc = this.gl.getUniformLocation(built.shaderProgram, "treb");
    built.volLoc = this.gl.getUniformLocation(built.shaderProgram, "vol");
    built.bassAttLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "bass_att"
    );
    built.midAttLoc = this.gl.getUniformLocation(built.shaderProgram, "mid_att");
    built.trebAttLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "treb_att"
    );
    built.volAttLoc = this.gl.getUniformLocation(built.shaderProgram, "vol_att");
    built.timeLoc = this.gl.getUniformLocation(built.shaderProgram, "time");
    built.frameLoc = this.gl.getUniformLocation(built.shaderProgram, "frame");
    built.fpsLoc = this.gl.getUniformLocation(built.shaderProgram, "fps");
    built.blur1MinLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur1_min"
    );
    built.blur1MaxLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur1_max"
    );
    built.blur2MinLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur2_min"
    );
    built.blur2MaxLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur2_max"
    );
    built.blur3MinLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur3_min"
    );
    built.blur3MaxLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "blur3_max"
    );
    built.scale1Loc = this.gl.getUniformLocation(built.shaderProgram, "scale1");
    built.scale2Loc = this.gl.getUniformLocation(built.shaderProgram, "scale2");
    built.scale3Loc = this.gl.getUniformLocation(built.shaderProgram, "scale3");
    built.bias1Loc = this.gl.getUniformLocation(built.shaderProgram, "bias1");
    built.bias2Loc = this.gl.getUniformLocation(built.shaderProgram, "bias2");
    built.bias3Loc = this.gl.getUniformLocation(built.shaderProgram, "bias3");
    built.randPresetLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "rand_preset"
    );
    built.randFrameLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "rand_frame"
    );

    built.qaLoc = this.gl.getUniformLocation(built.shaderProgram, "_qa");
    built.qbLoc = this.gl.getUniformLocation(built.shaderProgram, "_qb");
    built.qcLoc = this.gl.getUniformLocation(built.shaderProgram, "_qc");
    built.qdLoc = this.gl.getUniformLocation(built.shaderProgram, "_qd");
    built.qeLoc = this.gl.getUniformLocation(built.shaderProgram, "_qe");
    built.qfLoc = this.gl.getUniformLocation(built.shaderProgram, "_qf");
    built.qgLoc = this.gl.getUniformLocation(built.shaderProgram, "_qg");
    built.qhLoc = this.gl.getUniformLocation(built.shaderProgram, "_qh");

    built.slowRoamCosLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "slow_roam_cos"
    );
    built.roamCosLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "roam_cos"
    );
    built.slowRoamSinLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "slow_roam_sin"
    );
    built.roamSinLoc = this.gl.getUniformLocation(
      built.shaderProgram,
      "roam_sin"
    );

    for (let i = 0; i < built.userTextures.length; i++) {
      const userTexture = built.userTextures[i];
      userTexture.textureLoc = this.gl.getUniformLocation(
        built.shaderProgram,
        `sampler_${userTexture.sampler}`
      );
    }
    for (let i = 0; i < built.texsizeUniforms.length; i++) {
      const texsizeUniform = built.texsizeUniforms[i];
      texsizeUniform.loc = this.gl.getUniformLocation(
        built.shaderProgram,
        `texsize_${texsizeUniform.name}`
      );
    }

    return built;
  }

  /** start() and finish() in one go, waiting for the driver. */
  build(shaderText, randomPicks) {
    return this.finish(this.start(shaderText, randomPicks));
  }

  /** Installs a shader made by build() or finish() and deletes the program it replaces. */
  adopt(built) {
    if (this.shaderProgram) {
      this.gl.deleteProgram(this.shaderProgram);
    }
    Object.assign(this, built);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.shaderProgram);
    gl.deleteBuffer(this.indexBuf);
    gl.deleteBuffer(this.positionVertexBuf);
    gl.deleteBuffer(this.warpUvVertexBuf);
    gl.deleteBuffer(this.warpColorVertexBuf);
    gl.deleteSampler(this.mainSampler);
    gl.deleteSampler(this.mainSamplerFW);
    gl.deleteSampler(this.mainSamplerFC);
    gl.deleteSampler(this.mainSamplerPW);
    gl.deleteSampler(this.mainSamplerPC);
  }


  bindBlurVals(blurMins, blurMaxs) {
    const blurMin1 = blurMins[0];
    const blurMin2 = blurMins[1];
    const blurMin3 = blurMins[2];
    const blurMax1 = blurMaxs[0];
    const blurMax2 = blurMaxs[1];
    const blurMax3 = blurMaxs[2];

    const scale1 = blurMax1 - blurMin1;
    const bias1 = blurMin1;

    const scale2 = blurMax2 - blurMin2;
    const bias2 = blurMin2;

    const scale3 = blurMax3 - blurMin3;
    const bias3 = blurMin3;

    this.gl.uniform1f(this.blur1MinLoc, blurMin1);
    this.gl.uniform1f(this.blur1MaxLoc, blurMax1);
    this.gl.uniform1f(this.blur2MinLoc, blurMin2);
    this.gl.uniform1f(this.blur2MaxLoc, blurMax2);
    this.gl.uniform1f(this.blur3MinLoc, blurMin3);
    this.gl.uniform1f(this.blur3MaxLoc, blurMax3);
    this.gl.uniform1f(this.scale1Loc, scale1);
    this.gl.uniform1f(this.scale2Loc, scale2);
    this.gl.uniform1f(this.scale3Loc, scale3);
    this.gl.uniform1f(this.bias1Loc, bias1);
    this.gl.uniform1f(this.bias2Loc, bias2);
    this.gl.uniform1f(this.bias3Loc, bias3);
  }

  renderQuadTexture(
    blending,
    texture,
    blurTexture1,
    blurTexture2,
    blurTexture3,
    blurMins,
    blurMaxs,
    mdVSFrame,
    mdVSQs,
    warpUVs,
    warpColor,
    randFrame
  ) {
    this.gl.useProgram(this.shaderProgram);

    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    this.gl.bufferData(
      this.gl.ELEMENT_ARRAY_BUFFER,
      this.indices,
      this.gl.STATIC_DRAW
    );

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.positionVertexBuf);
    this.gl.bufferData(
      this.gl.ARRAY_BUFFER,
      this.vertices,
      this.gl.STATIC_DRAW
    );

    this.gl.vertexAttribPointer(
      this.positionLocation,
      3,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.positionLocation);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.warpUvVertexBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, warpUVs, this.gl.STATIC_DRAW);

    this.gl.vertexAttribPointer(
      this.warpUvLocation,
      2,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.warpUvLocation);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.warpColorVertexBuf);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, warpColor, this.gl.STATIC_DRAW);

    this.gl.vertexAttribPointer(
      this.warpColorLocation,
      4,
      this.gl.FLOAT,
      false,
      0,
      0
    );
    this.gl.enableVertexAttribArray(this.warpColorLocation);

    const wrapping =
      mdVSFrame.wrap !== 0 ? this.gl.REPEAT : this.gl.CLAMP_TO_EDGE;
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

    this.gl.activeTexture(this.gl.TEXTURE0);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.bindSampler(0, this.mainSampler);
    this.gl.uniform1i(this.textureLoc, 0);

    this.gl.activeTexture(this.gl.TEXTURE1);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.bindSampler(1, this.mainSamplerFW);
    this.gl.uniform1i(this.textureFWLoc, 1);

    this.gl.activeTexture(this.gl.TEXTURE2);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.bindSampler(2, this.mainSamplerFC);
    this.gl.uniform1i(this.textureFCLoc, 2);

    this.gl.activeTexture(this.gl.TEXTURE3);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.bindSampler(3, this.mainSamplerPW);
    this.gl.uniform1i(this.texturePWLoc, 3);

    this.gl.activeTexture(this.gl.TEXTURE4);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.bindSampler(4, this.mainSamplerPC);
    this.gl.uniform1i(this.texturePCLoc, 4);

    this.gl.activeTexture(this.gl.TEXTURE5);
    this.gl.bindTexture(this.gl.TEXTURE_2D, blurTexture1);
    this.gl.uniform1i(this.blurTexture1Loc, 5);

    this.gl.activeTexture(this.gl.TEXTURE6);
    this.gl.bindTexture(this.gl.TEXTURE_2D, blurTexture2);
    this.gl.uniform1i(this.blurTexture2Loc, 6);

    this.gl.activeTexture(this.gl.TEXTURE7);
    this.gl.bindTexture(this.gl.TEXTURE_2D, blurTexture3);
    this.gl.uniform1i(this.blurTexture3Loc, 7);

    this.gl.activeTexture(this.gl.TEXTURE8);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.noise.noiseTexLQ);
    this.gl.uniform1i(this.noiseLQLoc, 8);

    this.gl.activeTexture(this.gl.TEXTURE9);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.noise.noiseTexMQ);
    this.gl.uniform1i(this.noiseMQLoc, 9);

    this.gl.activeTexture(this.gl.TEXTURE10);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.noise.noiseTexHQ);
    this.gl.uniform1i(this.noiseHQLoc, 10);

    this.gl.activeTexture(this.gl.TEXTURE11);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.noise.noiseTexLQLite);
    this.gl.uniform1i(this.noiseLQLiteLoc, 11);

    this.gl.activeTexture(this.gl.TEXTURE12);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.noise.noiseTexLQ);
    this.gl.bindSampler(12, this.noise.noiseTexPointLQ);
    this.gl.uniform1i(this.noisePointLQLoc, 12);

    this.gl.activeTexture(this.gl.TEXTURE13);
    this.gl.bindTexture(this.gl.TEXTURE_3D, this.noise.noiseTexVolLQ);
    this.gl.uniform1i(this.noiseVolLQLoc, 13);

    this.gl.activeTexture(this.gl.TEXTURE14);
    this.gl.bindTexture(this.gl.TEXTURE_3D, this.noise.noiseTexVolHQ);
    this.gl.uniform1i(this.noiseVolHQLoc, 14);

    for (let i = 0; i < this.userTextures.length; i++) {
      const userTexture = this.userTextures[i];
      this.image.refreshBinding(userTexture);
      this.gl.activeTexture(this.gl.TEXTURE15 + i);
      this.gl.bindTexture(this.gl.TEXTURE_2D, userTexture.entry.texture);
      this.gl.bindSampler(15 + i, userTexture.samplerObject);
      this.gl.uniform1i(userTexture.textureLoc, 15 + i);
    }
    for (let i = 0; i < this.texsizeUniforms.length; i++) {
      const texsizeUniform = this.texsizeUniforms[i];
      const size = this.image.texsizeEntry(texsizeUniform);
      this.gl.uniform4f(
        texsizeUniform.loc,
        size.width,
        size.height,
        1.0 / size.width,
        1.0 / size.height
      );
    }

    this.gl.uniform1f(this.decayLoc, mdVSFrame.decay);
    this.gl.uniform2fv(this.resolutionLoc, [this.texsizeX, this.texsizeY]);
    this.gl.uniform4fv(this.aspectLoc, [
      this.aspectx,
      this.aspecty,
      this.invAspectx,
      this.invAspecty,
    ]);
    this.gl.uniform4fv(this.texsizeLoc, [
      this.texsizeX,
      this.texsizeY,
      1.0 / this.texsizeX,
      1.0 / this.texsizeY,
    ]);
    this.gl.uniform4fv(this.texsizeNoiseLQLoc, [256, 256, 1 / 256, 1 / 256]);
    this.gl.uniform4fv(this.texsizeNoiseMQLoc, [256, 256, 1 / 256, 1 / 256]);
    this.gl.uniform4fv(this.texsizeNoiseHQLoc, [256, 256, 1 / 256, 1 / 256]);
    this.gl.uniform4fv(this.texsizeNoiseLQLiteLoc, [32, 32, 1 / 32, 1 / 32]);
    this.gl.uniform4fv(this.texsizeNoiseVolLQLoc, [32, 32, 1 / 32, 1 / 32]);
    this.gl.uniform4fv(this.texsizeNoiseVolHQLoc, [32, 32, 1 / 32, 1 / 32]);

    this.gl.uniform1f(this.bassLoc, mdVSFrame.bass);
    this.gl.uniform1f(this.midLoc, mdVSFrame.mid);
    this.gl.uniform1f(this.trebLoc, mdVSFrame.treb);
    this.gl.uniform1f(
      this.volLoc,
      (mdVSFrame.bass + mdVSFrame.mid + mdVSFrame.treb) / 3
    );
    this.gl.uniform1f(this.bassAttLoc, mdVSFrame.bass_att);
    this.gl.uniform1f(this.midAttLoc, mdVSFrame.mid_att);
    this.gl.uniform1f(this.trebAttLoc, mdVSFrame.treb_att);
    this.gl.uniform1f(
      this.volAttLoc,
      (mdVSFrame.bass_att + mdVSFrame.mid_att + mdVSFrame.treb_att) / 3
    );
    this.gl.uniform1f(this.timeLoc, mdVSFrame.time);
    this.gl.uniform1f(this.frameLoc, mdVSFrame.frame);
    this.gl.uniform1f(this.fpsLoc, mdVSFrame.fps);
    this.gl.uniform4fv(this.randPresetLoc, mdVSFrame.rand_preset);
    this.gl.uniform4fv(this.randFrameLoc, randFrame);

    this.gl.uniform4fv(
      this.qaLoc,
      new Float32Array([
        mdVSQs.q1 || 0,
        mdVSQs.q2 || 0,
        mdVSQs.q3 || 0,
        mdVSQs.q4 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qbLoc,
      new Float32Array([
        mdVSQs.q5 || 0,
        mdVSQs.q6 || 0,
        mdVSQs.q7 || 0,
        mdVSQs.q8 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qcLoc,
      new Float32Array([
        mdVSQs.q9 || 0,
        mdVSQs.q10 || 0,
        mdVSQs.q11 || 0,
        mdVSQs.q12 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qdLoc,
      new Float32Array([
        mdVSQs.q13 || 0,
        mdVSQs.q14 || 0,
        mdVSQs.q15 || 0,
        mdVSQs.q16 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qeLoc,
      new Float32Array([
        mdVSQs.q17 || 0,
        mdVSQs.q18 || 0,
        mdVSQs.q19 || 0,
        mdVSQs.q20 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qfLoc,
      new Float32Array([
        mdVSQs.q21 || 0,
        mdVSQs.q22 || 0,
        mdVSQs.q23 || 0,
        mdVSQs.q24 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qgLoc,
      new Float32Array([
        mdVSQs.q25 || 0,
        mdVSQs.q26 || 0,
        mdVSQs.q27 || 0,
        mdVSQs.q28 || 0,
      ])
    );
    this.gl.uniform4fv(
      this.qhLoc,
      new Float32Array([
        mdVSQs.q29 || 0,
        mdVSQs.q30 || 0,
        mdVSQs.q31 || 0,
        mdVSQs.q32 || 0,
      ])
    );
    this.gl.uniform4fv(this.slowRoamCosLoc, [
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 0.005),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 0.008),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 0.013),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 0.022),
    ]);
    this.gl.uniform4fv(this.roamCosLoc, [
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 0.3),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 1.3),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 5.0),
      0.5 + 0.5 * Math.cos(mdVSFrame.time * 20.0),
    ]);
    this.gl.uniform4fv(this.slowRoamSinLoc, [
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 0.005),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 0.008),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 0.013),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 0.022),
    ]);
    this.gl.uniform4fv(this.roamSinLoc, [
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 0.3),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 1.3),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 5.0),
      0.5 + 0.5 * Math.sin(mdVSFrame.time * 20.0),
    ]);

    this.bindBlurVals(blurMins, blurMaxs);

    if (blending) {
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    } else {
      this.gl.disable(this.gl.BLEND);
    }

    this.gl.drawElements(
      this.gl.TRIANGLES,
      this.indices.length,
      this.gl.UNSIGNED_INT,
      0
    );

    if (!blending) {
      this.gl.enable(this.gl.BLEND);
    }
  }
}
