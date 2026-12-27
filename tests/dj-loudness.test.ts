import { describe, expect, it } from 'vitest';
import { songGain } from '../src/dj/loudness';

const rate = 48000;
function tone(level: number, frequency = 1000, seconds = 4) {
  return Float32Array.from({ length: rate * seconds }, (_, index) => level * Math.sin(2 * Math.PI * frequency * index / rate));
}

function decibels(gain: number) {
  return 20 * Math.log10(gain);
}

describe('Whole song loudness', () => {
  it('leaves silence and incomplete first blocks alone', () => {
    const silence = new Float32Array(rate);
    expect(songGain(silence, silence, rate)).toBe(1);
    const short = tone(0.1, 800, 0.1);
    expect(songGain(short, short, rate)).toBe(1);
  });

  it('targets -9 dB on the strongest three of ten blocks, counting both channels', () => {
    const left = tone(0.5);
    left.fill(0, 0.8 * rate, 3.6 * rate);
    const right = left.map(sample => -sample * 0.5);
    const level = Math.sqrt((0.5 ** 2 + 0.25 ** 2) / 4);
    expect(Math.abs(decibels(level * songGain(left, right, rate)) + 9)).toBeLessThan(0.1);
  });

  it('averages energies before taking the root and gives sub bass less weight', () => {
    const loud = tone(0.6);
    loud.fill(0, rate * 0.4);
    expect(Math.abs(decibels(songGain(loud, loud, rate) * 0.6 / Math.sqrt(6)) + 9)).toBeLessThan(0.1);
    const sub = tone(0.6, 40);
    expect(decibels(songGain(sub, sub, rate))).toBeGreaterThan(1);
  });

  it('limits either direction and sees a peak between decimated samples in either channel', () => {
    const quiet = tone(0.02);
    const loud = tone(1.6);
    expect(decibels(songGain(quiet, quiet, rate))).toBeCloseTo(6);
    expect(decibels(songGain(loud, loud, rate))).toBeCloseTo(-9);
    const transient = quiet.slice();
    transient[transient.length - 1] = -1;
    for (const gain of [songGain(quiet, transient, rate), songGain(transient, quiet, rate)]) {
      expect(decibels(gain)).toBeCloseTo(3);
    }
  });
});
