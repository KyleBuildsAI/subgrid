import { describe, expect, it } from 'vitest';
import { devicePixelSize, FrameCap, LIT_LEVEL, litShare, cueLook, ease, flashAt, idleDeck, motionBetween, progressAt, selection, slamAmount, StageTicket, WarmClock } from '../src/app/stage-logic';
import { CUT, TRANSITION_STYLES, type Transition } from '../src/app/visual';
import { transitionShader } from '../src/app/transition-shaders';
import { MAX_TAP_DELAY_SECONDS, tapDelaySeconds, type TapTiming } from '../src/milk/pcm-tap';

/** Animation-frame timestamps of a display in milliseconds, with the jitter real timestamps have. */
function frameTimes(hz: number, seconds: number, jitterMs = 0): number[] {
  const times: number[] = [];
  const count = Math.round(hz * seconds);
  for (let i = 0; i <= count; i++) times.push(1000 + (i * 1000) / hz + (jitterMs ? Math.sin(i * 12.9898) * jitterMs : 0));
  return times;
}

function presented(cap: FrameCap, times: number[]): number[] {
  return times.filter((time) => cap.allows(time));
}

describe('FrameCap', () => {
  it('presents every frame when the cap follows the display', () => {
    const cap = new FrameCap();
    expect(cap.value).toBe(0);
    expect(presented(cap, frameTimes(240, 2)).length).toBe(481);
  });

  it.each([
    [240, 120, 2],
    [240, 60, 4],
    [120, 60, 2],
  ])('on a %i Hz display a cap of %i presents every %ith frame, evenly', (hz, limit, every) => {
    const cap = new FrameCap();
    cap.set(limit as 120 | 60);
    const passed = frameTimes(hz, 2).map((time) => cap.allows(time));
    for (let i = 0; i < passed.length; i++) expect(passed[i]).toBe(i % every === 0);
  });

  it.each([
    [240, 120],
    [240, 60],
    [144, 120],
    [144, 60],
    [100, 60],
  ])('holds the cap with jittered timestamps (%i Hz display, cap %i)', (hz, limit) => {
    const cap = new FrameCap();
    cap.set(limit as 120 | 60);
    const frames = presented(cap, frameTimes(hz, 10, 0.2)).length;
    expect(frames).toBeGreaterThanOrEqual(limit * 10 - 1);
    expect(frames).toBeLessThanOrEqual(limit * 10 + 2);
  });

  it('never presents more frames than the display has', () => {
    for (const [hz, frames] of [
      [60, 301],
      [100, 501],
    ]) {
      const cap = new FrameCap();
      cap.set(120);
      expect(presented(cap, frameTimes(hz, 5)).length).toBe(frames);
    }
  });

  it('takes a new cap from the next frame on and can be lifted again', () => {
    const cap = new FrameCap();
    const times = frameTimes(240, 3);
    const second = (from: number) => times.filter((time) => time >= 1000 + from * 1000 && time < 2000 + from * 1000);
    expect(presented(cap, second(0)).length).toBe(240);
    cap.set(60);
    expect(cap.value).toBe(60);
    expect(presented(cap, second(1)).length).toBe(60);
    cap.set(0);
    expect(presented(cap, second(2)).length).toBe(240);
  });

  it('does not catch up after a stall', () => {
    const cap = new FrameCap();
    cap.set(60);
    expect(cap.allows(0)).toBe(true);
    expect(cap.allows(5000)).toBe(true);
    expect(cap.allows(5004.2)).toBe(false);
    expect(cap.allows(5008.3)).toBe(false);
    expect(cap.allows(5016.7)).toBe(true);
  });
});

describe('stage requests', () => {
  it('leaves the visible slot alone and delays allocation of the second deck', () => {
    expect(idleDeck(undefined)).toBe(0);
    expect(idleDeck(0)).toBe(1);
    expect(idleDeck(1)).toBe(0);
    expect(idleDeck(undefined, 0)).toBe(1);
    expect(idleDeck(undefined, 1)).toBe(0);
    expect(idleDeck(1, 0)).toBe(0);
    expect(idleDeck(0, 1)).toBe(1);
  });

  it('settles a cancelled ticket once even when compilation finishes late', async () => {
    const ticket = new StageTicket<true>();
    ticket.resolve(false);
    ticket.resolve(true);
    ticket.reject(new Error('late'));
    expect(await ticket.result).toBe(false);
  });
});

