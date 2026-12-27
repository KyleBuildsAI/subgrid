import { describe, expect, it } from 'vitest';
import { Director } from '../src/app/director';
import { Show, type Showing, type Upcoming } from '../src/app/show';
import { CUT, DEFAULT_SHOW_SETTINGS, type CueLook, type ShowMix, type ShowSettings, type StageVisual, type Transition, type VisualStage } from '../src/app/visual';
import { VisualList } from '../src/app/visual-list';

const GOOD = { lit: 0.3, white: 0.05, motion: 0.05 };

function hold<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// Drain the load, cue and show continuations without advancing the frame clock.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

class Stage implements VisualStage {
  readonly cues: string[] = [];
  readonly shows: { id: string; transition: Transition }[] = [];
  warm: VisualStage['cue'] = async (visual) => visual.kind === 'scene' ? null : GOOD;
  play: VisualStage['show'] = async () => true;

  cue(visual: StageVisual) {
    this.cues.push(visual.id);
    return this.warm(visual);
  }

  show(visual: StageVisual, transition: Transition) {
    this.shows.push({ id: visual.id, transition });
    return this.play(visual, transition);
  }
}

function setup(mix: ShowMix = 'all', random = () => 0, failuresChanged?: () => void) {
  const entries = ['acid-lattice', 'ice-tunnel', 'magma-corona', 'prism-gate', 'violet-halo'].map((name) => ({ name, id: 'builtin:' + name, group: 'SUBGRID' }));
  entries.push({ id: 'lib:x', name: 'X', group: '' }, { id: 'lib:y', name: 'Y', group: '' }, { id: 'lib:z', name: 'Z', group: 'development' });
  const failed = new Map<string, string>();
  const list = new VisualList({
    entries,
    markFailed: (id, message) => {
      failed.set(id, message);
      failuresChanged?.();
      return { id, message };
    },
    clearFailure: (id) => failed.delete(id),
    isFailed: (id) => failed.has(id),
  });
  const scene = list.entries[0].id;
  const stage = new Stage();
  const output = new Stage();
  const director = new Director(() => 0);
  const changes: Showing[] = [];
  const targets: (Showing | null)[] = [];
  const upcoming: (Upcoming | null)[] = [];
  const errors: string[] = [];
  const settings: Readonly<ShowSettings>[] = [];
  const loads: string[] = [];
  const visual = (id: string): StageVisual => {
    const { family, name } = list.entry(id)!;
    if (family === 'scene') return { kind: 'scene', name, id, scene: list.positionOf(id) - 1 };
    const flags = { hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false };
    return { kind: 'preset', name, id, preset: { id, name, textures: [], body: { preset: {}, textures: [], flags } } };
  };
  const source = { load: async (id: string) => visual(id) };
  const show = new Show({
    stage, list, director, random, settings: { ...DEFAULT_SHOW_SETTINGS, mix },
    load: (id) => {
      loads.push(id);
      return source.load(id);
    },
    onChange: (value) => changes.push(value),
    onTarget: (value) => targets.push(value),
    onUpcoming: (value) => upcoming.push(value),
    onFailure: (message) => errors.push(message),
    onSettings: (value) => settings.push(value),
  });
  const start = async () => {
    show.start(scene);
    await settle();
  };
  return { show, director, stage, output, list, errors, loads, source, changes, targets, settings, upcoming, failed, scene, start, visual };
}

