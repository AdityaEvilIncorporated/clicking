import { defineConfig } from 'vitest/config';

// One root Vitest run for every workspace package (L-002, L-003: run from the repo root).
export default defineConfig({
  test: {
    include: ['{apps,packages,docks,tools,evals}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', '**/fixtures/**'],
    environment: 'node',
  },
});
