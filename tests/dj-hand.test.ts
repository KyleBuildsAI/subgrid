import { describe, expect, it } from 'vitest';
import { Hand } from '../src/dj/hand';

const RATE = 48000;
const jitter = [0, 4, -3, 2, -4, 4, 0, -2, 1];

function trace(hz: number, position: (seconds: number) => number, delays: number[], block = 1) {
  const hand = new Hand(RATE);
  const interval = RATE / hz;
  const speeds = new Float64Array(RATE * 1.2);
  let next = 1;
  let last = 0;
  for (let frame = 0; frame < speeds.length; frame++) {
    if (frame % block === 0) {
      while (next <= hz && next * interval + delays[(next - 1) % delays.length] * RATE / 1000 <= frame) {
        hand.push((position(next / hz) - position((next - 1) / hz)) * RATE, interval);
        last = frame;
        next++;
      }
    }
    speeds[frame] = hand.step();
  }
  return { speeds, last };
}

describe('the hand at 48 kHz', () => {
  it.each([[60, 0.05], [125, 0.03], [1000, 0.03]])('holds a steady turn at %i Hz through jitter and block delivery', (hz, tolerance) => {
    const { speeds } = trace(hz, seconds => 1.5 * seconds, jitter, 128);
    let error = 0;
    for (let frame = RATE * 0.08; frame < RATE; frame++) {
      error = Math.max(error, Math.abs(speeds[frame] / 1.5 - 1));
    }
    expect(error).toBeLessThan(tolerance);
  });

  it('uses the arrival clock for a steady drag without pointer timestamps', () => {
    const hand = new Hand(RATE);
    let error = 0;
    for (let frame = 1; frame < RATE; frame++) {
      if (frame % 800 === 0) hand.push(1200);
      const speed = hand.step();
      if (frame > 0.08 * RATE) error = Math.max(error, Math.abs(speed - 1.5));
    }
    expect(error).toBeLessThan(0.001);
  });

  it('gets up to speed within 35 ms from the start of movement', () => {
    const { speeds } = trace(60, seconds => seconds, [0]);
    const onset = speeds.findIndex(speed => speed >= 0.63);
    expect(onset).toBeGreaterThan(0);
    expect(onset).toBeLessThanOrEqual(RATE * 0.035);
  });

  it.each([60, 125, 1000])('lands on the exact distance at %i Hz, even after 30 ms stalls', hz => {
    const { speeds, last } = trace(hz, seconds => -1.5 * seconds, [0, 30, 0, 2, 0, 0, 0], 128);
    let distance = 0;
    let maximum = 0;
    let largestStep = 0;
    for (let frame = 1; frame <= last + RATE * 0.15; frame++) {
      distance -= speeds[frame];
      maximum = Math.max(maximum, distance);
      largestStep = Math.max(largestStep, Math.abs(speeds[frame] - speeds[frame - 1]));
    }
    expect(largestStep).toBeLessThan(0.025);
    expect(maximum).toBeLessThan(1.5 * RATE * (1 + 0.02 / hz));
    expect(Math.abs(distance - 1.5 * RATE)).toBeLessThan(0.01);
    expect(speeds[last + RATE * 0.15]).toBe(0);
  });

  it('keeps fractional intervals and untimed movements, including several at once', () => {
    const hand = new Hand(RATE);
    let distance = 0;
    for (const elapsed of [240.7, 381.2, 90.3, 0, 0, 780]) {
      for (let frame = 0; frame < elapsed; frame++) distance += hand.step();
      hand.push(elapsed - 100, elapsed || undefined);
    }
    for (let frame = 0; frame < RATE * 0.15; frame++) distance += hand.step();
    expect(distance).toBeCloseTo(892.2, 5);
  });

  it('tracks the speed of a 5 Hz baby scratch with less than 36 ms delay', () => {
    const angular = 2 * Math.PI * 5;
    const { speeds } = trace(60, seconds => 0.075 * Math.sin(seconds * angular), jitter, 128);
    // Over four full cycles the projections give both the best correlation and its delay.
    let cosine = 0;
    let sine = 0;
    let energy = 0;
    for (let frame = RATE / 5; frame < RATE; frame++) {
      cosine += speeds[frame] * Math.cos(frame * angular / RATE);
      sine += speeds[frame] * Math.sin(frame * angular / RATE);
      energy += speeds[frame] ** 2;
    }
    expect(Math.hypot(cosine, sine) / Math.sqrt(energy * RATE * 0.4)).toBeGreaterThan(0.97);
    const delay = Math.atan2(sine, cosine) / angular;
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThan(0.036);
  });

  it.each([[1, 0.06], [0.5, 0.12]])('turns whole pixels of a 1000 Hz mouse into an even speed of %f', (speed, limit) => {
    // The ring of a wheel in a small window: 82 pixels from the spindle.
    const radius = 82;
    const perRadian = 1.8 / (2 * Math.PI);
    const hand = new Hand(RATE);
    let angle = 0;
    let stamp = 0;
    let energy = 0;
    let count = 0;
    for (let block = 0; block < RATE / 128; block++) {
      for (let tick = Math.ceil(block * 128 / 48); tick < (block + 1) * 128 / 48; tick++) {
        const turn = speed * tick / 1000 / perRadian;
        const next = Math.atan2(Math.round(radius * Math.sin(turn)), Math.round(radius * Math.cos(turn)));
        if (next === angle) continue;
        const delta = Math.atan2(Math.sin(next - angle), Math.cos(next - angle));
        hand.push(delta * perRadian * RATE, (tick - stamp) * 48);
        angle = next;
        stamp = tick;
      }
      for (let frame = 0; frame < 128; frame++) {
        const error = hand.step() - speed;
        if (block * 128 < RATE * 0.2) continue;
        energy += error * error;
        count++;
      }
    }
    expect(Math.sqrt(energy / count) / speed).toBeLessThan(limit);
  });
});
