/**
 * Clinic OS locked design tokens — synced verbatim with docs/MASTER-PLAN.md §3–§4
 * and designs/stitch/stitch_e_signature_package_archive/s1_states_motion_loading_kit/code.html.
 */

export const colors = {
  // Primary brand & accent
  'clinical-teal': '#0F766E',
  'clinical-teal-hover': '#115E59',
  obsidian: '#0B1120',
  'ai-indigo': '#4F46E5',
  'ai-indigo-soft': '#EEF2FF',

  // Exception-only safety semantics (silence = verified)
  'safety-green': '#15803D',
  'on-safety-green': '#FFFFFF',
  'safety-green-bg': '#DCFCE7',
  'on-safety-green-bg': '#14532D',

  'safety-amber': '#B45309',
  'on-safety-amber': '#FFFFFF',
  'safety-amber-bg': '#FEF3C7',
  'on-safety-amber-bg': '#78350F',

  'safety-red': '#B91C1C',
  'on-safety-red': '#FFFFFF',
  'safety-red-bg': '#FEE2E2',
  'on-safety-red-bg': '#7F1D1D',

  // Light surfaces (apps/web, apps/public, apps/admin workspace)
  'light-primary': '#0F766E',
  'light-on-primary': '#FFFFFF',
  'light-primary-container': '#CCFBF1',
  'light-on-primary-container': '#115E59',

  'light-secondary': '#4F46E5',
  'light-on-secondary': '#FFFFFF',
  'light-secondary-container': '#EEF2FF',
  'light-on-secondary-container': '#3730A3',

  'light-background': '#F8FAFC',
  'light-on-background': '#0F172A',
  'light-surface': '#FFFFFF',
  'light-on-surface': '#0F172A',
  'light-surface-container-low': '#F8FAFC',
  'light-surface-container': '#F1F5F9',
  'light-surface-container-high': '#E2E8F0',
  'light-on-surface-variant': '#475569',
  'light-outline': '#64748B',
  'light-outline-variant': '#E2E8F0',
  'light-error': '#B91C1C',
  'light-on-error': '#FFFFFF',

  // Dark / Obsidian sidebar & toast tokens (apps/admin sidebar, ClinicalToast)
  'dark-primary': '#5EEAD4',
  'dark-on-primary': '#042F2E',
  'dark-primary-container': '#115E59',
  'dark-on-primary-container': '#CCFBF1',

  'dark-secondary': '#A5B4FC',
  'dark-on-secondary': '#1E1B4B',
  'dark-secondary-container': '#312E81',
  'dark-on-secondary-container': '#E0E7FF',

  'dark-background': '#0F172A',
  'dark-on-background': '#F8FAFC',
  'dark-surface': '#1E293B',
  'dark-on-surface': '#F8FAFC',
  'dark-surface-container-low': '#0F172A',
  'dark-surface-container': '#1E293B',
  'dark-surface-container-high': '#334155',
  'dark-on-surface-variant': '#CBD5E1',
  'dark-outline': '#94A3B8',
  'dark-outline-variant': '#334155',
  'dark-error': '#FCA5A5',
  'dark-on-error': '#450A0A',

  // Soma look (D-041, docs/DESIGN.md). The old names above go when the last screen has moved.
  'soma-ink': '#14171F',
  'soma-muted': '#565D6B',
  'soma-pen': '#1D3FA8',
  'soma-deep': '#142D7C',
  'soma-wash': '#F1F5FD',
  'soma-side': '#E2EAF9',
  'soma-band': '#DAE5FA',
  'soma-field': '#7A8293',
  'soma-row': '#ECEEF2',
  'soma-red': '#B3261E',
  'soma-amber': '#7A4B00',
  'soma-amber-bg': '#FFF1D0',
} as const;

export const borderRadius = {
  sm: '4px',
  DEFAULT: '8px',
  md: '10px',
  lg: '12px',
  xl: '16px',
  full: '9999px',
  soma: '3px',
} as const;

