import Utils from "../utils";

export default class BlendPattern {
  /**
   * @param {{ random: () => number }} rng
   * @param {object} opts
   */
  constructor(rng, opts) {
    this.rng = rng;
    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;

    this.vertInfoA = null;
    this.vertInfoC = null;
    this.apply(this.generate());
  }

  /** Installs a pattern made by generate(). */
  apply(pattern) {
    this.vertInfoA = pattern.vertInfoA;
    this.vertInfoC = pattern.vertInfoC;
  }

  static resizeMatrixValues(oldMat, oldWidth, oldHeight, newWidth, newHeight) {
    const newMat = new Float32Array((newWidth + 1) * (newHeight + 1));
    let nVert = 0;
    for (let j = 0; j < newHeight + 1; j++) {
      for (let i = 0; i < newWidth + 1; i++) {
        let x = i / newHeight;
        let y = j / newWidth;

        x *= oldWidth + 1;
        y *= oldHeight + 1;
        x = Utils.clamp(x, 0, oldWidth - 1);
        y = Utils.clamp(y, 0, oldHeight - 1);
        const nx = Math.floor(x);
        const ny = Math.floor(y);
        const dx = x - nx;
        const dy = y - ny;
        const val00 = oldMat[ny * (oldWidth + 1) + nx];
        const val01 = oldMat[ny * (oldWidth + 1) + (nx + 1)];
        const val10 = oldMat[(ny + 1) * (oldWidth + 1) + nx];
        const val11 = oldMat[(ny + 1) * (oldWidth + 1) + (nx + 1)];
        newMat[nVert] =
          val00 * (1 - dx) * (1 - dy) +
          val01 * dx * (1 - dy) +
          val10 * (1 - dx) * dy +
          val11 * dx * dy;

        nVert += 1;
      }
    }

    return newMat;
  }

  updateGlobals(opts) {
    const oldMeshWidth = this.mesh_width;
    const oldMeshHeight = this.mesh_height;

    this.mesh_width = opts.mesh_width;
    this.mesh_height = opts.mesh_height;
    this.aspectx = opts.aspectx;
    this.aspecty = opts.aspecty;

    if (
      this.mesh_width !== oldMeshWidth ||
      this.mesh_height !== oldMeshHeight
    ) {
      this.vertInfoA = BlendPattern.resizeMatrixValues(
        this.vertInfoA,
        oldMeshWidth,
        oldMeshHeight,
        this.mesh_width,
        this.mesh_height
      );
      this.vertInfoC = BlendPattern.resizeMatrixValues(
        this.vertInfoC,
        oldMeshWidth,
        oldMeshHeight,
        this.mesh_width,
        this.mesh_height
      );
    }
  }

  genPlasma(vertInfoC, x0, x1, y0, y1, dt) {
    const midx = Math.floor((x0 + x1) / 2);
    const midy = Math.floor((y0 + y1) / 2);
    let t00 = vertInfoC[y0 * (this.mesh_width + 1) + x0];
    let t01 = vertInfoC[y0 * (this.mesh_width + 1) + x1];
    let t10 = vertInfoC[y1 * (this.mesh_width + 1) + x0];
    let t11 = vertInfoC[y1 * (this.mesh_width + 1) + x1];

    if (y1 - y0 >= 2) {
      if (x0 === 0) {
        vertInfoC[midy * (this.mesh_width + 1) + x0] =
          0.5 * (t00 + t10) + (this.rng.random() * 2 - 1) * dt * this.aspecty;
      }
      vertInfoC[midy * (this.mesh_width + 1) + x1] =
        0.5 * (t01 + t11) + (this.rng.random() * 2 - 1) * dt * this.aspecty;
    }
    if (x1 - x0 >= 2) {
      if (y0 === 0) {
        vertInfoC[y0 * (this.mesh_width + 1) + midx] =
          0.5 * (t00 + t01) + (this.rng.random() * 2 - 1) * dt * this.aspectx;
      }
      vertInfoC[y1 * (this.mesh_width + 1) + midx] =
        0.5 * (t10 + t11) + (this.rng.random() * 2 - 1) * dt * this.aspectx;
    }

    if (y1 - y0 >= 2 && x1 - x0 >= 2) {
      t00 = vertInfoC[midy * (this.mesh_width + 1) + x0];
      t01 = vertInfoC[midy * (this.mesh_width + 1) + x1];
      t10 = vertInfoC[y0 * (this.mesh_width + 1) + midx];
      t11 = vertInfoC[y1 * (this.mesh_width + 1) + midx];
      vertInfoC[midy * (this.mesh_width + 1) + midx] =
        0.25 * (t10 + t11 + t00 + t01) + (this.rng.random() * 2 - 1) * dt;

      this.genPlasma(vertInfoC, x0, midx, y0, midy, dt * 0.5);
      this.genPlasma(vertInfoC, midx, x1, y0, midy, dt * 0.5);
      this.genPlasma(vertInfoC, x0, midx, midy, y1, dt * 0.5);
      this.genPlasma(vertInfoC, midx, x1, midy, y1, dt * 0.5);
    }
  }

