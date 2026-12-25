import BlurVertical from "./blurVertical";
import BlurHorizontal from "./blurHorizontal";
import { queryAnisotropy, setupRenderTarget } from "../../renderTarget";

export default class BlurShader {
  constructor(blurLevel, blurRatios, gl, opts = {}) {
    this.blurLevel = blurLevel;
    this.blurRatios = blurRatios;
    this.gl = gl;

    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.precision = opts.precision;

    this.anisotropy = queryAnisotropy(this.gl);

    this.blurHorizontalFrameBuffer = this.gl.createFramebuffer();
    this.blurVerticalFrameBuffer = this.gl.createFramebuffer();

    this.blurHorizontalTexture = this.gl.createTexture();
    this.blurVerticalTexture = this.gl.createTexture();

    this.setupFrameBufferTextures();

    this.blurHorizontal = new BlurHorizontal(gl, this.blurLevel, opts);
    this.blurVertical = new BlurVertical(gl, this.blurLevel, opts);
  }

  dispose() {
    this.blurHorizontal.dispose();
    this.blurVertical.dispose();
    this.gl.deleteFramebuffer(this.blurHorizontalFrameBuffer);
    this.gl.deleteFramebuffer(this.blurVerticalFrameBuffer);
    this.gl.deleteTexture(this.blurHorizontalTexture);
    this.gl.deleteTexture(this.blurVerticalTexture);
  }

  updateGlobals(opts) {
    this.texsizeX = opts.texsizeX;
    this.texsizeY = opts.texsizeY;
    this.precision = opts.precision;

    this.setupFrameBufferTextures();
  }

  getTextureSize(sizeRatio) {
    let sizeX = Math.max(this.texsizeX * sizeRatio, 16);
    sizeX = Math.floor((sizeX + 3) / 16) * 16;
    let sizeY = Math.max(this.texsizeY * sizeRatio, 16);
    sizeY = Math.floor((sizeY + 3) / 4) * 4;
    return [sizeX, sizeY];
  }

  setupFrameBufferTextures() {
    const srcBlurRatios =
      this.blurLevel > 0 ? this.blurRatios[this.blurLevel - 1] : [1, 1];
    const dstBlurRatios = this.blurRatios[this.blurLevel];
    const srcTexsizeHorizontal = this.getTextureSize(srcBlurRatios[1]);
    const dstTexsizeHorizontal = this.getTextureSize(dstBlurRatios[0]);
    this.bindFrameBufferTexture(
      this.blurHorizontalFrameBuffer,
      this.blurHorizontalTexture,
      dstTexsizeHorizontal
    );

    const srcTexsizeVertical = dstTexsizeHorizontal;
    const dstTexsizeVertical = this.getTextureSize(dstBlurRatios[1]);
    this.bindFrameBufferTexture(
      this.blurVerticalFrameBuffer,
      this.blurVerticalTexture,
      dstTexsizeVertical
    );

    this.horizontalTexsizes = [srcTexsizeHorizontal, dstTexsizeHorizontal];
    this.verticalTexsizes = [srcTexsizeVertical, dstTexsizeVertical];
  }

  bindFrambufferAndSetViewport(fb, texsize) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fb);
    this.gl.viewport(0, 0, texsize[0], texsize[1]);
  }

  bindFrameBufferTexture(targetFrameBuffer, targetTexture, texsize) {
    setupRenderTarget(
      this.gl,
      this.anisotropy,
      targetFrameBuffer,
      targetTexture,
      this.precision,
      texsize[0],
      texsize[1]
    );
  }

  renderBlurTexture(prevTexture, mdVSFrame, blurMins, blurMaxs) {
    this.bindFrambufferAndSetViewport(
      this.blurHorizontalFrameBuffer,
      this.horizontalTexsizes[1]
    );
    this.blurHorizontal.renderQuadTexture(
      prevTexture,
      mdVSFrame,
      blurMins,
      blurMaxs,
      this.horizontalTexsizes[0]
    );

    this.gl.bindTexture(this.gl.TEXTURE_2D, this.blurHorizontalTexture);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);

    this.bindFrambufferAndSetViewport(
      this.blurVerticalFrameBuffer,
      this.verticalTexsizes[1]
    );
    this.blurVertical.renderQuadTexture(
      this.blurHorizontalTexture,
      mdVSFrame,
      this.verticalTexsizes[0]
    );

    this.gl.bindTexture(this.gl.TEXTURE_2D, this.blurVerticalTexture);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);
  }
}
