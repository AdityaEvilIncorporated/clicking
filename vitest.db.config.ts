import { defineConfig } from 'vitest/config';

// Database tests (T-005): need Postgres 16 from docker-compose.dev.yml.
//   docker compose -f docker-compose.dev.yml up -d --wait && pnpm test:db
// The global setup recreates the throwaway `clinic_os_test` database, migrates and seeds it.
export default defineConfig({
  test: {
    include: ['{apps,packages,docks,tools}/**/*.db.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
    globalSetup: ['packages/db/test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
