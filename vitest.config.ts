import { defineConfig } from 'vitest/config';

// One root Vitest run for every workspace package (L-002, L-003: run from the repo root).
// tests/locked/** are HQ's acceptance tests (AGENTS B §5.3): they run in the same root run.
export default defineConfig({
  test: {
    include: ['{apps,packages,docks,tools,evals}/**/*.test.{ts,tsx}', 'tests/locked/**/*.test.ts'],
    // *.db.test.ts need Postgres: `pnpm test:db` (vitest.db.config.ts).
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', '**/fixtures/**', '**/*.db.test.ts'],
    environment: 'node',
    // `pnpm test:safety`: the clinical-safety library must keep ≥ 95% branch coverage (T-008).
    coverage: {
      provider: 'v8',
      include: ['packages/safety/src/**/*.ts'],
      exclude: ['**/*.test.ts'],
      thresholds: { branches: 95, lines: 95, functions: 95, statements: 95 },
    },
  },
});
