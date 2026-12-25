import { describe, expect, it } from 'vitest';
import { LiveKickDetector } from '../src/audio/features';
import { meterSegments, METER_SEGMENTS } from '../src/ui/controls';
import { layerOpacity } from '../src/ui/dom';
import { FeedWatchdog, FrameMeter, RateGate } from '../src/ui/frame-pacing';
import { arcPath, KNOB_DOTS, litDots } from '../src/ui/knob';

/** Frame times of a display in milliseconds, with a little jitter like real timestamps have. */
function frameTimes(hz: number, seconds: number, jitterMs = 0): number[] {
  const times: number[] = [];
  const count = Math.round(hz * seconds);
  for (let i = 0; i <= count; i++) times.push((i * 1000) / hz + (jitterMs ? Math.sin(i * 12.9898) * jitterMs : 0));
  return times;
}

describe('RateGate', () => {
  it.each([60, 100, 120, 144, 240])('passes 60 times a second on a %i Hz display', (hz) => {
    const gate = new RateGate(60);
    const passes = frameTimes(hz, 10, 0.2).filter((t) => gate.due(t)).length;
    expect(passes).toBeGreaterThanOrEqual(599);
    expect(passes).toBeLessThanOrEqual(602);
  });

  it('passes every fourth frame at 240 Hz, evenly', () => {
    const gate = new RateGate(60);
    const passed = frameTimes(240, 1).map((t) => gate.due(t));
    for (let i = 0; i < passed.length; i++) expect(passed[i]).toBe(i % 4 === 0);
  });

  it('never passes more often than the display refreshes', () => {
    const gate = new RateGate(60);
    const passes = frameTimes(30, 10).filter((t) => gate.due(t)).length;
    expect(passes).toBe(301);
  });

  it('starts a new grid after a stall instead of catching up', () => {
    const gate = new RateGate(60);
    expect(gate.due(0)).toBe(true);
    expect(gate.due(5000)).toBe(true);
    expect(gate.due(5004)).toBe(false);
    expect(gate.due(5008)).toBe(false);
    expect(gate.due(5016.7)).toBe(true);
  });
});

describe('FrameMeter', () => {
  it('reports the display rate from frame timestamps', () => {
    const meter = new FrameMeter();
    for (const t of frameTimes(240, 3)) meter.mark(t);
    expect(meter.rollingFps()).toBeCloseTo(240, 1);
  });

  it('reports dropped frames as a lower rate and a longer 95th percentile', () => {
    const meter = new FrameMeter();
    meter.beginCapture();
    // Every third frame of a 240 Hz display is missed.
    const times = frameTimes(240, 2).filter((_, i) => i % 3 !== 2);
    for (const t of times) meter.mark(t);
    const stats = meter.endCapture();
    expect(stats.fps).toBeCloseTo(160, 0);
    expect(stats.p95Ms).toBeCloseTo(1000 / 120, 2);
    expect(stats.frames).toBe(times.length - 1);
    expect(meter.rollingFps()).toBeCloseTo(160, 0);
  });

  it('returns zeros for an empty capture', () => {
    const meter = new FrameMeter();
    meter.beginCapture();
    expect(meter.endCapture()).toEqual({ fps: 0, p95Ms: 0, frames: 0, seconds: 0 });
    expect(meter.rollingFps()).toBe(0);
  });
});

