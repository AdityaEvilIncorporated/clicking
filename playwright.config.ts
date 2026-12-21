import { defineConfig, devices } from '@playwright/test';

// Smoke test per app. Each project starts its own server (L-013: reuse if already running locally).
const apps = [
  { name: 'web', port: 5173, cmd: 'pnpm --filter @clinic-os/app-web dev' },
  { name: 'admin', port: 5174, cmd: 'pnpm --filter @clinic-os/app-admin dev' },
  { name: 'public', port: 5175, cmd: 'pnpm --filter @clinic-os/app-public dev' },
  // api: the Worker in workerd via `wrangler dev` (T-015), same runtime as Cloudflare.
  { name: 'api', port: 8787, cmd: 'pnpm --filter @clinic-os/app-api dev' },
] as const;

export default defineConfig({
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'off' },
  projects: apps.map((a) => ({
    name: a.name,
    testDir: `apps/${a.name}/e2e`,
    use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${a.port}` },
  })),
  webServer: apps.map((a) => ({
    command: a.cmd,
    url: `http://localhost:${a.port}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  })),
});
