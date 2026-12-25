export interface Palette {
  id: string;
  label: string;
  /** Signature accent. */
  main: string;
  /** Hot core used for the newest / loudest elements. */
  hot: string;
  /** Darkened accent for fills and inactive elements. */
  deep: string;
}

export const PALETTES: Palette[] = [
  { id: 'acid', label: 'ACID', main: '#9dff1e', hot: '#e8ff9a', deep: '#2c4d00' },
  { id: 'ice', label: 'ICE', main: '#2ee6ff', hot: '#d2fbff', deep: '#003a47' },
  { id: 'magma', label: 'MAGMA', main: '#ff5b1f', hot: '#ffd59a', deep: '#4d1300' },
  { id: 'uv', label: 'UV', main: '#b06bff', hot: '#f1dcff', deep: '#2b0b55' },
];

export function paletteById(id: string | null | undefined): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}
