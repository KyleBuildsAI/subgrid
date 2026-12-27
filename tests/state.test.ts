import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, DEFAULT_MILK_PRESET, sanitizeState, sanitizeVisuals } from '../src/app/state';
import { DEFAULT_SHOW_SETTINGS, SHOW_MIXES, SHOW_PACES } from '../src/app/visual';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import { DEFAULT_VISUAL_SETTINGS } from '../src/milk/milk-types';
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

  it('keeps the deck and visual from beta.3, drops the old fields and starts the new AUTO unlocked', () => {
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
      visuals: BETA_3.visuals,
      visual: BETA_3.milkPreset,
      lastPreset: BETA_3.milkPreset,
      show: { auto: true, pace: 'flow', mix: 'all', locked: false },
    });
    expect(sanitizeState(state)).toEqual(state);
  });

  it('maps the old four scene numbers by their original meaning and remembers the last preset separately', () => {
    ['magnetic', 'orbit', 'grid', 'pulse'].forEach((slug, scene) => {
      expect(sanitizeState({ ...BETA_3, scene })).toMatchObject({
        visual: `scene:${slug}`,
        lastPreset: BETA_3.milkPreset,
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
    const ids = [...NATIVE_SCENES.map(({ slug }) => `scene:${slug}`), ...BUILTIN_PRESETS.map(({ entry }) => entry.id)];
    for (const visual of ids) expect(sanitizeState({ ...BETA_3, visual }).visual).toBe(visual);
    for (const visual of ['scene:gone', 'builtin:gone', 'lib:', '', null, 7, 'lib:' + 'x'.repeat(201)]) {
      expect(sanitizeState({ ...BETA_3, visual }).visual).toBe(DEFAULT_STATE.visual);
    }
    expect(sanitizeState({ ...BETA_3, milkPreset: 'builtin:gone' }).visual).toBe(DEFAULT_STATE.visual);
    for (const lastPreset of ['scene:grid', 'builtin:gone', '', null, 7]) {
      expect(sanitizeState({ ...BETA_3, lastPreset }).lastPreset).toBe(DEFAULT_MILK_PRESET);
    }
    expect(sanitizeState({ ...BETA_3, lastPreset: 'builtin:ice-tunnel' }).lastPreset).toBe('builtin:ice-tunnel');
  });

  it('keeps valid show settings independently and always starts unlocked', () => {
    for (const mix of SHOW_MIXES) {
      for (const pace of SHOW_PACES) {
        const show = { auto: false, mix, pace, locked: true };
        expect(sanitizeState({ show }).show).toEqual({ ...show, locked: false });
      }
    }
    expect(sanitizeState({ show: { auto: 'no', mix: 'scenes', pace: 'slow' } }).show).toEqual({ ...DEFAULT_SHOW_SETTINGS, mix: 'scenes' });
    expect(sanitizeState({ show: { auto: false, mix: 'folder', pace: 'wild' } }).show).toEqual({ ...DEFAULT_SHOW_SETTINGS, auto: false, pace: 'wild' });
    expect(sanitizeState({ show: null }).show).toEqual(DEFAULT_SHOW_SETTINGS);
  });

  it('defaults to the signature built-in preset', () => {
    expect(DEFAULT_MILK_PRESET).toBe('builtin:acid-lattice');
  });

  it('does not share the default settings object with the state it returns', () => {
    const state = sanitizeState({});
    state.visuals.quality.mesh = 'ultra';
    state.show.auto = false;
    expect(DEFAULT_SHOW_SETTINGS.auto).toBe(true);
    expect(DEFAULT_VISUAL_SETTINGS.quality.mesh).toBe('high');
    expect(sanitizeState({}).visuals.quality.mesh).toBe('high');
  });
});

describe('sanitizeVisuals', () => {
  it('keeps every allowed value', () => {
    const settings = {
      quality: { motion: 'classic', maxHeight: 1440, precision: 'rgba8', mesh: 'ultra', fxaa: true },
      fpsCap: 120,
    };
    expect(sanitizeVisuals(settings)).toEqual(settings);
    for (const motion of ['smooth', 'native', 'classic']) expect(sanitizeVisuals({ quality: { motion } }).quality.motion).toBe(motion);
    for (const maxHeight of [0, 1080, 1440, 2160]) expect(sanitizeVisuals({ quality: { maxHeight } }).quality.maxHeight).toBe(maxHeight);
    for (const mesh of ['classic', 'high', 'ultra']) expect(sanitizeVisuals({ quality: { mesh } }).quality.mesh).toBe(mesh);
    for (const fpsCap of [0, 120, 60]) expect(sanitizeVisuals({ fpsCap }).fpsCap).toBe(fpsCap);
  });

  it('replaces each unknown field on its own and keeps the valid ones', () => {
    const settings = sanitizeVisuals({
      quality: { motion: 'warp', maxHeight: 720, precision: 'float32', mesh: 'classic', fxaa: 1 },
      fpsCap: 144,
    });
    expect(settings).toEqual({
      quality: { ...DEFAULT_VISUAL_SETTINGS.quality, mesh: 'classic' },
      fpsCap: DEFAULT_VISUAL_SETTINGS.fpsCap,
    });
  });

  it('fills a missing or broken quality block with the defaults', () => {
    expect(sanitizeVisuals(undefined)).toEqual(DEFAULT_VISUAL_SETTINGS);
    expect(sanitizeVisuals({ quality: 'high', fpsCap: 60 })).toEqual({ ...DEFAULT_VISUAL_SETTINGS, fpsCap: 60 });
  });
});
