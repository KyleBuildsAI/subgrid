import { describe, expect, it } from 'vitest';
import { DEFAULT_DJ_SETTINGS, sanitizeDjSettings, type DjSettings } from '../src/dj/ui/dj-settings';
import { LabEngine } from '../src/dj/ui/lab-engine';

describe('DJ settings', () => {
  it('returns independent defaults for missing or malformed preferences', () => {
    for (const raw of [undefined, null, true, 4, 'bad', [], { decks: null }]) {
      const settings = sanitizeDjSettings(raw);
      expect(settings).toEqual(DEFAULT_DJ_SETTINGS);
      expect(settings.decks.a).not.toBe(DEFAULT_DJ_SETTINGS.decks.a);
      expect(settings.decks.a).not.toBe(settings.decks.b);
    }
  });

  it('round trips both decks and the mixer without saving performance controls', () => {
    const settings: DjSettings = {
      decks: {
        a: { keyLock: true, quantize: false, tempoRange: 0.06, fxBeats: 0.75 },
        b: { keyLock: false, quantize: true, tempoRange: 1, fxBeats: 8 },
      },
      crossfaderCurve: 'sharp', colorFx: 'space', smart: false, mixBars: 4, phonesMix: 1, phonesLevel: 0.21,
    };
    const raw = Object.freeze({ ...settings, crossfader: 0.9, beatFxOn: true, phonesDevice: 'booth' });
    const restored = sanitizeDjSettings(raw);
    expect(restored).toEqual(settings);
    expect(restored.decks.b).not.toBe(raw.decks.b);
  });

  it('checks each choice independently and clamps only finite knob values', () => {
    expect(sanitizeDjSettings({
      decks: { a: { keyLock: 1, quantize: true, tempoRange: 0.2, fxBeats: 3 }, b: { keyLock: true, quantize: 'yes', tempoRange: 0.16 } },
      crossfaderCurve: 'fast', colorFx: 'roll', smart: 'no', mixBars: 12, phonesMix: 1.3, phonesLevel: NaN,
    })).toEqual({
      ...DEFAULT_DJ_SETTINGS,
      decks: {
        a: { ...DEFAULT_DJ_SETTINGS.decks.a, quantize: true },
        b: { ...DEFAULT_DJ_SETTINGS.decks.b, keyLock: true, tempoRange: 0.16 },
      },
      phonesMix: 1,
    });
    expect(sanitizeDjSettings({ beatFxDepth: Infinity, beatFxBeats: 3, phonesLevel: '1' })).toEqual(DEFAULT_DJ_SETTINGS);
  });

  it('migrates the two switches once and preserves the remaining saved choices', () => {
    const old = { decks: { a: { keyLock: false, quantize: false, tempoRange: 0.16 } }, beatFxBeats: 4,
      crossfaderCurve: 'sharp', colorFx: 'space', phonesMix: 0.25, phonesLevel: 0.4 };
    const migrated = sanitizeDjSettings(old);
    expect(migrated).toMatchObject({
      smart: true, mixBars: 16, crossfaderCurve: 'sharp', colorFx: 'space', phonesMix: 0.25, phonesLevel: 0.4,
      decks: { a: { keyLock: true, quantize: true, tempoRange: 0.16, fxBeats: 0.5 }, b: { keyLock: true, quantize: true, fxBeats: 0.5 } },
    });
    expect(migrated).not.toHaveProperty('beatFxBeats');
    expect(sanitizeDjSettings({ ...old, smart: true }).decks.a).toMatchObject({ keyLock: false, quantize: false });
  });

  it('keeps deck preferences through a lab track change', () => {
    const engine = new LabEngine();
    const deck = engine.decks.a;
    deck.setKeyLock(true);
    deck.setQuantize(true);
    deck.setTempoRange(0.16);
    deck.load({ duration: 120 }, null);
    engine.update(20);
    expect(deck.state).toMatchObject({ keyLock: true, quantize: true, tempoRange: 0.16 });
  });
});
