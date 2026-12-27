import { describe, expect, it } from 'vitest';
import { TimeStretch } from '../src/dj/time-stretch';

describe('key lock', () => {
  it.each([0.92, 1.08])('keeps the stereo sum at 440 Hz at speed %s', (speed) => {
    const rate = 44100;
    const stretch = new TimeStretch(rate);
    const left = new Float32Array(rate * 5);
    const right = new Float32Array(left.length);
    // The louder side signal would pull the seams off pitch if the channels were matched separately.
    for (let index = 0; index < left.length; index++) {
      const mid = 0.3 * Math.sin(2 * Math.PI * 440 * index / rate);
      const side = 0.6 * Math.sin(2 * Math.PI * 733 * index / rate);
      left[index] = mid + side;
      right[index] = mid - side;
    }
    let crossings = 0;
    let previous = 0;
    let energy = 0;
    let largestStep = 0;
    for (let frame = 0; frame < 4 * rate; frame++) {
      stretch.read(left, right, frame * speed, speed);
      const mid = (stretch.left + stretch.right) / 2;
      if (previous <= 0 && mid > 0) crossings++;
      largestStep = Math.max(largestStep, Math.abs(mid - previous));
      energy += mid * mid;
      previous = mid;
    }
    expect(Math.abs(crossings / 4 - 440)).toBeLessThan(2);
    expect(Math.sqrt(energy / (4 * rate))).toBeGreaterThan(0.21);
    expect(largestStep).toBeLessThan(0.022);
  });

  it('still matches pitch when the stereo sum cancels completely', () => {
    const rate = 48000;
    const stretch = new TimeStretch(rate);
    const left = Float32Array.from({ length: rate * 3 }, (_, index) => Math.sin(2 * Math.PI * 440 * index / rate));
    const right = left.map((sample) => -sample);
    let previous = 0;
    let crossings = 0;
    let largestSum = 0;
    for (let frame = 0; frame < rate * 2; frame++) {
      stretch.read(left, right, frame * 1.08, 1.08);
      largestSum = Math.max(largestSum, Math.abs(stretch.left + stretch.right));
      if (previous <= 0 && stretch.left > 0) crossings++;
      previous = stretch.left;
    }
    expect(largestSum).toBe(0);
    expect(Math.abs(crossings / 2 - 440)).toBeLessThan(2);
  });

  it.each([0.5, 0.75, 0.92, 1.08, 1.25, 1.5])('plays every click once within 15 ms of the playhead at speed %s', (speed) => {
    const rate = 48000;
    const stretch = new TimeStretch(rate);
    const input = new Float32Array(20 * rate);
    const expected: number[] = [];
    const heard: number[] = [];
    // The interval walks through the overlap, including the parts that would be skipped or repeated.
    for (let index = 3500; index < input.length - 3500; index += 11003) {
      input[index] = 1;
      expected.push(index / speed);
    }
    for (let frame = 0; frame * speed < input.length; frame++) {
      stretch.read(input, input, frame * speed, speed);
      if (stretch.left > 0.5) heard.push(frame);
    }
    expect(heard).toHaveLength(expected.length);
    for (let index = 0; index < heard.length; index++) {
      expect(Math.abs(heard[index] - expected[index]) / rate).toBeLessThan(0.015);
    }
  });

  it('follows the transport through repeated speed changes without building up error', () => {
    const rate = 48000;
    const stretch = new TimeStretch(rate);
    const input = new Float32Array(12 * rate);
    const clicks: number[] = [];
    for (let index = 5100; index < input.length - 5100; index += 9001) {
      input[index] = 1;
      clicks.push(index);
    }
    let count = 0;
    let position = 0;
    for (let frame = 0; position < input.length; frame++) {
      const speed = 1 + 0.15 * Math.sin(2 * Math.PI * frame / 16000);
      stretch.read(input, input, position, speed);
      if (stretch.left > 0.5) expect(Math.abs(position - clicks[count++]) / rate).toBeLessThan(0.015);
      position += speed;
    }
    expect(count).toBe(clicks.length);
  });

  it('extends the final sample through a transport fade even when a grain runs ahead', () => {
    const stretch = new TimeStretch(48000);
    const input = new Float32Array(8437).fill(0.8);
    let minimum = 1;
    for (let frame = 0; frame < input.length / 0.92 + 192; frame++) {
      stretch.read(input, input, frame * 0.92, 0.92);
      minimum = Math.min(minimum, stretch.left, stretch.right);
    }
    expect(minimum).toBeCloseTo(0.8);
  });

  it('drops both old windows on seek, even in an overlap near the end of a track', () => {
    const stretch = new TimeStretch(48000);
    const input = new Float32Array(2400).fill(0.5);
    for (let frame = 0; frame < 1800; frame++) stretch.read(input, input, frame * 1.08, 1.08);
    stretch.reset();
    input[302] = -1;
    stretch.read(input, input, 302, 0.92);
    expect(stretch.left).toBe(-1);
    expect(stretch.right).toBe(-1);
    stretch.reset();
    for (let frame = 0; frame < 5000; frame++) stretch.read(input, input, frame * 0.8, 0.8);
    expect(Number.isFinite(stretch.left + stretch.right)).toBe(true);
  });
});
