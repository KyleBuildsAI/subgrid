import { COLOR_FX, FX_BEATS, MIX_BARS, TEMPO_RANGES, type MixBars, type ColorFx, type DeckId, type FaderCurve, type TempoRange } from '../dj-types';

export interface DeckSettings {
  keyLock: boolean;
  quantize: boolean;
  tempoRange: TempoRange;
  fxBeats: number;
}

export interface DjSettings {
  decks: Record<DeckId, DeckSettings>;
  crossfaderCurve: FaderCurve;
  colorFx: ColorFx;
  smart: boolean;
  mixBars: MixBars;
  phonesMix: number;
  phonesLevel: number;
}

export type MixerSettings = Omit<DjSettings, 'decks'>;
export type DjSettingsPatch = Partial<MixerSettings> & { decks?: Partial<Record<DeckId, Partial<DeckSettings>>> };

const deckDefaults: DeckSettings = { keyLock: true, quantize: true, tempoRange: 0.1, fxBeats: 0.5 };

export const DEFAULT_DJ_SETTINGS: DjSettings = {
  decks: { a: { ...deckDefaults }, b: { ...deckDefaults } },
  crossfaderCurve: 'smooth', colorFx: 'filter', smart: true, mixBars: 16,
  phonesMix: 0.5, phonesLevel: 0.5,
};

function fields(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

function choice<Value>(value: unknown, choices: readonly Value[], fallback: Value): Value {
  return choices.find((entry) => entry === value) ?? fallback;
}

function unit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

function deckSettings(raw: unknown, legacy: boolean): DeckSettings {
  const deck = fields(raw);
  return {
    keyLock: !legacy && typeof deck.keyLock === 'boolean' ? deck.keyLock : deckDefaults.keyLock,
    quantize: !legacy && typeof deck.quantize === 'boolean' ? deck.quantize : deckDefaults.quantize,
    fxBeats: choice(deck.fxBeats, FX_BEATS, deckDefaults.fxBeats),
    tempoRange: choice(deck.tempoRange, TEMPO_RANGES, deckDefaults.tempoRange),
  };
}

export function sanitizeDjSettings(raw: unknown): DjSettings {
  const settings = fields(raw);
  // Before SMART the key and beat switches both started off. Migrate only that generation.
  const legacy = !('smart' in settings);
  const decks = fields(settings.decks);
  const defaults = DEFAULT_DJ_SETTINGS;
  return {
    decks: { a: deckSettings(decks.a, legacy), b: deckSettings(decks.b, legacy) },
    crossfaderCurve: choice(settings.crossfaderCurve, ['smooth', 'sharp'] as const, defaults.crossfaderCurve),
    colorFx: choice(settings.colorFx, COLOR_FX, defaults.colorFx),
    smart: typeof settings.smart === 'boolean' ? settings.smart : defaults.smart,
    mixBars: choice(settings.mixBars, MIX_BARS, defaults.mixBars),
    phonesMix: unit(settings.phonesMix, defaults.phonesMix),
    phonesLevel: unit(settings.phonesLevel, defaults.phonesLevel),
  };
}
