import FFT from "./fft";

/**
 * Samples are scaled to -128..128 inside the engine. MilkDrop received 8-bit audio and every
 * scope and level formula is written for that range; the values here keep their fraction.
 */
const FULL_SCALE = 128;

/** A sample in -1..1 at engine scale. Out-of-range input is clipped, NaN is silence. */
function scaleSample(sample) {
  if (Number.isNaN(sample)) {
    return 0;
  }
  return FULL_SCALE * (sample < -1 ? -1 : sample > 1 ? 1 : sample);
}

/**
 * The same sample as upstream saw it: through an AnalyserNode's unsigned bytes centred on 128,
 * shifted back to -128..127.
 */
function quantiseSample(sample) {
  if (Number.isNaN(sample)) {
    return 0;
  }
  const byte = Math.floor(FULL_SCALE * (1 + sample));
  return (byte < 0 ? 0 : byte > 255 ? 255 : byte) - FULL_SCALE;
}

/**
 * Turns the samples the host hands over on every tick into what the renderer draws from:
 * decimated wave data for the scopes and three spectra (mono, left, right).
 */
export default class AudioProcessor {
  /**
   * @param {number} sampleRate Sample rate of the audio the host feeds in, in Hz.
   * @param {boolean} eightBit Regression runs only: quantise to 8 bits as upstream does.
   */
  constructor(sampleRate, eightBit = false) {
    this.sampleRate = sampleRate;
    this.eightBit = eightBit;
    this.numSamps = 512;
    this.fftSize = this.numSamps * 2;

    this.fft = new FFT(this.fftSize, 512, true);

    // Full-length samples at engine scale, the input of the three spectra.
    this.timeArray = new Float32Array(this.fftSize);
    this.timeArrayFullL = new Float32Array(this.fftSize);
    this.timeArrayFullR = new Float32Array(this.fftSize);

    // Smoothed and undersampled from fftSize to numSamps, for the scopes.
    this.timeArrayL = new Float32Array(this.numSamps);
    this.timeArrayR = new Float32Array(this.numSamps);

    this.freqArray = new Float32Array(this.numSamps);
    this.freqArrayL = new Float32Array(this.numSamps);
    this.freqArrayR = new Float32Array(this.numSamps);
  }

  /**
   * @param {Float32Array} mono Mono mix, the newest fftSize samples in -1..1, newest last.
   * @param {Float32Array} left
   * @param {Float32Array} right
   */
  updateAudio(mono, left, right) {
    const convert = this.eightBit ? quantiseSample : scaleSample;
    const fullL = this.timeArrayFullL;
    const fullR = this.timeArrayFullR;

    for (let i = 0, j = 0, lastIdx = 0; i < this.fftSize; i++) {
      this.timeArray[i] = convert(mono[i]);
      fullL[i] = convert(left[i]);
      fullR[i] = convert(right[i]);

      // The scopes show every second sample, each averaged with the one before it.
      if (i % 2 === 0) {
        const smoothedL = 0.5 * (fullL[i] + fullL[lastIdx]);
        const smoothedR = 0.5 * (fullR[i] + fullR[lastIdx]);
        // Upstream stored the average in a signed byte, which drops its fraction.
        this.timeArrayL[j] = this.eightBit ? Math.trunc(smoothedL) : smoothedL;
        this.timeArrayR[j] = this.eightBit ? Math.trunc(smoothedR) : smoothedR;
        j += 1;
      }

      lastIdx = i;
    }

    this.fft.timeToFrequencyDomain(this.timeArray, this.freqArray);
    this.fft.timeToFrequencyDomain(fullL, this.freqArrayL);
    this.fft.timeToFrequencyDomain(fullR, this.freqArrayR);
  }
}