describe('transition time', () => {
  it.each([60, 144, 240])('finishes on the first frame at the deadline at %i Hz', (hz) => {
    const start = 1234.25;
    const mix = selection(1);
    for (const style of TRANSITION_STYLES) {
      let previous = 0;
      for (let i = 0; i <= hz; i++) {
        const p = progressAt(start, start + i * 1000 / hz, mix);
        expect(p).toBeCloseTo(i / hz, 10);
        const value = ease(style, p);
        expect(value).toBeGreaterThanOrEqual(previous);
        expect(value).toBeLessThanOrEqual(1);
        previous = value;
      }
      expect(ease(style, 0)).toBe(0);
      expect(previous).toBe(1);
    }
    const short = selection(0.45);
    const frames = Math.ceil(hz * short.seconds);
    expect(progressAt(start, start + (frames - 1) * 1000 / hz, short)).toBeLessThan(1);
    expect(progressAt(start, start + frames * 1000 / hz, short)).toBe(1);
    expect(progressAt(start, start + 2000, mix)).toBe(1);
    expect(progressAt(start, start, CUT)).toBe(1);
  });

  it('gives the rhythmic effects a faster attack', () => {
    for (const style of ['slam', 'shock', 'slice', 'whip'] as const) expect(ease(style, 0.25)).toBeGreaterThan(0.5);
    for (const style of ['zoom', 'swirl', 'melt', 'luma'] as const) {
      expect(ease(style, 0.25)).toBeLessThan(0.25);
      expect(ease(style, 0.75)).toBeGreaterThan(0.75);
    }
  });

  it('accelerates into the slam, flashes once and settles exactly', () => {
    const slam: Transition = { ...selection(1), style: 'slam', landing: 0.25 };
    expect(slamAmount(0, 0.25)).toBe(0);
    expect(slamAmount(0.125, 0.25)).toBe(0.25);
    expect(flashAt(0.24999, slam)).toBe(0);
    expect(slamAmount(0.25, 0.25)).toBe(1);
    expect(flashAt(0.25, slam)).toBe(0.5);
    expect(flashAt(0.295, slam)).toBeCloseTo(0.125);
    expect(flashAt(0.34, slam)).toBe(0);
    expect(slamAmount(0.625, 0.25)).toBeLessThan(0.05);
    expect(slamAmount(1, 0.25)).toBe(0);
    expect(slamAmount(1, 1)).toBe(0);
    expect(slamAmount(0, 0)).toBe(1);
  });
});

describe('hidden deck', () => {
  it.each([60, 144, 240])('runs at 60 Hz behind a %i Hz display, then stops', (hz) => {
    const clock = new WarmClock();
    let frames = 0;
    let quick = 0;
    const samples: number[] = [];
    for (const now of frameTimes(hz, 4)) {
      if (!clock.due(now)) continue;
      frames++;
      clock.advance(now);
      if (!quick && clock.quick) quick = now;
      if (clock.sample()) samples.push(now);
    }
    expect(frames).toBe(151);
    expect(quick).toBe(1250);
    expect(samples).toEqual([2000, 2250, 2500, 2750, 3000, 3250, 3500]);
    expect(clock.done).toBe(true);
  });

  it('does not count a stall as a quarter second of simulation', () => {
    const clock = new WarmClock();
    clock.advance(0);
    clock.advance(5000);
    expect(clock.quick).toBe(false);
    expect(clock.sample()).toBe(false);
  });

  it('ignores alpha and scores only persistent white, including between kicks', () => {
    const dark = Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 0);
    const light = Uint8Array.of(255, 255, 255, 255, 255, 255, 255, 255);
    expect(cueLook([dark, dark, light, light])).toEqual({ lit: 1, white: 0.5, motion: 0.5 });
    expect(cueLook([dark, dark])).toEqual({ lit: 0.5, white: 0.5, motion: 0 });
    expect(cueLook([Uint8Array.of(255, 255, 239, 0)]).white).toBe(0);
    expect(motionBetween(dark, Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255))).toBe(0);
    expect(motionBetween(Uint8Array.of(0, 0, 0, 0), Uint8Array.of(255, 0, 0, 0))).toBeCloseTo(1 / 3);
    expect(cueLook([])).toEqual({ lit: 0, white: 0, motion: 0 });
  });
});