describe('FeedWatchdog', () => {
  /** Drives the watchdog by hand: `frames` are animation-frame times, the timer ticks every 8 ms. */
  function simulate(frames: number[], untilMs: number): { fedAt: number[]; watchdog: FeedWatchdog } {
    let now = 0;
    const fedAt: number[] = [];
    const watchdog = new FeedWatchdog(
      () => fedAt.push(now),
      () => now,
    );
    const events = [...frames.map((t) => ({ t, frame: true })), ...Array.from({ length: Math.floor(untilMs / 8) }, (_, i) => ({ t: (i + 1) * 8, frame: false }))].sort((a, b) => a.t - b.t);
    for (const event of events) {
      now = event.t;
      if (event.frame) watchdog.frame();
      else watchdog.tick();
    }
    return { fedAt, watchdog };
  }

  it('stays silent while animation frames arrive', () => {
    const { fedAt } = simulate(frameTimes(240, 2), 2000);
    expect(fedAt).toHaveLength(0);
  });

  it('feeds at a steady rate when the window gets one frame per second (minimised)', () => {
    const frames = [...frameTimes(240, 1), 2000, 3000, 4000];
    const { fedAt, watchdog } = simulate(frames, 4500);
    expect(watchdog.isStarved).toBe(true);
    const starved = fedAt.filter((t) => t > 1100);
    // 125 ticks a second for 3.4 s, with no pause around the lone frames.
    expect(starved.length).toBeGreaterThan(400);
    const gaps = starved.slice(1).map((t, i) => t - starved[i]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(8);
    expect(fedAt[0]).toBeGreaterThan(1050);
    expect(fedAt[0]).toBeLessThanOrEqual(1064);
  });

  it('hands the feed back once frames flow again', () => {
    const frames = [...frameTimes(240, 0.5), ...frameTimes(240, 1).map((t) => t + 2000)];
    const { fedAt, watchdog } = simulate(frames, 3000);
    expect(watchdog.isStarved).toBe(false);
    expect(fedAt.some((t) => t > 600 && t < 2000)).toBe(true);
    expect(fedAt.filter((t) => t > 2020)).toHaveLength(0);
  });
});

describe('LiveKickDetector', () => {
  const KICK_PERIOD = 60 / 174;
  const SECONDS = 20;

  /**
   * Low-band level as the feature extractor produces it: a fast attack to each kick and a slow
   * release, sampled once per frame. The closed form makes it identical at every frame rate.
   */
  function lowLevel(t: number): number {
    const sinceKick = t % KICK_PERIOD;
    const attack = 1 - Math.exp(-sinceKick * 66);
    const release = Math.exp(-Math.max(0, sinceKick - 0.03) * 7.5);
    return 0.15 + 0.7 * attack * release;
  }

  function countKicks(hz: number): { count: number; times: number[] } {
    const detector = new LiveKickDetector();
    const times: number[] = [];
    const dt = 1 / hz;
    for (let i = 1; i <= hz * SECONDS; i++) {
      const t = i * dt;
      if (detector.step(lowLevel(t), dt, t) > 0) times.push(t);
    }
    return { count: times.length, times };
  }

  const expected = Math.floor(SECONDS / KICK_PERIOD);

  it.each([60, 100, 144, 240])('finds every kick of a 174 BPM pattern at %i frames per second', (hz) => {
    const { count, times } = countKicks(hz);
    expect(Math.abs(count - expected)).toBeLessThanOrEqual(1);
    // Each detection sits just after a kick onset, never between kicks.
    for (const t of times) expect(t % KICK_PERIOD).toBeLessThan(0.05);
  });

  it('matches the original frame-counting detector at 60 frames per second', () => {
    // The detector as it was: 90 frames of history and a threshold on the per-frame rise.
    const history = new Float32Array(90);
    let cursor = 0;
    let prevLow = lowLevel(0);
    let lastKick = -1;
    const legacy: number[] = [];
    const detector = new LiveKickDetector();
    detector.step(lowLevel(0), 1 / 60, 0);
    const current: number[] = [];
    for (let i = 1; i <= 60 * SECONDS; i++) {
      const t = i / 60;
      // A little deterministic noise, so the adaptive threshold has something to reject.
      const low = lowLevel(t) + 0.02 * Math.sin(i * 7.31) * Math.sin(i * 0.37);
      const flux = Math.max(0, low - prevLow);
      prevLow = low;
      history[cursor] = flux;
      cursor = (cursor + 1) % history.length;
      let mean = 0;
      for (const v of history) mean += v;
      mean /= history.length;
      let variance = 0;
      for (const v of history) variance += (v - mean) * (v - mean);
      if (flux > 0.06 && flux > mean + 1.8 * Math.sqrt(variance / history.length) && t - lastKick > 0.13) {
        lastKick = t;
        legacy.push(t);
      }
      if (detector.step(low, 1 / 60, t) > 0) current.push(t);
    }
    expect(legacy.length).toBeGreaterThan(50);
    expect(current).toEqual(legacy);
  });

  it('stays quiet on a steady level', () => {
    const detector = new LiveKickDetector();
    let kicks = 0;
    for (let i = 1; i <= 240 * 5; i++) if (detector.step(0.6 + 0.01 * Math.sin(i / 30), 1 / 240, i / 240) > 0) kicks++;
    expect(kicks).toBe(0);
  });

  it('keeps detecting after a seek backwards', () => {
    const detector = new LiveKickDetector();
    const dt = 1 / 240;
    let late = 0;
    for (let i = 1; i <= 240 * 4; i++) detector.step(lowLevel(i * dt), dt, 600 + i * dt);
    for (let i = 1; i <= 240 * 4; i++) if (detector.step(lowLevel(i * dt), dt, 30 + i * dt) > 0) late++;
    expect(late).toBeGreaterThanOrEqual(Math.floor(4 / KICK_PERIOD) - 1);
  });
});

describe('layerOpacity', () => {
  it('follows the level but never reaches 1, which would make Chromium rebuild its layer list', () => {
    expect(layerOpacity(0)).toBe('0.00');
    expect(Number(layerOpacity(0.5))).toBeCloseTo(0.5, 1);
    expect(layerOpacity(1)).toBe('0.99');
    expect(layerOpacity(7)).toBe('0.99');
    for (let level = 0; level <= 1.0001; level += 0.001) expect(Number(layerOpacity(level))).toBeLessThan(1);
  });

  it('treats negative and broken levels as dark', () => {
    expect(layerOpacity(-0.4)).toBe('0.00');
    expect(layerOpacity(Number.NaN)).toBe('0.00');
  });
});

describe('control geometry', () => {
  it('turns a level into a number of meter segments', () => {
    expect(meterSegments(0)).toBe(0);
    expect(meterSegments(0.02)).toBe(0);
    expect(meterSegments(0.5)).toBe(9);
    expect(meterSegments(1)).toBe(METER_SEGMENTS);
    // Out-of-range and broken levels never light more than there is, or less than nothing.
    expect(meterSegments(1.7)).toBe(METER_SEGMENTS);
    expect(meterSegments(-0.3)).toBe(0);
    expect(meterSegments(Number.NaN)).toBe(0);
    for (let lit = 0; lit <= METER_SEGMENTS; lit++) expect(meterSegments(lit / METER_SEGMENTS)).toBe(lit);
  });

  it('lights the dot ring from the first dot to the value', () => {
    expect(litDots(0)).toBe(0);
    expect(litDots(0.0005)).toBe(0);
    expect(litDots(0.01)).toBe(1);
    expect(litDots(0.5)).toBe(14);
    expect(litDots(1)).toBe(KNOB_DOTS);
  });

  it('draws no arc for a zero sweep and a large-arc flag past 180 degrees', () => {
    expect(arcPath(36, 34, -135, -135)).toBe('');
    expect(arcPath(36, 34, 0, 0.005)).toBe('');
    expect(arcPath(36, 34, -135, 0)).toMatch(/A 34 34 0 0 1 36\.00 2\.00$/);
    expect(arcPath(36, 34, -135, 135)).toContain(' 0 1 1 ');
    // Bipolar arcs run from the top in either direction.
    expect(arcPath(36, 34, 0, -90)).toBe(arcPath(36, 34, -90, 0));
  });
});
