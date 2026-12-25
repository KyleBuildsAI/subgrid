import { resolveSamplerName } from "../rendering/shaders/samplerNames";

/** The warp and composite shaders bind preset textures from this unit upwards. */
const FIRST_PRESET_TEXTURE_UNIT = 15;

/** Colour sampled for a texture name nobody registered: mid grey, opaque. */
const SUBSTITUTE_PIXEL = new Uint8Array([128, 128, 128, 255]);

/**
 * Image textures that preset shaders sample by name (`sampler_clouds`, `sampler_fc_sunrise`,
 * `sampler_rand02_smalltiled`), supplied by the host as decoded images.
 */
export default class ImageTextures {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {object} noise The engine's noise textures, reachable through prefixed sampler names.
   * @param {{ random: () => number }} rng
   * @param {{ upstreamDefects?: boolean }} opts
   */
  constructor(gl, noise, rng, opts = {}) {
    this.gl = gl;
    this.noise = noise;
    this.rng = rng;
    this.upstreamDefects = !!opts.upstreamDefects;

    this.anisoExt =
      this.gl.getExtension("EXT_texture_filter_anisotropic") ||
      this.gl.getExtension("MOZ_EXT_texture_filter_anisotropic") ||
      this.gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    this.maxAnisotropy = this.anisoExt
      ? this.gl.getParameter(this.anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)
      : 1;

    // Preset textures occupy the units after the engine's own (feedback, blur, noise).
    this.maxBindings =
      this.gl.getParameter(this.gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) -
      FIRST_PRESET_TEXTURE_UNIT;

    /** Lower-case texture name -> { name, texture, width, height, image }. */
    this.textures = new Map();
    /** Bumped whenever the set changes so shaders resolve their bindings again. */
    this.version = 0;

    this.substitute = {
      name: "",
      texture: this.createSubstituteTexture(),
      width: 1,
      height: 1,
      image: null,
    };

    // Linear filtering with repeat addressing is what the textures themselves are set to, so
    // only the other three combinations need a sampler object.
    this.samplers = {
      "linear-clamp": this.createSampler(true, false),
      "point-repeat": this.createSampler(false, true),
      "point-clamp": this.createSampler(false, false),
    };
  }

