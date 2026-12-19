import { serve } from '@hono/node-server';
import { app } from './index';

// Node entry point (D-010: API runs on Node in Docker on Oracle Cloud India).
// HOST defaults to loopback; the Docker image sets HOST=0.0.0.0 inside the container.
const port = Number(process.env.PORT ?? 8787);
const hostname = process.env.HOST ?? '127.0.0.1';

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  // No PII in logs (AGENTS.md A1.3): only the bind address.
  process.stdout.write(`api listening on http://${info.address}:${info.port}\n`);
});

const shutdown = (): void => {
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
