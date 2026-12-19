import { describe, expect, it } from 'vitest';
import { app } from './index';

describe('api', () => {
  it('GET / says hello', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, message: 'Hello from api' });
  });

  it('GET /health is ok', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
  });
});
