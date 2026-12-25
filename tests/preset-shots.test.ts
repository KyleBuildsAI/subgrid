import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

interface Plan {
  fps: number;
  images: boolean;
  setup: { width: number; height: number; quality: { motion: string; precision: string; mesh: string } };
  shots: { frame: number; seconds: number; label: string }[];
}

interface Capture {
  samples: { lit: number; white: number; motion: number; meanRgb: number[] }[];
  photos: string[];
  sheet?: string;
  error?: string;
}

const script = new URL('../scripts/preset-shots.mjs', import.meta.url).href;
const { shotPlans, pageCode } = (await import(/* @vite-ignore */ script)) as {
  shotPlans(options: Record<string, string | boolean>): Plan[];
  pageCode(request: { plan: Plan; preset: Fixture; from: Fixture | null }): string;
};

interface Fixture {
  name: string;
  body: { id: number };
}

const preset = { name: 'Aurora Veil', body: { id: 1 } };
const from = { name: 'Ice Tunnel', body: { id: 2 } };

// Execute exactly what the hidden window would receive. Reuse the pixel buffer like the real lab.
async function simulate(plan: Plan, source: Fixture | null = null, failure: string | null = null) {
  const loads: number[] = [];
  const timeline: string[] = [];
  const captions: string[] = [];
  const pixels = new Uint8Array(16);
  const captured = new Uint8Array(16);
  let warmFrames = 0;
  let frame = 0;
  const milkLab = {
    ready: Promise.resolve(),
    setAutoRun(on: boolean) {
      expect(on).toBe(false);
    },
    recreate(setup: Plan['setup']) {
      expect(setup).toEqual(plan.setup);
    },
    loadPreset(body: Fixture['body'], blend: number) {
      loads.push(body.id);
      expect(blend).toBe(0);
    },
    step(frames: number, dt: number, signal?: { startSeconds: number; section: string }) {
      expect(dt).toBe(1 / plan.fps);
      if (!signal) {
        warmFrames += frames;
        return;
      }
      expect(signal.startSeconds).toBeCloseTo(frame * dt, 8);
      if (timeline.at(-1) !== signal.section) timeline.push(signal.section);
      frame += frames;
      pixels.fill(0);
      if (frames === 1) pixels.set([0, 0, 0, 255, 255, 255, 255, 255, 24, 0, 0, 255, 30, 0, 0, 255]);
    },
    stats: () => ({ lastError: failure, precision: plan.setup.quality.precision }),
    pixels: () => pixels,
  };
  const document = {
    createElement: () => ({
      getContext: () => ({
        canvas: { width: 1024, toDataURL: (format: string) => format },
        createImageData: () => ({ data: captured }),
        putImageData: () => undefined,
        drawImage: () => undefined,
        fillText: (caption: string) => captions.push(caption),
      }),
    }),
  };
  const code = pageCode({ plan, preset, from: source });
  const result = await (runInNewContext(code, { window: { milkLab }, document }) as Promise<Capture>);
  return { result, timeline, frame, warmFrames, loads, captured, captions };
}

describe('preset shots', () => {
  it('uses the full output and two adjacent frames at each of eight moments', async () => {
    expect(shotPlans({})[0].setup).toMatchObject({ width: 1920, height: 1080 });
    const [plan] = shotPlans({ size: '2x2' });
    const { result, timeline, frame, loads, captions, captured } = await simulate(plan);
    expect(loads).toEqual([1]);
    expect(frame).toBe(60 * 60 + 1);
    expect(timeline).toEqual(['music', 'breakdown', 'music', 'silence']);
    expect(plan.shots.map((shot) => shot.seconds)).toEqual([0.5, 1, 2, 5, 10, 30, 44.2, 60]);
    expect(captions).toHaveLength(9);
    expect(captions[5]).toContain('breakdown');
    expect(captions[6]).toContain('kick');
    expect(captions[7]).toContain('silence');
    expect(captions[8]).toContain('from black');
    expect(result.sheet).toBe('image/jpeg');
    expect(result.photos).toEqual(Array(8).fill('image/jpeg'));
    expect(Array.from(captured)).toEqual([24, 0, 0, 255, 30, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    for (const sample of result.samples) {
      expect(sample).toEqual(expect.objectContaining({ lit: 0.5, white: 0.25, meanRgb: [77.25, 63.75, 63.75] }));
      expect(sample.motion).toBeCloseTo((765 + 24 + 30) / (4 * 3 * 255));
    }
  });

  it('cuts from warm feedback, restarts the signal and runs continuously for ten minutes', async () => {
    const [plan] = shotPlans({ size: '2x2', long: true, motion: 'native', fps: '120' });
    const { loads, warmFrames, timeline, frame, captions } = await simulate(plan, from);
    expect(loads).toEqual([2, 1]);
    expect(warmFrames).toBe(300);
    expect(timeline).toEqual(['music', 'breakdown', 'music', 'silence', 'music']);
    expect(frame).toBe(600 * 120 + 1);
    expect(captions.at(-1)).toContain('from Ice Tunnel');
  });

  it('covers six settings with real interpolation intervals and no pictures in the smoke pass', async () => {
    const plans = shotPlans({ smoke: true, size: '2x2' });
    expect(plans.map(({ setup: { quality }, fps }) => [quality.motion, quality.precision, fps])).toEqual([
      ['smooth', 'float16', 240], ['smooth', 'rgba8', 240],
      ['native', 'float16', 240], ['native', 'rgba8', 240],
      ['classic', 'float16', 60], ['classic', 'rgba8', 60],
    ]);
    const { result } = await simulate(plans[0]);
    expect(result.photos).toEqual([]);
    expect(result.samples).toHaveLength(1);
  });

  it('preserves the preset, time and shader in a failure', async () => {
    const [plan] = shotPlans({ size: '2x2' });
    const { result } = await simulate(plan, null, 'warp shader: compilation failed');
    expect(result.error).toContain('Aurora Veil at 0.5 s (music):');
    expect(result.error).toContain('warp shader: compilation failed');
  });

  it('rejects impossible settings before starting the lab', () => {
    expect(() => shotPlans({ size: '0x480' })).toThrow('pixels');
    expect(() => shotPlans({ precision: 'rgba32f' })).toThrow('--precision');
    expect(() => shotPlans({ mesh: 'rough' })).toThrow('--mesh');
    expect(() => shotPlans({ motion: 'fast' })).toThrow('--motion');
    expect(() => shotPlans({ fps: '30' })).toThrow('--fps');
    expect(() => shotPlans({ smoke: true, long: true })).toThrow('--long');
  });
});
