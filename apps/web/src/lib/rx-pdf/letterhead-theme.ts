// Shared color palettes and style defaults for clinic prescription letterheads (T-157).
// Zero external URLs or CDN dependencies.

export type LetterheadStyle = 'classic' | 'hospital' | 'minimal';
export type LetterheadAccent = 'navy' | 'teal' | 'slate' | 'maroon';

export interface LetterheadPalette {
  id: LetterheadAccent;
  label: string;
  primary: string;
  tint: string;
  border: string;
  textOnPrimary: string;
  emblem: string;
}

export const LETTERHEAD_PALETTES: Record<LetterheadAccent, LetterheadPalette> = {
  navy: {
    id: 'navy',
    label: 'Navy',
    primary: '#1E4079',
    tint: '#EAF0F8',
    border: '#1E4079',
    textOnPrimary: '#FFFFFF',
    emblem: '#1B7A78',
  },
  teal: {
    id: 'teal',
    label: 'Teal',
    primary: '#0F6B6E',
    tint: '#E6F3F3',
    border: '#0F6B6E',
    textOnPrimary: '#FFFFFF',
    emblem: '#1E4079',
  },
  slate: {
    id: 'slate',
    label: 'Slate',
    primary: '#334155',
    tint: '#EFF2F6',
    border: '#475569',
    textOnPrimary: '#FFFFFF',
    emblem: '#0F6B6E',
  },
  maroon: {
    id: 'maroon',
    label: 'Maroon',
    primary: '#7A233A',
    tint: '#F7ECEF',
    border: '#7A233A',
    textOnPrimary: '#FFFFFF',
    emblem: '#1E4079',
  },
};

export function resolvePalette(accent?: LetterheadAccent | null): LetterheadPalette {
  if (accent && accent in LETTERHEAD_PALETTES) return LETTERHEAD_PALETTES[accent];
  return LETTERHEAD_PALETTES.navy;
}

export function resolveStyle(style?: LetterheadStyle | null): LetterheadStyle {
  if (style === 'hospital' || style === 'minimal' || style === 'classic') return style;
  return 'classic';
}

export const LETTERHEAD_STYLE_OPTIONS: readonly { value: LetterheadStyle; label: string }[] = [
  { value: 'hospital', label: 'Hospital banner' },
  { value: 'classic', label: 'Classic' },
  { value: 'minimal', label: 'Minimal' },
];

export const LETTERHEAD_ACCENT_OPTIONS: readonly { value: LetterheadAccent; label: string }[] = [
  { value: 'navy', label: 'Navy' },
  { value: 'teal', label: 'Teal' },
  { value: 'slate', label: 'Slate' },
  { value: 'maroon', label: 'Maroon' },
];
