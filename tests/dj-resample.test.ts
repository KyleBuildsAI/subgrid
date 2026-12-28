import { describe, expect, it } from 'vitest';
import { DjCore, type Stereo } from '../src/dj/dj-core';
import { Resampler } from '../src/dj/resample';

const RATE = 48000;

function tone(frequency: number) {
  return Float32Array.from({ length: RATE * 3 }, (_, index) => Math.sin(2 * Math.PI * frequency * index / RATE));
}

function residual(frequency: number, speed: number, pass: boolean) {
  const data = tone(frequency);
  const reader = new Resampler();
  let power = 0;
  const count = Math.min(RATE / 2, Math.floor((data.length - 1024) / Math.abs(speed)));
  for (let index = 0; index < count; index++) {
    const position = (speed > 0 ? 512 : data.length - 512) + speed * index;
    reader.read(data, data, position, speed);
    const expected = pass ? Math.sin(2 * Math.PI * frequency * position / RATE) : 0;
    power += (reader.left - expected) ** 2;
  }
  return 10 * Math.log10(2 * power / count);
}

describe('band-limited record', () => {
  it('passes whole samples unchanged at normal speed and extends both ends', () => {
    const reader = new Resampler();
    const data = tone(1000);
    reader.read(data, data, 72, 1);
    expect(reader.left).toBe(data[72]);
    const flat = new Float32Array(5).fill(0.4);
    for (const position of [-120, 0.2, 4.98, 500]) {
      reader.read(flat, flat, position, 4);
      expect(reader.right).toBeCloseTo(0.4, 4);
    }
  });

  it('does not switch filters abruptly as a turn passes through normal speed', () => {
    const data = tone(22000);
    const reader = new Resampler();
    reader.read(data, data, 606, 1 + 1e-8);
    expect(reader.left).toBeCloseTo(data[606], 4);
  });

  it.each([3, -3, 4])('rejects 10 kHz at speed %s', speed => {
    expect(residual(10000, speed, false)).toBeLessThan(-50);
  });

  it.each([6, -8, 12, -16])('keeps fast flicks band limited in both directions at %s times speed', speed => {
    expect(residual(33000 / Math.abs(speed), speed, false)).toBeLessThan(-45);
    expect(residual(650, speed, true)).toBeLessThan(-60);
  });

  it('holds the stop band below -70 dB and the 1 kHz error below -80 dB', () => {
    expect(residual(8300, 3.01, false)).toBeLessThan(-70);
    expect(residual(1000, 1.02, true)).toBeLessThan(-80);
  });

  it('renders one second of two stereo decks at double speed in under 150 ms', () => {
    const core = new DjCore(RATE);
    const output = (): Stereo => [new Float32Array(128), new Float32Array(128)];
    const first = output();
    const second = output();
    for (const deck of Object.values(core.decks)) {
      deck.load(tone(440), tone(1000), null);
      deck.setTempoRange(1);
      deck.setTempo(1);
      deck.play();
    }
    for (let block = 0; block < 80; block++) core.render(first, second, 128);
    // Time on the processor, not on the clock: a busy computer must not fail this.
    const start = process.threadCpuUsage();
    for (let frame = 0; frame < RATE; frame += 128) core.render(first, second, 128);
    const used = process.threadCpuUsage(start);
    const elapsed = (used.user + used.system) / 1000;
    console.info(`Two stereo decks at speed 2, one second: ${elapsed.toFixed(1)} ms`);
    expect(core.decks.a.state.speed).toBe(2);
    expect(Math.max(...first[0])).toBeGreaterThan(0.9);
    expect(Math.max(...second[1])).toBeGreaterThan(0.9);
    expect(elapsed).toBeLessThan(150);
  });
});
