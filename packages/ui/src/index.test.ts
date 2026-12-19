import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { clinicOsTailwindPreset, createClinicOsTailwindConfig } from '../tailwind.config';
import {
  borderRadius,
  colors,
  fontFamily,
  spacing,
  tokens,
  transitionDuration,
  transitionTimingFunction,
} from '../tokens';
import { uiVersion } from './index';

const currentDir = dirname(fileURLToPath(import.meta.url));

describe('@clinic-os/ui tokens & config', () => {
  it('exports the UI kit version', () => {
    expect(uiVersion).toBe('0.1.0');
  });

  it('locks exact MASTER-PLAN §3 color hex tokens', () => {
    expect(colors['clinical-teal']).toBe('#0F766E');
    expect(colors['clinical-teal-hover']).toBe('#115E59');
    expect(colors.obsidian).toBe('#0B1120');
    expect(colors['dark-surface']).toBe('#1E293B');
    expect(colors['ai-indigo']).toBe('#4F46E5');
    expect(colors['ai-indigo-soft']).toBe('#EEF2FF');
    expect(colors['light-background']).toBe('#F8FAFC');
    expect(colors['light-surface']).toBe('#FFFFFF');
    expect(colors['light-surface-container']).toBe('#F1F5F9');
    expect(colors['light-outline-variant']).toBe('#E2E8F0');
    expect(colors['light-on-surface']).toBe('#0F172A');
    expect(colors['light-on-surface-variant']).toBe('#475569');
    expect(colors['light-outline']).toBe('#64748B');
    expect(colors['light-primary-container']).toBe('#CCFBF1');
    expect(colors['safety-green']).toBe('#15803D');
    expect(colors['safety-green-bg']).toBe('#DCFCE7');
    expect(colors['safety-amber']).toBe('#B45309');
    expect(colors['safety-amber-bg']).toBe('#FEF3C7');
    expect(colors['safety-red']).toBe('#B91C1C');
    expect(colors['safety-red-bg']).toBe('#FEE2E2');
  });

  it('locks spacing, radius, font, and motion timing tokens', () => {
    expect(spacing).toMatchObject({
      'gutter-xs': '4px',
      'gutter-sm': '8px',
      'gutter-md': '12px',
      'gutter-lg': '16px',
      'gutter-xl': '24px',
      section: '32px',
    });
    expect(borderRadius).toMatchObject({
      sm: '4px',
      DEFAULT: '8px',
      lg: '12px',
      xl: '16px',
      full: '9999px',
    });
    expect(fontFamily.body).toEqual(['"Inter"', 'sans-serif']);
    expect(fontFamily.mono).toEqual(['"Source Code Pro"', 'monospace']);
    expect(fontFamily.devanagari).toEqual(['"Noto Sans Devanagari"', 'sans-serif']);
    expect(transitionDuration).toEqual({
      'state-change': '100ms',
      'surface-exit': '150ms',
      'surface-enter': '200ms',
      feedback: '320ms',
    });
    expect(transitionTimingFunction).toEqual({
      'state-change': 'ease-out',
      'surface-exit': 'cubic-bezier(0.3, 0, 1, 1)',
      'surface-enter': 'cubic-bezier(0.2, 0, 0, 1)',
      feedback: 'cubic-bezier(0.16, 1, 0.3, 1)',
    });
    expect(tokens.colors['clinical-teal']).toBe('#0F766E');
  });

  it('builds a valid Tailwind preset & app config helper', () => {
    expect(clinicOsTailwindPreset.darkMode).toBe('class');
    const appCfg = createClinicOsTailwindConfig(['./src/**/*.{ts,tsx}']);
    expect(appCfg.presets).toHaveLength(1);
    expect(appCfg.content).toEqual(['./src/**/*.{ts,tsx}']);
  });

  it('ships motion.css verbatim with all keyframes and reduced-motion guard', () => {
    const css = readFileSync(resolve(currentDir, 'styles/motion.css'), 'utf8');
    for (const keyframe of [
      '@keyframes breatheDot',
      '@keyframes waveBar',
      '@keyframes shimmerSweep',
      '@keyframes surfaceEnter',
      '@keyframes queueSlideIn',
      '@keyframes toastSlideIn',
      '@keyframes attentionPulseOnce',
    ]) {
      expect(css).toContain(keyframe);
    }
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('animation: none !important;');
    expect(css).toContain('transition: none !important;');
  });

  it('uses self-hosted fonts only with zero external CDN links', () => {
    const fontsCss = readFileSync(resolve(currentDir, 'styles/fonts.css'), 'utf8');
    const devanagariCss = readFileSync(resolve(currentDir, 'styles/devanagari.css'), 'utf8');
    expect(fontsCss).toContain('@fontsource/inter');
    expect(fontsCss).toContain('@fontsource/source-code-pro');
    expect(fontsCss).not.toContain('noto-sans-devanagari');
    expect(fontsCss).not.toContain('fonts.googleapis.com');
    expect(devanagariCss).toContain('@fontsource/noto-sans-devanagari');
    expect(devanagariCss).not.toContain('fonts.googleapis.com');
  });
});
