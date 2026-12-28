import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, sanitizeState, sanitizeVisuals } from '../src/app/state';
import { DEFAULT_SHOW_SETTINGS, DEFAULT_VISUAL_SETTINGS, SHOW_MIXES, SHOW_PACES } from '../src/app/visual';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import BETA_3 from './fixtures/state-beta3.json';

const SESSION = {
  version: 1,
  queue: ['D:\\Music\\one.flac', 'D:\\Music\\two.mp3'],
  current: 1,
  volume: 0.6,
  palette: 'magma',
  division: '1/16',
  avOffsetMs: 35,
  grids: { 'D:\\Music\\one.flac': { bpm: 174, offset: 0.12, downbeat: 2 } },
};

describe('sanitizeState', () => {
  it('restores each overlay independently and rejects non-boolean values', () => {
    expect(sanitizeState({ infoOnStage: false, infoInOutput: true })).toMatchObject({ infoOnStage: false, infoInOutput: true });
    expect(sanitizeState({ infoOnStage: 0, infoInOutput: 'true' })).toMatchObject({ infoOnStage: true, infoInOutput: false });
  });

  it('keeps the deck and display cap from beta.3, drops the old fields and starts the new AUTO unlocked', () => {
    const state = sanitizeState(BETA_3);
    expect(state).toEqual({
      ...SESSION,
      rateSongs: false,
      artistNames: true,
      infoOnStage: true,
      infoInOutput: false,
      folders: [null, null],
      avOffsetsByDevice: {},
      hotCues: {},
      phonesDevice: null,
      dj: null,
      visuals: { fpsCap: BETA_3.visuals.fpsCap },
      visual: 'scene:magnetic',
      show: { auto: true, pace: 'flow', mix: 'all', locked: false },
    });
    expect(sanitizeState(state)).toEqual(state);
  });

  it('maps the old four scene numbers by their original meaning and drops retired fields', () => {
    ['magnetic', 'orbit', 'grid', 'pulse'].forEach((slug, scene) => {
      expect(sanitizeState({ ...BETA_3, scene })).toMatchObject({
        visual: `scene:${slug}`,
        show: DEFAULT_SHOW_SETTINGS,
      });
    });
    expect(sanitizeState({ ...SESSION, scene: 3, autoScene: false })).toEqual({
      ...DEFAULT_STATE, ...SESSION, folders: [null, null], visual: 'scene:pulse',
    });
    for (const scene of [5, -1, 3.6, Number.NaN, '2', null]) {
      expect(sanitizeState({ ...BETA_3, scene }).visual).toBe(DEFAULT_STATE.visual);
    }
  });

  it('keeps each copy of a song with its opened folder when an earlier entry is dropped', () => {
    const path = 'D:/Music/Set/Echo.flac';
    const state = sanitizeState({
      queue: [path, null, path, 'D:/Next.mp3'],
      folders: ['D:/Music', 'D:/Bad', 'D:/Music/Set', 'D:/', 'D:/Extra'],
      current: 2,
    });
    expect(state.queue).toEqual([path, path, 'D:/Next.mp3']);
    expect(state.current).toBe(1);
    expect(state.folders).toEqual(['D:/Music', 'D:/Music/Set', 'D:/']);
    expect(sanitizeState(state)).toEqual(state);
  });

  it('clears the current index if the playing entry itself is invalid', () => {
    const state = sanitizeState({ queue: ['one', 42, 'two'], current: 1 });
    expect(state.current).toBe(-1);
  });

  it('fills blank, invalid and missing folders with null and ignores a map keyed by path', () => {
    const queue = ['one', 'two', 'three', 'four', 'five'];
    expect(sanitizeState({ queue, folders: ['', '  ', 42, 'Music'] }).folders).toEqual([null, null, null, 'Music', null]);
    expect(sanitizeState({ queue, folders: { one: 'Music' } }).folders).toEqual([null, null, null, null, null]);
  });

  it('keeps every tempo the BPM buttons can set', () => {
    const grids = { slow: { bpm: 40, offset: 0, downbeat: 0 }, fast: { bpm: 400, offset: 0.1, downbeat: 3 } };
    expect(sanitizeState({ ...SESSION, grids }).grids).toEqual(grids);
  });

  it('returns the defaults for anything that is not an object', () => {
    for (const raw of [null, undefined, 42, 'state', []]) expect(sanitizeState(raw)).toEqual(DEFAULT_STATE);
  });

  it('reads ids in preference to legacy fields and rejects unknown scenes and built-ins', () => {
    const ids = NATIVE_SCENES.map(({ slug }) => 'scene:' + slug);
    for (const visual of ids) expect(sanitizeState({ ...BETA_3, visual }).visual).toBe(visual);
    for (const visual of ['scene:gone', 'builtin:gone', 'lib:', '', null, 7, 'lib:' + 'x'.repeat(201)]) {
      expect(sanitizeState({ ...BETA_3, visual }).visual).toBe(DEFAULT_STATE.visual);
    }
    expect(sanitizeState({ ...BETA_3, milkPreset: 'builtin:gone' }).visual).toBe(DEFAULT_STATE.visual);
    for (const lastPreset of ['scene:grid', 'builtin:gone', BETA_3.milkPreset, '', null, 7]) {
      expect(sanitizeState({ ...BETA_3, lastPreset })).not.toHaveProperty('lastPreset');
    }
  });

  it('keeps valid show settings independently and always starts unlocked', () => {
    for (const mix of SHOW_MIXES) {
      for (const pace of SHOW_PACES) {
        const show = { auto: false, mix, pace, locked: true };
        expect(sanitizeState({ show }).show).toEqual({ ...show, locked: false });
      }
    }
    expect(sanitizeState({ show: { auto: 'no', mix: 'fast', pace: 'slow' } }).show).toEqual({ ...DEFAULT_SHOW_SETTINGS, mix: 'fast' });
    expect(sanitizeState({ show: { auto: false, mix: 'folder', pace: 'wild' } }).show).toEqual({ ...DEFAULT_SHOW_SETTINGS, auto: false, pace: 'wild' });
    expect(sanitizeState({ show: null }).show).toEqual(DEFAULT_SHOW_SETTINGS);
  });

  it('keeps queue, timing, palette and cap on an upgrade from a removed visual or mix', () => {
    for (const mix of ['scenes', 'milkdrop', 'folder']) {
      const state = sanitizeState({
        ...SESSION, visual: 'builtin:acid-lattice', lastPreset: 'builtin:ice-tunnel',
        show: { auto: false, locked: true, pace: 'wild', mix }, visuals: BETA_3.visuals,
      });
      expect(state).toMatchObject({
        ...SESSION, visual: 'scene:magnetic', show: { auto: false, pace: 'wild', mix: 'all', locked: false },
      });
      expect(state.visuals).toEqual({ fpsCap: 120 });
      expect(state).not.toHaveProperty('lastPreset');
      expect(sanitizeState(state)).toEqual(state);
    }
  });

  it('does not share the default settings object with the state it returns', () => {
    const state = sanitizeState({});
    state.visuals.fpsCap = 60;
    state.show.auto = false;
    expect(DEFAULT_SHOW_SETTINGS.auto).toBe(true);
    expect(DEFAULT_VISUAL_SETTINGS.fpsCap).toBe(0);
    expect(sanitizeState({}).visuals.fpsCap).toBe(0);
  });
});

describe('sanitizeVisuals', () => {
  it.each([0, 60, 120])('persists a %s cap and drops old quality settings', (fpsCap) => {
    expect(sanitizeVisuals({ quality: BETA_3.visuals.quality, fpsCap })).toEqual({ fpsCap });
  });

  it.each([null, undefined, 'high', { fpsCap: 144 }, { fpsCap: '60' }, { fpsCap: NaN }])('replaces invalid values %#', (input) => {
    expect(sanitizeVisuals(input)).toEqual(DEFAULT_VISUAL_SETTINGS);
  });
});
