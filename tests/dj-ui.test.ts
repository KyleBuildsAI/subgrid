import { describe, expect, it } from 'vitest';
import { SECONDS_PER_TURN } from '../src/dj/dj-types';
import { angleToSeconds, turnDelta, turnPhase } from '../src/dj/ui/jog-wheel';
import { beatText, clockText, loopText, meterScale, tempoText } from '../src/dj/ui/readout';
import { effectLength } from '../src/dj/ui/mixer-panel';

describe('jog wheel', () => {
  const radians = (degrees: number) => (degrees / 180) * Math.PI;

  it('maps clockwise angles to forward track time regardless of tempo', () => {
    expect(angleToSeconds(Math.PI * 2)).toBeCloseTo(SECONDS_PER_TURN);
    expect(angleToSeconds(Math.PI / 2)).toBeCloseTo(0.45);
    expect(angleToSeconds(-Math.PI)).toBeCloseTo(-0.9);
    expect(angleToSeconds(0)).toBe(0);
  });

  it('takes the short way across both the clock seam and the atan2 seam', () => {
    expect(turnDelta(radians(359), radians(1))).toBeCloseTo(radians(2));
    expect(turnDelta(radians(1), radians(359))).toBeCloseTo(-radians(2));
    expect(turnDelta(radians(-175), radians(178))).toBeCloseTo(-radians(7));
    expect(turnDelta(radians(176), radians(-174))).toBeCloseTo(radians(10));
    expect(turnDelta(0.5, 0.6)).toBeCloseTo(0.1);
  });

  it('keeps the arc and the turn marker on the same revolution', () => {
    expect(turnPhase(0)).toBe(0);
    expect(turnPhase(SECONDS_PER_TURN * 3)).toBeCloseTo(0);
    expect(turnPhase(SECONDS_PER_TURN * 24.25)).toBeCloseTo(0.25);
    expect(turnPhase(-0.45)).toBeCloseTo(0.75);
  });
});

describe('deck readouts', () => {
  it('rounds the whole clock before splitting minutes and seconds', () => {
    expect(clockText(4.25)).toBe('00:04.3');
    expect(clockText(59.99)).toBe('01:00.0');
    expect(clockText(3600)).toBe('60:00.0');
    expect(clockText(6083.2)).toBe('101:23.2');
    expect(clockText(-0.1)).toBe('00:00.0');
    expect(clockText(NaN)).toBe('00:00.0');
  });

  it('shows the sign of the rounded percentage, including the centre click', () => {
    expect(tempoText(0.03125)).toBe('+3.13%');
    expect(tempoText(-0.06)).toBe('-6.00%');
    expect(tempoText(-0.000001)).toBe('+0.00%');
    expect(tempoText(0)).toBe('+0.00%');
    expect(tempoText(1)).toBe('+100.00%');
  });

  it('reads the channel meters in decibels, from -36 dB to full level', () => {
    expect([0, 0.001, 1, 1.4].map(meterScale)).toEqual([0, 0, 1, 1]);
    expect(meterScale(0.5) - meterScale(0.25)).toBeCloseTo(meterScale(0.25) - meterScale(0.125), 6);
    expect(meterScale(10 ** (-18 / 20))).toBeCloseTo(0.5, 6);
  });

  it('prints the loop and effect divisions as beats', () => {
    expect(beatText(1 / 32)).toBe('1/32');
    expect(beatText(3 / 4)).toBe('3/4');
    expect(beatText(1 / 2)).toBe('1/2');
    expect(beatText(8)).toBe('8');
  });

  it('shows the manual length in seconds until leaving an IN/OUT loop', () => {
    const loop = { start: 40, end: 42.25, active: true, beats: null };
    expect(loopText(loop, 4)).toBe('2.25s');
    expect(loopText({ ...loop, end: 41.125 }, 4)).toBe('1.13s');
    expect(loopText({ ...loop, active: false }, 4)).toBe('4');
    expect(loopText({ ...loop, beats: 0.25 }, 4)).toBe('1/4');
    expect(loopText(null, 16)).toBe('16');
  });

  it('halves and doubles the beat effect within its supported lengths', () => {
    expect(effectLength(0.5, 2)).toBe(1);
    expect(effectLength(1, 0.5)).toBe(0.5);
    expect(effectLength(0.125, 0.5)).toBe(0.125);
    expect(effectLength(8, 2)).toBe(8);
    expect(effectLength(0.75, 0.5)).toBe(0.5);
    expect(effectLength(0.75, 2)).toBe(2);
  });
});
