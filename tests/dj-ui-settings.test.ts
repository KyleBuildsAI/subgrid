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
        a: { keyLock: true, quantize: false, tempoRange: 0.06 },
        b: { keyLock: false, quantize: true, tempoRange: 1 },
      },
      crossfaderCurve: 'sharp', colorFx: 'space', beatFx: 'roll', beatFxBeats: 0.75,
      beatFxDepth: 0, phonesMix: 1, phonesLevel: 0.21,
    };
    const raw = Object.freeze({ ...settings, crossfader: 0.9, beatFxOn: true, phonesDevice: 'booth' });
    const restored = sanitizeDjSettings(raw);
    expect(restored).toEqual(settings);
    expect(restored.decks.b).not.toBe(raw.decks.b);
  });

  it('checks each choice independently and clamps only finite knob values', () => {
    expect(sanitizeDjSettings({
      decks: { a: { keyLock: 1, quantize: true, tempoRange: 0.2 }, b: { keyLock: true, quantize: 'yes', tempoRange: 0.16 } },
      crossfaderCurve: 'fast', colorFx: 'roll', beatFx: 'crush', beatFxBeats: '2',
      beatFxDepth: -0.1, phonesMix: 1.3, phonesLevel: NaN,
    })).toEqual({
      ...DEFAULT_DJ_SETTINGS,
      decks: {
        a: { ...DEFAULT_DJ_SETTINGS.decks.a, quantize: true },
        b: { ...DEFAULT_DJ_SETTINGS.decks.b, keyLock: true, tempoRange: 0.16 },
      },
      beatFxDepth: 0, phonesMix: 1,
    });
    expect(sanitizeDjSettings({ beatFxDepth: Infinity, beatFxBeats: 3, phonesLevel: '1' })).toEqual(DEFAULT_DJ_SETTINGS);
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
