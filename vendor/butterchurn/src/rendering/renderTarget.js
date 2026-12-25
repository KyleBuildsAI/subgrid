/**
 * Storage for the images the engine renders into: the feedback pair, the in-between image of
 * smooth motion, the composite target used when anti-aliasing is on, and the blur chain. They
 * are all set up here so that a precision setting applies to every one of them alike.
 *
 * "rgba8" is what MilkDrop and upstream butterchurn use: 8 bits per channel, values clamped to
 * 0..1 by the target itself. "float16" stores half floats, which neither band nor stall a slow
 * fade; it does not clamp, so every shader that writes into such a target clamps its own output
 * (see FeedbackClamp for additive draws).
 */

/** @returns {boolean} Whether this context can render into targets of the given precision. */
export function supportsPrecision(gl, precision) {
  if (precision === "rgba8") {
    return true;
  }
  if (precision === "float16") {
    // Makes RGBA16F colour-renderable; linear filtering of half floats is core WebGL2.
    return gl.getExtension("EXT_color_buffer_float") !== null;
  }
  return false;
}

function allocate(gl, precision, width, height) {
  if (precision === "rgba8") {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
    return;
  }
  if (precision === "float16") {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      width,
      height,
      0,
      gl.RGBA,
      gl.HALF_FLOAT,
      null
    );
    return;
  }
  throw new Error(`Unsupported render target precision "${precision}".`);
}

/**
 * (Re)allocates `texture` at the given size, cleared to zero, with trilinear filtering and
 * clamped addressing, and attaches it to `framebuffer`.
 * @param {WebGL2RenderingContext} gl
 * @param {{ ext: object | null, max: number }} anisotropy
 * @param {WebGLFramebuffer} framebuffer
 * @param {WebGLTexture} texture
 * @param {string} precision "rgba8" or "float16"
 * @param {number} width
 * @param {number} height
 */
export function setupRenderTarget(
  gl,
  anisotropy,
  framebuffer,
  texture,
  precision,
  width,
  height
) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  allocate(gl, precision, width, height);
  gl.generateMipmap(gl.TEXTURE_2D);

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (anisotropy.ext) {
    gl.texParameterf(
      gl.TEXTURE_2D,
      anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT,
      anisotropy.max
    );
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0
  );
}

/** @returns {{ ext: object | null, max: number }} */
export function queryAnisotropy(gl) {
  const ext =
    gl.getExtension("EXT_texture_filter_anisotropic") ||
    gl.getExtension("MOZ_EXT_texture_filter_anisotropic") ||
    gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
  return {
    ext,
    max: ext ? gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1,
  };
}
