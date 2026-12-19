import type { Config } from 'tailwindcss';
import {
  borderRadius,
  colors,
  fontFamily,
  fontSize,
  shadows,
  spacing,
  transitionDelay,
  transitionDuration,
  transitionTimingFunction,
} from './tokens';

const mutableFontFamily: Record<string, string[]> = Object.fromEntries(
  Object.entries(fontFamily).map(([key, value]) => [key, [...value]]),
);

const mutableFontSize: Record<
  string,
  [string, { lineHeight: string; letterSpacing: string; fontWeight: string }]
> = Object.fromEntries(
  Object.entries(fontSize).map(([key, [size, meta]]) => [key, [size, { ...meta }]]),
);

export const clinicOsTailwindPreset: Partial<Config> = {
  darkMode: 'class',
  theme: {
    extend: {
      colors: { ...colors },
      borderRadius: { ...borderRadius },
      spacing: { ...spacing },
      fontFamily: mutableFontFamily,
      fontSize: mutableFontSize,
      transitionDuration: { ...transitionDuration },
      transitionDelay: { ...transitionDelay },
      transitionTimingFunction: { ...transitionTimingFunction },
      boxShadow: { ...shadows },
    },
  },
};

export function createClinicOsTailwindConfig(content: string[]): Config {
  return {
    presets: [clinicOsTailwindPreset],
    content,
  };
}

const defaultConfig: Config = {
  presets: [clinicOsTailwindPreset],
  content: ['./src/**/*.{ts,tsx}'],
};

export default defaultConfig;