  createSubstituteTexture() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      SUBSTITUTE_PIXEL
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }

  createSampler(linear, repeat) {
    const gl = this.gl;
    const sampler = gl.createSampler();
    const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.samplerParameteri(
      sampler,
      gl.TEXTURE_MIN_FILTER,
      linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST
    );
    gl.samplerParameteri(
      sampler,
      gl.TEXTURE_MAG_FILTER,
      linear ? gl.LINEAR : gl.NEAREST
    );
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, wrap);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, wrap);
    if (linear && this.anisoExt) {
      gl.samplerParameterf(
        sampler,
        this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
        this.maxAnisotropy
      );
    }
    return sampler;
  }

  uploadTexture(image) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.anisoExt) {
      gl.texParameterf(
        gl.TEXTURE_2D,
        this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
        this.maxAnisotropy
      );
    }
    return texture;
  }

  /**
   * Replaces the whole set. A name that is already registered with the same image object keeps
   * its texture; every name that is no longer listed has its texture deleted.
   * @param {{ name: string, image: TexImageSource & { width: number, height: number } }[]} list
   */
  setTextures(list) {
    const next = new Map();
    for (let i = 0; i < list.length; i++) {
      const name = String(list[i].name).toLowerCase();
      const image = list[i].image;
      const existing = this.textures.get(name);
      // A name listed twice keeps its first image.
      if (!next.has(name)) {
        next.set(
          name,
          existing && existing.image === image
            ? existing
            : {
                name,
                texture: this.uploadTexture(image),
                width: image.width,
                height: image.height,
                image,
              }
        );
      }
    }

    this.textures.forEach((entry, name) => {
      if (next.get(name) !== entry) {
        this.gl.deleteTexture(entry.texture);
      }
    });

    this.textures = next;
    this.version += 1;
  }

  /**
   * Describes the sampler a shader declared. `picks` is shared by the shaders of one preset so
   * that the same `randNN` slot shows the same texture in its warp and composite shader.
   * @param {string} samplerName The part after `sampler_`.
   * @param {Map<string, string>} picks
   */
  createBinding(samplerName, picks) {
    const resolved = resolveSamplerName(samplerName);
    if (this.upstreamDefects) {
      // Upstream looks every name up as written and samples it linearly with repeat addressing.
      resolved.filter = "linear";
      resolved.wrap = "repeat";
      if (resolved.kind === "random") {
        resolved.kind = "image";
      }
    }
    return {
      sampler: samplerName,
      resolved,
      picks,
      version: -1,
      entry: this.substitute,
      samplerObject: null,
    };
  }

  /**
   * Bindings for all samplers of one shader.
   * @param {string[]} samplerNames
   * @param {Map<string, string>} picks
   * @throws {Error} When the shader declares more textures than the context has units for.
   */
  createBindings(samplerNames, picks) {
    if (samplerNames.length > this.maxBindings) {
      throw new Error(
        `A shader declares ${samplerNames.length} textures; this context has room for ${this.maxBindings}.`
      );
    }
    return samplerNames.map((name) => this.createBinding(name, picks));
  }

  pickRandomTexture(binding) {
    const { slot, startsWith } = binding.resolved;
    const key = `${slot}|${startsWith}`;
    const picked = binding.picks.get(key);
    if (picked !== undefined && this.textures.has(picked)) {
      return this.textures.get(picked);
    }

    const candidates = [];
    this.textures.forEach((entry, name) => {
      if (name.startsWith(startsWith)) {
        candidates.push(entry);
      }
    });
    if (candidates.length === 0) {
      return this.substitute;
    }
    const choice =
      candidates[
        Math.min(
          candidates.length - 1,
          Math.floor(this.rng.random() * candidates.length)
        )
      ];
    binding.picks.set(key, choice.name);
    return choice;
  }

  noiseEntry(name) {
    const size = name === "noise_lq_lite" ? 32 : 256;
    let texture = this.noise.noiseTexLQ;
    if (name === "noise_lq_lite") {
      texture = this.noise.noiseTexLQLite;
    } else if (name === "noise_mq") {
      texture = this.noise.noiseTexMQ;
    } else if (name === "noise_hq") {
      texture = this.noise.noiseTexHQ;
    }
    return { name, texture, width: size, height: size, image: null };
  }

  /** Brings a binding up to date with the current texture set. Cheap when nothing changed. */
  refreshBinding(binding) {
    if (binding.version === this.version) {
      return;
    }
    const resolved = binding.resolved;
    if (resolved.kind === "noise") {
      binding.entry = this.noiseEntry(resolved.name);
    } else if (resolved.kind === "random") {
      binding.entry = this.pickRandomTexture(binding);
    } else {
      binding.entry = this.textures.get(resolved.name) || this.substitute;
    }
    binding.samplerObject =
      resolved.filter === "linear" && resolved.wrap === "repeat"
        ? null
        : this.samplers[`${resolved.filter}-${resolved.wrap}`];
    binding.version = this.version;
  }

  /**
   * Describes a `texsize_<name>` uniform of a shader. It follows the sampler of the same shader
   * that uses that texture (a `randNN` name follows whatever that slot picked).
   * @param {string} texsizeName The part after `texsize_`.
   * @param {object[]} bindings The sampler bindings of the same shader.
   */
  createTexsizeBinding(texsizeName, bindings) {
    const wanted = resolveSamplerName(texsizeName);
    let binding = null;
    for (let i = 0; i < bindings.length && !binding; i++) {
      const candidate = bindings[i].resolved;
      const sameSlot =
        wanted.kind === "random" &&
        candidate.kind === "random" &&
        candidate.slot === wanted.slot;
      if (sameSlot || candidate.name === wanted.name) {
        binding = bindings[i];
      }
    }
    return { name: texsizeName, wanted, binding };
  }

  /** @returns {{ width: number, height: number }} */
  texsizeEntry(texsizeBinding) {
    if (texsizeBinding.binding) {
      this.refreshBinding(texsizeBinding.binding);
      return texsizeBinding.binding.entry;
    }
    if (texsizeBinding.wanted.kind === "noise") {
      return this.noiseEntry(texsizeBinding.wanted.name);
    }
    return this.textures.get(texsizeBinding.wanted.name) || this.substitute;
  }

  dispose() {
    const gl = this.gl;
    this.textures.forEach((entry) => gl.deleteTexture(entry.texture));
    this.textures.clear();
    gl.deleteTexture(this.substitute.texture);
    Object.keys(this.samplers).forEach((key) =>
      gl.deleteSampler(this.samplers[key])
    );
    this.version += 1;
  }
}
