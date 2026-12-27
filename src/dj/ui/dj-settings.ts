import { BEAT_FX, COLOR_FX, FX_BEATS, TEMPO_RANGES, type BeatFx, type ColorFx, type DeckId, type FaderCurve, type TempoRange } from '../dj-types';

export interface DeckSettings {
  keyLock: boolean;
  quantize: boolean;
  tempoRange: TempoRange;
}

export interface DjSettings {
  decks: Record<DeckId, DeckSettings>;
  crossfaderCurve: FaderCurve;
  colorFx: ColorFx;
  beatFx: BeatFx;
  beatFxBeats: number;
  beatFxDepth: number;
  phonesMix: number;
  phonesLevel: number;
}

export type MixerSettings = Omit<DjSettings, 'decks'>;
export type DjSettingsPatch = Partial<MixerSettings> & { decks?: Partial<Record<DeckId, Partial<DeckSettings>>> };

const deckDefaults: DeckSettings = { keyLock: false, quantize: false, tempoRange: 0.1 };

export const DEFAULT_DJ_SETTINGS: DjSettings = {
  decks: { a: { ...deckDefaults }, b: { ...deckDefaults } },
  crossfaderCurve: 'smooth', colorFx: 'filter', beatFx: 'echo', beatFxBeats: 1,
  beatFxDepth: 0.5, phonesMix: 0.5, phonesLevel: 0.5,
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

function deckSettings(raw: unknown): DeckSettings {
  const deck = fields(raw);
  return {
    keyLock: typeof deck.keyLock === 'boolean' ? deck.keyLock : deckDefaults.keyLock,
    quantize: typeof deck.quantize === 'boolean' ? deck.quantize : deckDefaults.quantize,
    tempoRange: choice(deck.tempoRange, TEMPO_RANGES, deckDefaults.tempoRange),
  };
}

export function sanitizeDjSettings(raw: unknown): DjSettings {
  const settings = fields(raw);
  const decks = fields(settings.decks);
  const defaults = DEFAULT_DJ_SETTINGS;
  return {
    decks: { a: deckSettings(decks.a), b: deckSettings(decks.b) },
    crossfaderCurve: choice(settings.crossfaderCurve, ['smooth', 'sharp'] as const, defaults.crossfaderCurve),
    colorFx: choice(settings.colorFx, COLOR_FX, defaults.colorFx),
    beatFx: choice(settings.beatFx, BEAT_FX, defaults.beatFx),
    beatFxBeats: choice(settings.beatFxBeats, FX_BEATS, defaults.beatFxBeats),
    beatFxDepth: unit(settings.beatFxDepth, defaults.beatFxDepth),
    phonesMix: unit(settings.phonesMix, defaults.phonesMix),
    phonesLevel: unit(settings.phonesLevel, defaults.phonesLevel),
  };
}
