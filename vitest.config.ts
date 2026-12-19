import { defineConfig } from 'vitest/config';

// One root Vitest run for every workspace package (L-002, L-003: run from the repo root).
export default defineConfig({
  test: {
    include: ['{apps,packages,docks,tools,evals}/**/*.test.{ts,tsx}'],
    // *.db.test.ts need Postgres: `pnpm test:db` (vitest.db.config.ts).
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', '**/fixtures/**', '**/*.db.test.ts'],
    environment: 'node',
  },
});