describe('Arrows and list', () => {
  it('uses the ready cue immediately, then waits for the end of the whip before warming the next one', async () => {
    const { show, stage, changes, list, loads, upcoming, start } = setup();
    await start();
    const cue = show.upcoming!;
    expect(cue.ready).toBe(true);
    expect(upcoming).toEqual([{ ...cue, ready: false }, cue]);
    show.next();
    expect(stage.shows.at(-1)).toMatchObject({ id: cue.id, transition: { style: 'whip', direction: 1, seconds: 0.45 } });
    await settle();
    expect(loads).toHaveLength(2);
    expect(changes.at(-1)).toEqual({ id: cue.id, name: cue.name, place: list.positionOf(cue.id), automatic: false, direction: 1 });
    expect(show.upcoming).toBeNull();
    show.frame(0, 0.449, false);
    expect(stage.cues).toHaveLength(1);
    show.frame(0, 0.45, false);
    await settle();
    expect(stage.cues).toHaveLength(2);
    expect(show.upcoming?.id).not.toBe(cue.id);
  });

  it('warms and announces the forward visit after going back, even after the transition ends', async () => {
    const { show, stage, start } = setup();
    await start();
    show.pick('lib:x');
    await settle();
    show.back();
    await settle();
    show.frame(1, 1, false);
    await settle();
    expect(show.upcoming).toEqual({ id: 'lib:x', name: 'X', ready: true });
    expect(stage.cues.at(-1)).toBe('lib:x');
    show.next();
    await settle();
    expect(show.current?.id).toBe('lib:x');
  });

  it('keeps a manual forward visit outside the mix off the AUTO deck', async () => {
    const { show, stage, start } = setup('scenes');
    await start();
    show.pick('lib:z', -1);
    await settle();
    expect(stage.shows.at(-1)?.transition).toMatchObject({ style: 'whip', direction: -1, seconds: 0.45 });
    show.back();
    await settle();
    show.frame(1, 1, true);
    await settle();
    expect(show.upcoming).toMatchObject({ id: 'lib:z', ready: false });
    expect(stage.cues.at(-1)).toMatch(/^scene:/);
    show.frame(12, 12, true);
    await settle();
    expect(show.current).toMatchObject({ automatic: true, id: expect.stringMatching(/^scene:/) });
  });

  it('follows history in both directions, skipping failures and replacing the future on a new pick', async () => {
    const { start, show, failed, scene, stage } = setup();
    await start();
    for (const id of ['lib:x', 'lib:y', 'lib:z']) {
      show.pick(id);
      await settle();
    }
    expect(stage.shows.at(-1)?.transition).toMatchObject({ style: 'zoom', seconds: 0.6 });
    failed.set('lib:y', 'Stopped');
    show.back();
    await settle();
    expect(show.current?.id).toBe('lib:x');
    expect(stage.shows.at(-1)?.transition).toMatchObject({ style: 'whip', direction: -1, seconds: 0.45 });
    show.next();
    await settle();
    expect(show.current?.id).toBe('lib:z');
    show.back();
    show.back();
    await settle();
    expect(show.current?.id).toBe(scene);
    show.pick('lib:z');
    await settle();
    show.next();
    await settle();
    expect(show.current?.id).not.toBe('lib:x');
  });

  it('keeps over a hundred steps and applies rapid back and forward presses before loads settle', async () => {
    const { start, show, list, scene, targets } = setup();
    await start();
    for (let i = 0; i < 125; i++) {
      show.pick(list.entries[i % 3 + 1].id);
      await settle();
    }
    for (let i = 0; i < 125; i++) show.back();
    expect(targets.at(-1)?.id).toBe(scene);
    await settle();
    expect(show.current?.id).toBe(scene);
    for (let i = 0; i < 101; i++) show.next();
    await settle();
    expect(show.current?.id).toBe(list.entries[2].id);
  });

  it('steps from the newest target and discards superseded successes and failures', async () => {
    const { start, show, list, scene, errors, source, visual, targets, changes, stage } = setup('milkdrop');
    await start();
    const first = hold<StageVisual>();
    const second = hold<StageVisual>();
    const third = hold<StageVisual>();
    const ids = list.entries.slice(1, 4).map((entry) => entry.id);
    source.load = (id) => [first, second, third][ids.indexOf(id)].promise;
    for (let i = 0; i < 3; i++) show.step(1);
    expect(targets.map((entry) => entry?.id)).toEqual([scene, ...ids]);
    third.resolve(visual(ids[2]));
    await settle();
    second.resolve(visual(ids[1]));
    first.reject(new Error('Overtaken'));
    await settle();
    expect(stage.shows.map((call) => call.id)).toEqual([scene, ids[2]]);
    expect(changes).toHaveLength(2);
    expect(errors).toEqual([]);
    expect(list.isFailed(ids[0])).toBe(false);
    source.load = async (id) => visual(id);
    show.step(-1);
    await settle();
    expect(show.current?.id).toBe(ids[1]);
    expect(stage.shows.at(-1)?.transition).toMatchObject({ style: 'whip', direction: -1 });
  });

  it.each([50, 400])('takes Right immediately after the press and a %i ms load, once per history step', async (loadMs) => {
    const { show, start, stage, output, loads, source, visual, targets, changes, scene } = setup('milkdrop');
    show.setOutput(output);
    await start();
    show.next();
    await settle();
    const visits = [scene, show.current!.id];
    const frame = (time: number) => show.frame(time, time, true);
    const minimumRun = 0.25; // Seconds the stage needs before taking a deck.
    let end = stage.shows.at(-1)!.transition.seconds;
    for (const delayMs of [100, 600, 1500]) {
      const load = hold<StageVisual>();
      const warm = hold<CueLook | false>();
      const started = hold<boolean>();
      source.load = () => load.promise;
      stage.warm = () => warm.promise;
      stage.play = () => started.promise;
      frame(end);
      const { id, name } = show.upcoming!;
      const loadedAt = end + loadMs / 1000;
      const pressedAt = end + delayMs / 1000;
      const loadFirst = loadMs < delayMs;
      if (loadFirst) {
        frame(loadedAt);
        load.resolve(visual(id));
        await Promise.resolve();
        expect(stage.cues.at(-1)).toBe(id);
      }
      frame(pressedAt);
      show.next();
      expect(targets.at(-1)).toMatchObject({ id, name });
      if (!loadFirst) {
        expect(stage.shows).toHaveLength(visits.length);
        frame(loadedAt);
        load.resolve(visual(id));
        await Promise.resolve();
      }
      expect(stage.shows.at(-1)?.id).toBe(id);
      expect(loads.filter((value) => value === id)).toHaveLength(1);
      expect(output.cues.filter((value) => value === id)).toHaveLength(1);
      warm.resolve(false);
      await settle();
      expect(show.upcoming).toBeNull();
      expect(targets.at(-1)?.id).toBe(id);
      expect(output.shows).toHaveLength(visits.length);
      const startTime = Math.max(pressedAt, loadedAt + minimumRun);
      frame(startTime);
      started.resolve(true);
      await settle();
      visits.push(id);
      expect(changes.map((change) => change.id)).toEqual(visits);
      expect(output.shows).toEqual(stage.shows);
      end = startTime + stage.shows.at(-1)!.transition.seconds;
    }
    source.load = async (id) => visual(id);
    stage.play = async () => true;
    for (const id of visits.slice(0, -1).reverse()) {
      show.back();
      await settle();
      expect(show.current?.id).toBe(id);
    }
  });

  it('lets a burst of NEXT presses supersede pending warm-ups and keeps the last picture', async () => {
    const { start, scene, stage, show, targets, errors, changes } = setup('milkdrop');
    const warm = hold<CueLook | false>();
    const first = hold<boolean>();
    stage.warm = () => warm.promise;
    await start();
    stage.play = async () => stage.shows.length === 2 ? first.promise : true;
    for (let i = 0; i < 10; i++) show.next();
    const ids = targets.slice(1).map((entry) => entry?.id);
    expect(ids).toHaveLength(10);
    expect(new Set(ids.slice(0, 5)).size).toBe(5);
    expect(ids.every((id, index) => id !== ids[index - 1])).toBe(true);
    warm.resolve(false);
    await settle();
    first.resolve(false);
    await settle();
    expect(show.current?.id).toEqual(ids.at(-1));
    expect(stage.shows.map((call) => call.id)).toEqual([scene, ids[0], ids.at(-1)]);
    expect(changes.map((change) => change.id)).toEqual([scene, ids.at(-1)]);
    show.back();
    await settle();
    expect(show.current?.id).toBe(scene);
    expect(errors).toEqual([]);
  });

  it.each(['dead', 'rejected'])('ignores a late %s cue while a pick is starting', async (result) => {
    const { show, stage, start, targets, errors, failed, loads } = setup('milkdrop');
    const warm = hold<CueLook>();
    const started = hold<boolean>();
    stage.warm = () => warm.promise;
    show.frame(0, 0, true);
    await start();
    stage.play = () => started.promise;
    const id = show.upcoming!.id;
    show.pick(id);
    expect(stage.shows.at(-1)?.id).toBe(id);
    if (result === 'dead') warm.resolve({ lit: 0, white: 0, motion: 0 });
    else warm.reject(new Error('Overtaken'));
    await settle();
    expect(targets.at(-1)?.id).toBe(id);
    expect(loads).toHaveLength(2);
    expect(failed.size).toBe(0);
    expect(errors).toEqual([]);
    started.resolve(true);
    await settle();
    expect(show.current?.id).toBe(id);
  });
});