  /**
   * Makes a new random blend pattern without touching the one in use, so that a preset which
   * fails to load does not disturb a blend that is still running.
   * @returns {{ vertInfoA: Float32Array, vertInfoC: Float32Array }}
   */
  generate() {
    const vertCount = (this.mesh_width + 1) * (this.mesh_height + 1);
    const vertInfoA = new Float32Array(vertCount);
    const vertInfoC = new Float32Array(vertCount);

    const mixType = 1 + Math.floor(this.rng.random() * 3);
    if (mixType === 0) {
      // not currently used
      let nVert = 0;
      for (let y = 0; y <= this.mesh_height; y++) {
        for (let x = 0; x <= this.mesh_width; x++) {
          vertInfoA[nVert] = 1;
          vertInfoC[nVert] = 0;
          nVert += 1;
        }
      }
    } else if (mixType === 1) {
      const ang = this.rng.random() * 6.28;
      const vx = Math.cos(ang);
      const vy = Math.sin(ang);
      const band = 0.1 + 0.2 * this.rng.random();
      const invBand = 1.0 / band;

      let nVert = 0;
      for (let y = 0; y <= this.mesh_height; y++) {
        const fy = (y / this.mesh_height) * this.aspecty;
        for (let x = 0; x <= this.mesh_width; x++) {
          const fx = (x / this.mesh_width) * this.aspectx;

          let t = (fx - 0.5) * vx + (fy - 0.5) * vy + 0.5;
          t = (t - 0.5) / Math.sqrt(2) + 0.5;

          vertInfoA[nVert] = invBand * (1 + band);
          vertInfoC[nVert] = -invBand + invBand * t;
          nVert += 1;
        }
      }
    } else if (mixType === 2) {
      const band = 0.12 + 0.13 * this.rng.random();
      const invBand = 1.0 / band;

      vertInfoC[0] = this.rng.random();
      vertInfoC[this.mesh_width] = this.rng.random();
      vertInfoC[this.mesh_height * (this.mesh_width + 1)] = this.rng.random();
      vertInfoC[
        this.mesh_height * (this.mesh_width + 1) + this.mesh_width
      ] = this.rng.random();
      this.genPlasma(vertInfoC, 0, this.mesh_width, 0, this.mesh_height, 0.25);

      let minc = vertInfoC[0];
      let maxc = vertInfoC[0];

      let nVert = 0;
      for (let y = 0; y <= this.mesh_height; y++) {
        for (let x = 0; x <= this.mesh_width; x++) {
          if (minc > vertInfoC[nVert]) {
            minc = vertInfoC[nVert];
          }
          if (maxc < vertInfoC[nVert]) {
            maxc = vertInfoC[nVert];
          }
          nVert += 1;
        }
      }

      const mult = 1.0 / (maxc - minc);
      nVert = 0;
      for (let y = 0; y <= this.mesh_height; y++) {
        for (let x = 0; x <= this.mesh_width; x++) {
          const t = (vertInfoC[nVert] - minc) * mult;
          vertInfoA[nVert] = invBand * (1 + band);
          vertInfoC[nVert] = -invBand + invBand * t;
          nVert += 1;
        }
      }
    } else if (mixType === 3) {
      const band = 0.02 + 0.14 * this.rng.random() + 0.34 * this.rng.random();
      const invBand = 1.0 / band;
      const dir = Math.floor(this.rng.random() * 2) * 2 - 1;

      let nVert = 0;
      for (let y = 0; y <= this.mesh_height; y++) {
        const dy = (y / this.mesh_height - 0.5) * this.aspecty;
        for (let x = 0; x <= this.mesh_width; x++) {
          const dx = (x / this.mesh_width - 0.5) * this.aspectx;
          let t = Math.sqrt(dx * dx + dy * dy) * 1.41421;
          if (dir === -1) {
            t = 1 - t;
          }

          vertInfoA[nVert] = invBand * (1 + band);
          vertInfoC[nVert] = -invBand + invBand * t;
          nVert += 1;
        }
      }
    }

    return { vertInfoA, vertInfoC };
  }
}
