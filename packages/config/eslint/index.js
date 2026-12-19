// Shared flat ESLint config for the whole monorepo.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import clinicOs from './dock-isolation.js';

export const ignores = [
  '**/node_modules/**',
  '**/dist/**',
  '**/coverage/**',
  '**/test-results/**',
  '**/playwright-report/**',
  '**/.wrangler/**',
  'designs/**',
  'docs/**',
  '.collab/**',
  '.claude/**',
  '.agents/**',
  // Lint-rule fixtures contain deliberate violations; they are linted by their own test.
  'packages/config/eslint/fixtures/**',
];

/** Rules every TS/JS file gets, including the dock-isolation guard. */
export const base = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    plugins: { 'clinic-os': clinicOs },
    rules: {
      'clinic-os/dock-isolation': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Node scripts and tooling may print.
    files: ['tools/**', 'evals/**', '**/*.config.{js,ts,mjs}'],
    rules: { 'no-console': 'off' },
  },
);

export default [{ ignores }, ...base];