describe('Off-screen checks and recovery', () => {
  it('redraws once if marking a failed cue also refreshes the library synchronously', async () => {
    const { start, show, stage, loads, failed } = setup('milkdrop', () => 0, () => show.refresh());
    stage.warm = async () => {
      if (stage.cues.length === 1) throw new Error('Preset unavailable.');
      return GOOD;
    };
    await start();
    expect(failed.size).toBe(1);
    expect(loads).toHaveLength(3);
    expect(show.upcoming).toMatchObject({ id: loads[2], ready: true });
  });

  it('retires a cancelled warm-up without blacklisting it or spinning on the same frame', async () => {
    const { start, show, stage, failed } = setup('milkdrop');
    stage.warm = async () => false;
    await start();
    expect(stage.cues).toHaveLength(1);
    expect(failed.size).toBe(0);
    expect(show.upcoming).toBeNull();
    stage.warm = async () => GOOD;
    show.frame(0, 1, false);
    await settle();
    expect(show.upcoming?.ready).toBe(true);
  });

  it('recovers a broken picture if a pending hand selection also fails', async () => {
    const { start, show, source, visual } = setup('milkdrop');
    await start();
    show.next();
    await settle();
    const stopped = show.current!.id;
    const pending = hold<StageVisual>();
    source.load = (id) => id === 'lib:z' ? pending.promise : Promise.resolve(visual(id));
    show.setSettings({ auto: false });
    show.pick('lib:z');
    show.stopped({ id: stopped, message: 'Stopped.' });
    pending.reject(new Error('Unavailable.'));
    await settle();
    expect(show.current?.id).not.toBe(stopped);
    expect(show.current?.automatic).toBe(true);
  });

  it.each([{ lit: 0.019 }, { white: 0.851 }, { motion: 0.0009 }])('silently replaces a dead cue during playback, keeping it available by hand (%o)', async (bad) => {
    const { start, stage, show, failed, errors, changes } = setup('milkdrop');
    stage.warm = async () => stage.cues.length === 1 ? { ...GOOD, ...bad } : GOOD;
    show.frame(0, 0, true);
    await start();
    const skipped = stage.cues[0];
    expect(stage.cues).toHaveLength(2);
    expect(show.upcoming?.id).not.toBe(skipped);
    expect(failed.size).toBe(0);
    expect(changes).toHaveLength(1);
    expect(errors).toEqual([]);
    show.pick(skipped);
    await settle();
    expect(show.current?.id).toBe(skipped);
    for (let i = 0; i < 12; i++) {
      show.next();
      await settle();
      expect(show.current?.id).not.toBe(skipped);
    }
  });

  it('goes back to a visual AUTO had passed over once it was picked by hand', async () => {
    const { start, stage, show } = setup('milkdrop');
    stage.warm = async () => stage.cues.length === 1 ? { ...GOOD, lit: 0 } : GOOD;
    show.frame(0, 0, true);
    await start();
    const skipped = stage.cues[0];
    show.pick(skipped);
    await settle();
    show.next();
    await settle();
    show.back();
    await settle();
    expect(show.current?.id).toBe(skipped);
  });

  it('does not judge a preset that warmed up without music', async () => {
    const { start, stage, show } = setup('milkdrop');
    stage.warm = async () => {
      show.frame(0, 0.1, false);
      show.frame(0, 0.2, true);
      return { ...GOOD, motion: 0 };
    };
    show.frame(0, 0, true);
    await start();
    expect(stage.cues).toHaveLength(1);
    expect(show.upcoming).toMatchObject({ id: stage.cues[0], ready: true });
  });

  it('draws something new when Right follows a pick that is still loading, and keeps the way back', async () => {
    const { start, source, show, visual } = setup();
    await start();
    for (const id of ['lib:x', 'lib:y']) {
      show.pick(id);
      await settle();
    }
    show.back();
    await settle();
    source.load = (id) => id === 'lib:z' ? new Promise(() => undefined) : Promise.resolve(visual(id));
    show.pick('lib:z');
    show.next();
    await settle();
    expect(['lib:x', 'lib:y', 'lib:z']).not.toContain(show.current?.id);
    show.back();
    await settle();
    expect(show.current?.id).toBe('lib:x');
  });

  it('moves along the history when AUTO takes the forward visit', async () => {
    const { start, show } = setup();
    await start();
    for (const id of ['lib:x', 'lib:y']) {
      show.pick(id);
      await settle();
    }
    show.back();
    show.back();
    await settle();
    show.frame(1, 1, false);
    await settle();
    expect(show.upcoming).toMatchObject({ id: 'lib:x', ready: true });
    show.stopped({ id: show.current!.id, message: 'Stopped.' });
    await settle();
    expect(show.current).toMatchObject({ id: 'lib:x', automatic: true });
    show.next();
    await settle();
    expect(show.current?.id).toBe('lib:y');
  });

  it('judges the look when it arrives and accepts the exact thresholds', async () => {
    const { show, stage, start } = setup('milkdrop');
    const warm = hold<CueLook>();
    stage.warm = () => warm.promise;
    show.frame(0, 0, true);
    await start();
    show.frame(0.1, 0.1, false);
    warm.resolve({ lit: 0, white: 0, motion: 0 });
    await settle();
    expect(show.upcoming?.ready).toBe(true);
    expect(stage.cues).toHaveLength(1);
    show.next();
    await settle();
    stage.warm = async () => ({ lit: 0.02, white: 0.85, motion: 0.001 });
    show.frame(0.1, 1, true);
    await settle();
    expect(show.upcoming?.ready).toBe(true);
    expect(stage.cues).toHaveLength(2);
  });

  it('marks failed loads, cues and shows but only reports an explicit pick and rolls its name back', async () => {
    const { show, stage, scene, start, source, visual, failed, errors, targets, loads } = setup('milkdrop');
    source.load = async (id) => {
      if (loads.length === 2) throw new Error('Could not convert this preset.');
      return visual(id);
    };
    stage.warm = async () => {
      if (stage.cues.length === 1) throw new Error('Could not warm this preset.');
      return GOOD;
    };
    await start();
    expect(failed.size).toBe(2);
    expect(show.upcoming?.ready).toBe(true);
    expect(errors).toEqual([]);
    stage.play = async () => {
      if (stage.shows.length === 2) throw new Error('Could not show this preset.');
      return true;
    };
    show.next();
    await settle();
    expect(failed.size).toBe(3);
    expect(show.current?.id).not.toBe(scene);
    expect(errors).toEqual([]);
    const running = show.current;
    const id = 'lib:z';
    source.load = () => { throw new Error('Invalid preset.'); };
    show.pick(id);
    await settle();
    expect(show.current).toEqual(running);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Z');
    expect(targets.at(-1)).toEqual(running);
    expect(failed.has(id)).toBe(true);
    source.load = async (key) => visual(key);
    show.pick(id);
    await settle();
    expect(show.current?.id).toBe(id);
    expect(failed.has(id)).toBe(false);
  });

  it('cannot spin when every allowed preset fails', async () => {
    const { show, stage, start, failed, loads, errors } = setup('milkdrop');
    stage.warm = async () => { throw new Error('Unavailable.'); };
    await start();
    await settle();
    expect(show.upcoming).toBeNull();
    expect(failed.size).toBe(7);
    expect(loads).toHaveLength(8);
    expect(errors).toEqual([]);
  });

  it('replaces a stopped preset with the cue immediately, even when locked', async () => {
    const { show, stage, start, failed } = setup('milkdrop');
    await start();
    show.next();
    await settle();
    const stopped = show.current!.id;
    show.setSettings({ locked: true });
    const warm = hold<CueLook | false>();
    stage.warm = () => warm.promise;
    show.frame(1, 1, true);
    await settle();
    const cue = show.upcoming!;
    expect(cue.ready).toBe(false);
    show.stopped({ id: stopped, message: 'This preset stopped working.' });
    expect(stage.shows.at(-1)?.id).toBe(cue.id);
    expect(stage.shows.at(-1)?.transition.seconds).toBeLessThan(0.45);
    warm.resolve(false);
    await settle();
    expect(show.current?.id).toBe(cue.id);
    expect(failed.has(stopped)).toBe(true);
    show.back();
    await settle();
    expect(show.current?.id).not.toBe(stopped);
  });
});

