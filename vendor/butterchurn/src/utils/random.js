/**
 * Engine-local random source. Every random number the engine uses (noise textures, rand_start,
 * rand_preset, rand_frame, blend patterns, random textures and the EEL rand() function) comes
 * from one of these, never from a global, so two engines in one page do not disturb each other
 * and a seeded engine is reproducible.
 */

/** xorshift128 generator, the algorithm upstream uses for its seeded test mode. */
export class SeededRandom {
  constructor(seed = 1) {
    this.state = new Uint32Array(4);
    this.reset(seed);
  }

  reset(seed) {
    this.state[0] = seed;
    this.state[1] = seed ^ 0x9e3779b9;
    this.state[2] = seed ^ 0x6a09e667;
    this.state[3] = seed ^ 0xbb67ae85;
    for (let i = 0; i < 10; i++) {
      this.next();
    }
  }

  /** Next value in [0, 1). */
  next() {
    let t = this.state[3];
    const s = this.state[0];
    this.state[3] = this.state[2];
    this.state[2] = this.state[1];
    this.state[1] = s;

    t ^= t << 11;
    t ^= t >>> 8;
    this.state[0] = t ^ s ^ (s >>> 19);

    return (this.state[0] >>> 0) / 0x100000000;
  }
}

/**
 * @param {number | undefined} seed Integer seed for a reproducible stream; omit for Math.random.
 * @returns {{ random: () => number, reseed: (seed: number) => void, seeded: boolean }}
 */
export function createRandomSource(seed) {
  if (seed === undefined || seed === null) {
    return {
      random: () => Math.random(),
      reseed: () => {
        throw new Error("This engine was created without a seed and cannot be reseeded.");
      },
      seeded: false,
    };
  }

  const generator = new SeededRandom(seed);
  return {
    random: () => generator.next(),
    reseed: (newSeed) => generator.reset(newSeed),
    seeded: true,
  };
}