describe('mix programs', () => {
  it.each(TRANSITION_STYLES)('includes the shared endpoint path in %s', (style) => {
    const shader = transitionShader(style);
    expect(shader.startsWith('#version 300 es')).toBe(true);
    expect(shader.match(/void main\(/g)).toHaveLength(1);
    expect(shader).toContain('colour = endpoint(pictureA, uv)');
    expect(shader).toContain('colour = endpoint(pictureB, uv)');
    expect(shader).not.toContain('undefined');
  });
});

describe('devicePixelSize', () => {
  it('uses the device-pixel box the browser reports', () => {
    const entry = { devicePixelContentBoxSize: [{ inlineSize: 3840, blockSize: 2160 }], contentRect: { width: 1706.67, height: 960 } };
    expect(devicePixelSize(entry, 2.25)).toEqual({ width: 3840, height: 2160 });
  });

  it('falls back to the CSS box times the device pixel ratio', () => {
    expect(devicePixelSize({ contentRect: { width: 1706.67, height: 960 } }, 2.25)).toEqual({ width: 3840, height: 2160 });
    expect(devicePixelSize({ contentRect: { width: 1280, height: 720 } }, 1)).toEqual({ width: 1280, height: 720 });
  });

  it('never returns an empty size or trusts a broken ratio', () => {
    expect(devicePixelSize({ contentRect: { width: 0, height: 0 } }, 2)).toEqual({ width: 1, height: 1 });
    expect(devicePixelSize({ contentRect: { width: 800, height: 600 } }, Number.NaN)).toEqual({ width: 800, height: 600 });
    expect(devicePixelSize({ contentRect: { width: 800, height: 600 } }, 0)).toEqual({ width: 800, height: 600 });
  });
});

describe('litShare', () => {
  const pixel = (r: number, g: number, b: number) => [r, g, b, 255];

  it('is 0 for a black picture and for the stage background', () => {
    expect(litShare(new Uint8ClampedArray(64 * 36 * 4))).toBe(0);
    expect(litShare(Array.from({ length: 100 }, () => pixel(3, 4, 2)).flat())).toBe(0);
    expect(litShare([])).toBe(0);
  });

  it('counts a pixel as lit when any channel is above the level', () => {
    const picture = [pixel(0, 0, 0), pixel(LIT_LEVEL, LIT_LEVEL, LIT_LEVEL), pixel(LIT_LEVEL + 1, 0, 0), pixel(0, 0, 255)].flat();
    expect(litShare(picture)).toBe(0.5);
  });

  it('ignores the alpha channel', () => {
    expect(litShare([0, 0, 0, 255, 0, 0, 0, 255])).toBe(0);
  });
});

describe('tapDelaySeconds', () => {
  const timing: TapTiming = { outputLatency: 0.04, baseLatency: 0.01, graphLatency: 0.006, avOffset: 0, engineLatency: 0 };

  it('is the way to the speakers when the engine adds nothing', () => {
    expect(tapDelaySeconds(timing)).toBeCloseTo(0.056, 6);
  });

  it('is shortened by the latency of the engine, which differs per motion mode', () => {
    expect(tapDelaySeconds({ ...timing, engineLatency: 1 / 60 })).toBeCloseTo(0.056 - 1 / 60, 6);
  });

  it('adds the sync offset in both directions', () => {
    expect(tapDelaySeconds({ ...timing, avOffset: 0.2 })).toBeCloseTo(0.256, 6);
    expect(tapDelaySeconds({ ...timing, avOffset: -0.03 })).toBeCloseTo(0.026, 6);
  });

  it('is never negative and never longer than the delay line', () => {
    expect(tapDelaySeconds({ ...timing, avOffset: -0.1 })).toBe(0);
    expect(tapDelaySeconds({ ...timing, outputLatency: 0.005, baseLatency: 0.003, engineLatency: 1 / 60 })).toBe(0);
    expect(tapDelaySeconds({ ...timing, outputLatency: 5 })).toBe(MAX_TAP_DELAY_SECONDS);
  });

  it('treats a latency the browser does not report as zero', () => {
    expect(tapDelaySeconds({ ...timing, outputLatency: Number.NaN })).toBeCloseTo(0.016, 6);
    expect(tapDelaySeconds({ ...timing, baseLatency: undefined as unknown as number })).toBeCloseTo(0.046, 6);
  });
});
