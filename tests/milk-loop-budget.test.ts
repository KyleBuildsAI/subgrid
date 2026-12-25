import { describe, expect, it } from 'vitest';
import type { MilkPresetJson } from '../src/milk/milk-types';

type Limit = (code: string) => string;
interface Equations {
  globalPools: { perFrame: Record<string, WebAssembly.Global<'f64'>> };
  loopBudget: WebAssembly.Global<'f64'>;
  frame_eqs(): void;
}
type Compiler = new (rng: { random(): number }) => { compile(preset: Partial<MilkPresetJson>): Promise<Equations> };
const [limitLoops] = Object.values(import.meta.glob<Limit>('../vendor/butterchurn/src/equations/loopBudget.js', { eager: true, import: 'limitLoops' }));
const [PresetCompiler] = Object.values(import.meta.glob<Compiler>('../vendor/butterchurn/src/equations/presetCompiler.js', { eager: true, import: 'default' }));

async function run(code: string, budget: number): Promise<Record<string, number>> {
  const compiled = await new PresetCompiler({ random: () => 0.5 }).compile({ version: 2, baseVals: {}, frame_eqs_eel: code } as Partial<MilkPresetJson>);
  compiled.loopBudget.value = budget;
  compiled.frame_eqs();
  const { q1, q2 } = compiled.globalPools.perFrame;
  return { q1: q1.value, q2: q2.value };
}

describe('loop budget', () => {
  it('leaves equations without loops alone', () => {
    const code = 'q1 = sin(time); // loop(5, x)';
    expect(limitLoops('q1 = bloop(3);')).toBe('q1 = bloop(3);');
    expect(limitLoops('q1 = 1;')).toBe('q1 = 1;');
    expect(limitLoops(code)).not.toContain('sg_loop_budget');
  });

  it('changes nothing for loops that stay inside it', async () => {
    const result = await run('q1 = 0; q2 = 0; loop(10, q1 = q1 + 1; loop(3 + max(1, 2), q2 += 1)); LOOP (2, q1 = q1 + 100);', 1000);
    expect(result).toEqual({ q1: 210, q2: 50 });
  });

  it.each(['0', '0.5', '-3', 'q2'])('skips an inner loop with the count %s', async (count) => {
    const { q1 } = await run(`q1 = 0; q2 = 0; loop(5, q1 = q1 + 1; loop(${count}, q1 = q1 + 100));`, 1000);
    expect(q1).toBe(5);
  });

  it('goes on after a loop that is skipped, and allows loops inside if()', async () => {
    expect(await run('q1 = 0; loop(0, q1 = 5); q2 = 3; if(above(q2, 1), loop(4, q1 = q1 + 1), 0);', 1000)).toEqual({ q1: 4, q2: 3 });
  });

  it('keeps while loops working', async () => {
    expect(await run('q1 = 0; while(q1 = q1 + 1; q2 = q1 * 2; below(q1, 7));', 1000)).toEqual({ q1: 7, q2: 14 });
  });

  it.each([
    'loop(1000000, loop(1000000, loop(1000000, q1 = q1 + 1)));',
    'while(while(q1 = q1 + 1; 1); 1);',
    'loop(1000000, while(q1 = q1 + 1; 1));',
  ])('ends %s', async (code) => {
    const started = performance.now();
    const { q1 } = await run(`q1 = 0; ${code}`, 100000);
    expect(q1).toBeGreaterThan(0);
    expect(q1).toBeLessThanOrEqual(100000);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('refuses a preset that reaches for the counter', async () => {
    await expect(run('sg_loop_budget = 1;', 1)).rejects.toThrow('must not use the name');
  });
});