describe('Stages, settings and AUTO', () => {
  it('cues the output alongside a pick, step, back and forward, then shows only on primary acceptance', async () => {
    const { show, stage, output, start, targets } = setup('milkdrop');
    show.setOutput(output);
    await start();
    const actions = [
      () => show.pick('lib:x'),
      () => show.step(1),
      () => show.back(),
      () => show.next(),
    ];
    for (const action of actions) {
      const starting = hold<boolean>();
      const warming = hold<false>();
      stage.play = () => starting.promise;
      output.warm = () => warming.promise;
      const cues = output.cues.length;
      const shown = output.shows.length;
      action();
      const id = targets.at(-1)!.id;
      await Promise.resolve();
      expect(stage.shows).toHaveLength(shown + 1);
      expect(stage.shows.at(-1)?.id).toBe(id);
      expect(output.cues.slice(cues)).toEqual([id]);
      expect(output.shows).toHaveLength(shown);
      starting.resolve(true);
      await settle();
      expect(output.shows).toEqual(stage.shows);
      warming.resolve(false);
    }
    expect(stage.shows.slice(1).map((call) => call.id)).toEqual(['lib:x', 'lib:y', 'lib:x', 'lib:y']);
  });

  it('takes a queued output cue immediately while an older output show is pending', async () => {
    const { show, stage, output, start } = setup('milkdrop');
    await start();
    const opening = hold<boolean>();
    const starting = hold<boolean>();
    output.play = () => opening.promise;
    show.setOutput(output);
    expect(output.cues).toEqual([]);
    const id = show.upcoming!.id;
    stage.play = () => starting.promise;
    show.next();
    expect(output.cues).toEqual([id]);
    opening.resolve(true);
    await settle();
    expect(output.cues).toEqual([id]);
    starting.resolve(true);
    await settle();
    expect(output.shows).toEqual(stage.shows);
  });

  it.each([true, false])('reports a failed output pre-load only once and only after the primary decides (accepts: %s)', async (accepts) => {
    const { show, stage, output, start, errors, failed } = setup();
    show.setOutput(output);
    await start();
    const starting = hold<boolean>();
    stage.play = () => starting.promise;
    output.warm = async () => { throw new Error('Cannot prepare.'); };
    output.play = async () => { throw new Error('Cannot show.'); };
    show.pick('lib:x');
    await settle();
    expect(output.cues.at(-1)).toBe('lib:x');
    expect(errors).toEqual([]);
    starting.resolve(accepts);
    await settle();
    expect(errors).toHaveLength(accepts ? 1 : 0);
    expect(output.shows).toHaveLength(accepts ? 2 : 1);
    expect(failed.size).toBe(0);
  });

  it.each([true, false])('keeps the actual stage picture when a newer load fails (load settles first: %s)', async (loadFirst) => {
    const { start, show, stage, output, source, visual } = setup();
    show.setOutput(output);
    await start();
    const showing = hold<boolean>();
    const load = hold<StageVisual>();
    stage.play = () => showing.promise;
    source.load = (id) => id === 'lib:z' ? load.promise : Promise.resolve(visual(id));
    show.pick('lib:x');
    await settle();
    show.pick('lib:z');
    if (loadFirst) load.reject(new Error('Unavailable.'));
    else showing.resolve(true);
    await settle();
    if (loadFirst) showing.resolve(true);
    else load.reject(new Error('Unavailable.'));
    await settle();
    expect(show.current?.id).toBe('lib:x');
    expect(output.shows.at(-1)?.id).toBe('lib:x');
    expect(show.upcoming).toBeNull();
  });

  it('does not report a rejected output cue if the primary also rejects it', async () => {
    const { show, stage, output, errors, start, failed } = setup('milkdrop');
    const refused = hold<CueLook>();
    stage.warm = async () => stage.cues.length === 1 ? refused.promise : GOOD;
    output.warm = async () => {
      if (output.cues.length === 1) throw new Error('Unavailable.');
      return GOOD;
    };
    show.setOutput(output);
    await start();
    refused.reject(new Error('Unavailable.'));
    await settle();
    expect(failed.size).toBe(1);
    expect(errors).toEqual([]);
    expect(show.upcoming?.ready).toBe(true);
  });

  it('catches a new output up by cut, queues the same cue and detaches it without a stale error', async () => {
    const { show, start, stage, scene, output, errors } = setup();
    await start();
    const opening = hold<boolean>();
    output.play = () => opening.promise;
    show.setOutput(output);
    expect(output.shows).toEqual([{ id: scene, transition: CUT }]);
    expect(output.cues).toEqual([]);
    opening.resolve(true);
    await settle();
    expect(output.cues).toEqual(stage.cues);
    const late = hold<boolean>();
    output.play = () => late.promise;
    show.next();
    await settle();
    expect(output.shows).toEqual(stage.shows);
    show.setOutput(null);
    show.frame(2, 2, true);
    late.reject(new Error('Closed'));
    await settle();
    expect(output.cues).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('reports only once when the output refuses both cue and show and never marks the preset failed', async () => {
    const { show, start, output, failed, errors } = setup('milkdrop');
    output.warm = () => { throw new Error('Rejected.'); };
    output.play = async (visual) => {
      if (visual.kind === 'preset') throw new Error('Rejected again.');
      return true;
    };
    show.setOutput(output);
    await start();
    const next = show.upcoming!.id;
    show.next();
    await settle();
    expect(errors).toHaveLength(1);
    expect(show.current?.id).toBe(next);
    expect(failed.size).toBe(0);
  });

  it('prevents a rejected or superseded primary show from changing either window', async () => {
    const { show, start, stage, output, changes, scene, errors } = setup();
    show.setOutput(output);
    await start();
    const delayed = hold<boolean>();
    stage.play = (visual) => visual.id === 'lib:x' ? delayed.promise : Promise.reject(new Error('Not available.'));
    show.pick('lib:x');
    await settle();
    show.pick('lib:y');
    await settle();
    delayed.resolve(true);
    await settle();
    expect(changes.map((entry) => entry.id)).toEqual([scene]);
    expect(output.shows).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('redraws only when necessary, ignoring superseded loads after changing mix', async () => {
    const { show, stage, start, settings, failed, source, visual } = setup('milkdrop');
    const old = hold<StageVisual>();
    source.load = (id) => id.startsWith('builtin:') ? old.promise : Promise.resolve(visual(id));
    await start();
    expect(show.upcoming?.ready).toBe(false);
    show.setSettings({ mix: 'scenes' });
    await settle();
    const next = show.upcoming!;
    expect(next.id).toMatch(/^scene:/);
    expect(next.ready).toBe(true);
    show.setSettings({ mix: 'all', pace: 'wild' });
    show.setSettings({ pace: 'wild' });
    old.reject(new Error('Too late.'));
    await settle();
    expect(show.upcoming).toEqual(next);
    expect(stage.cues).toEqual([next.id]);
    expect(settings).toHaveLength(2);
    expect(failed.size).toBe(0);
  });

  it('selects the closer of two distinct candidates, leaving the other one in the round', async () => {
    const { show, director, start } = setup('milkdrop');
    director.setTrack({ bpm: 120, beatOffset: 0, downbeat: 0, duration: 60, intensity: Float32Array.of(0.1), drops: new Float32Array() });
    show.frame(0, 0, true);
    await start();
    expect(show.upcoming?.id).toBe('builtin:ice-tunnel');
    const played = new Set<string>();
    for (let i = 0; i < 5; i++) {
      show.next();
      await settle();
      played.add(show.current!.id);
    }
    expect(played.size).toBe(5);
    expect(played.has('builtin:acid-lattice')).toBe(true);
  });

  it('runs AUTO from fresh defaults through both filters and back to mixed visuals', async () => {
    let ticket = 0;
    const { show, list, start, errors } = setup(DEFAULT_SHOW_SETTINGS.mix, () => ticket);
    expect(show.settings).toMatchObject({ auto: true, mix: 'all', locked: false });
    await start();
    show.frame(0, 0, true);
    // Force each family at both ends of the switch. A filtered draw must
    // exclude an already warm visual too, even when the ticket favours it.
    const steps = [
      ['all', 'scene', 0.45],
      ['all', 'builtin', 0.95],
      ['scenes', 'scene', 0.95],
      ['scenes', 'scene', 0],
      ['milkdrop', 'builtin', 0.95],
      ['milkdrop', 'library', 0],
      ['all', 'builtin', 0],
      ['all', 'scene', 0.95],
      ['all', 'library', 0],
    ] as const;
    for (const [index, [mix, family, nextTicket]] of steps.entries()) {
      show.setSettings({ mix });
      await settle();
      const cue = show.upcoming!;
      expect(cue.ready).toBe(true);
      expect(list.entry(cue.id)?.family).toBe(family);
      const time = (index + 1) * 12;
      show.frame(time, time, true);
      await settle();
      expect(show.current).toMatchObject({ id: cue.id, automatic: true });
      ticket = nextTicket;
      show.frame(time + 2, time + 2, true);
      await settle();
    }
    expect(errors).toEqual([]);
  });

  it('renormalizes family shares with a missing family and never draws excluded groups', async () => {
    for (const [ticket, family] of [[0.42, 'builtin'], [0.43, 'library']] as const) {
      const { show, start, list } = setup('milkdrop', () => ticket);
      await start();
      for (let i = 0; i < 10; i++) {
        show.next();
        await settle();
        expect(list.entry(show.current!.id)?.family).toBe(family);
        expect(show.current!.id).not.toBe('lib:z');
      }
    }
  });

  it('keeps the cue across AUTO and LOCK changes and resumes without catching up', async () => {
    const { show, director, stage, start, changes } = setup();
    await start();
    const cue = show.upcoming!.id;
    show.frame(0, 0, true);
    show.setSettings({ locked: true });
    show.frame(12, 12, true);
    expect(show.settings.auto).toBe(true);
    expect(director.plan).toBeNull();
    show.setSettings({ locked: false, auto: false });
    show.frame(24, 24, true);
    expect(stage.shows).toHaveLength(1);
    show.setSettings({ auto: true, pace: 'wild' });
    show.frame(25, 25, true);
    expect(director.plan?.time).toBe(31);
    show.frame(30, 30, true);
    await settle();
    expect(changes.at(-1)).toMatchObject({ id: cue, automatic: true });
  });

  it('delays an unready phrase by one bar and uses the same cue on that bar', async () => {
    const { show, stage, director, start } = setup('milkdrop');
    const warm = hold<CueLook>();
    stage.warm = () => warm.promise;
    director.setTrack({ bpm: 120, beatOffset: 0, downbeat: 0, duration: 60, intensity: new Float32Array(), drops: new Float32Array() });
    await start();
    show.frame(0, 0, true);
    show.frame(15, 15, true);
    expect(stage.shows).toHaveLength(1);
    expect(director.plan?.time).toBe(18);
    warm.resolve(GOOD);
    await settle();
    const cue = show.upcoming!.id;
    show.frame(17, 17, true);
    await settle();
    expect(show.current).toMatchObject({ id: cue, automatic: true });
    expect(stage.cues).toEqual([cue]);
  });

  it.each(['all', 'milkdrop'] as const)('uses a scene for an unready drop only when allowed by %s', async (mix) => {
    const { show, stage, start, director, failed } = setup(mix, () => 0.9);
    const warm = hold<CueLook>();
    stage.warm = () => warm.promise;
    director.setTrack({ bpm: 120, beatOffset: 0, downbeat: 0, duration: 60, intensity: new Float32Array(), drops: Float32Array.of(5) });
    await start();
    show.frame(0, 0, true);
    show.frame(4.6, 4.6, true);
    await settle();
    if (mix === 'all') {
      expect(stage.shows.at(-1)).toMatchObject({ id: expect.stringMatching(/^scene:/), transition: { style: 'slam' } });
      warm.reject(new Error('Superseded.'));
    } else {
      expect(stage.shows).toHaveLength(1);
      warm.resolve(GOOD);
    }
    await settle();
    expect(failed.size).toBe(0);
    expect(director.plan?.time).toBe(22);
  });
});