export const spacing = {
  'gutter-xs': '4px',
  'gutter-sm': '8px',
  'gutter-md': '12px',
  'gutter-lg': '16px',
  'gutter-xl': '24px',
  section: '32px',
  'page-margin': '20px',
} as const;

export const fontFamily = {
  display: ['"Inter"', 'sans-serif'],
  headline: ['"Inter"', 'sans-serif'],
  title: ['"Inter"', 'sans-serif'],
  body: ['"Inter"', 'sans-serif'],
  label: ['"Inter"', 'sans-serif'],
  devanagari: ['"Noto Sans Devanagari"', 'sans-serif'],
  mono: ['"Source Code Pro"', 'monospace'],
  soma: ['Mukta', '"Noto Sans"', 'sans-serif'],
  'soma-head': ['"Anek Latin"', 'Mukta', 'sans-serif'],
} as const;

export const fontSize = {
  'display-lg': ['36px', { lineHeight: '42px', letterSpacing: '-0.5px', fontWeight: '700' }],
  'display-lg-mobile': [
    '28px',
    { lineHeight: '34px', letterSpacing: '-0.25px', fontWeight: '700' },
  ],
  'headline-lg': ['24px', { lineHeight: '30px', letterSpacing: '-0.25px', fontWeight: '700' }],
  'headline-md': ['20px', { lineHeight: '26px', letterSpacing: '-0.15px', fontWeight: '600' }],
  'title-md': ['16px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '600' }],
  'body-md': ['14px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '400' }],
  'body-sm': ['13px', { lineHeight: '18px', letterSpacing: '0px', fontWeight: '400' }],
  'label-lg': ['14px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '600' }],
  'label-sm': ['12px', { lineHeight: '16px', letterSpacing: '0.1px', fontWeight: '600' }],
  'devanagari-md': ['14px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '500' }],
  'devanagari-sm': ['13px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '500' }],
  'mono-sm': ['12px', { lineHeight: '16px', letterSpacing: '0px', fontWeight: '500' }],
  'soma-sm': ['15px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '400' }],
  'soma-md': ['16px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '400' }],
  'soma-lg': ['17px', { lineHeight: '24px', letterSpacing: '0px', fontWeight: '400' }],
  'soma-h2': ['18px', { lineHeight: '24px', letterSpacing: '0px', fontWeight: '600' }],
  'soma-title': ['28px', { lineHeight: '34px', letterSpacing: '0px', fontWeight: '700' }],
} as const;

export const transitionDuration = {
  'state-change': '100ms',
  'surface-exit': '150ms',
  'surface-enter': '200ms',
  feedback: '320ms',
} as const;

export const transitionDelay = {
  'state-change': '0ms',
  'surface-exit': '0ms',
  'surface-enter': '0ms',
  feedback: '0ms',
} as const;

export const transitionTimingFunction = {
  'state-change': 'ease-out',
  'surface-exit': 'cubic-bezier(0.3, 0, 1, 1)',
  'surface-enter': 'cubic-bezier(0.2, 0, 0, 1)',
  feedback: 'cubic-bezier(0.16, 1, 0.3, 1)',
} as const;

export const shadows = {
  card: '0 1px 2px rgba(15, 23, 42, 0.04)',
} as const;

export const tokens = {
  colors,
  borderRadius,
  spacing,
  fontFamily,
  fontSize,
  transitionDuration,
  transitionDelay,
  transitionTimingFunction,
  shadows,
} as const;

export type ClinicOsTokens = typeof tokens;
export type ColorToken = keyof typeof colors;
export type SpacingToken = keyof typeof spacing;
export type RadiusToken = keyof typeof borderRadius;
export type FontFamilyToken = keyof typeof fontFamily;
export type FontSizeToken = keyof typeof fontSize;
export type MotionDurationToken = keyof typeof transitionDuration;
