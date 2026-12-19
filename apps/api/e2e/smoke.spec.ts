import { expect, test } from '@playwright/test';

test('api worker serves the hello route', async ({ request }) => {
  const res = await request.get('/');
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ ok: true, message: 'Hello from api' });
});
