import { expect, test } from '@playwright/test';

test('api Worker (wrangler dev) serves the hello route', async ({ request }) => {
  const res = await request.get('/');
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ ok: true, message: 'Hello from api' });
});

test('api Worker realtime SSE route rejects unauthenticated requests', async ({ request }) => {
  const res = await request.get('/api/realtime/stream');
  expect(res.status()).toBe(401);
});
