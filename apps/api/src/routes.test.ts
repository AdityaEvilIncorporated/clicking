import { describe, expect, it } from 'vitest';
import { createDb } from '@clinic-os/db';
import { InMemoryTestOtpInbox, StubWhatsAppOtpProvider, createClinicAuth } from '@clinic-os/station/auth';
import defaultApp, { app, createApiApp } from './index';

// Extra route tests for the api hello Worker (T-002 sub-job).

describe('api routes', () => {
  it('default export is the same Hono app', () => {
    expect(defaultApp).toBe(app);
  });

  it('GET / returns the full hello payload as JSON', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ ok: true, service: 'api', message: 'Hello from api' });
  });

  it('GET /health returns exactly { ok: true }', async () => {
    const res = await app.request('/health');
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('HEAD /health succeeds with no body', async () => {
    const res = await app.request('/health', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('unknown paths return 404', async () => {
    const res = await app.request('/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('POST to a GET-only route is not handled', async () => {
    const res = await app.request('/health', { method: 'POST' });
    expect(res.status).toBe(404);
  });

  it('works with a full Request object and query string', async () => {
    const res = await app.fetch(new Request('http://localhost/health?probe=1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('returns 503 on /api/me when auth DB env vars are not set', async () => {
    const unconfigured = createApiApp({ resolveRuntime: () => null });
    const res = await unconfigured.request('/api/me');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  it('handles WhatsApp OTP send via stub provider and exposes test OTP in non-prod', async () => {
    const handle = createDb('postgres://clinic_auth:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev');
    try {
      const inbox = new InMemoryTestOtpInbox();
      const testApp = createApiApp({
        runtime: {
          auth: createClinicAuth({
            authDb: handle.db,
            secret: 'test-secret-minimum-32-chars-for-better-auth',
            baseURL: 'http://127.0.0.1:8787',
          }),
          appDbHandle: handle,
          authDbHandle: handle,
          whatsAppOtpProvider: new StubWhatsAppOtpProvider(inbox),
          testOtpInbox: inbox,
        },
      });

      const sendRes = await testApp.request('/api/auth/whatsapp-otp/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: '98201 44120' }),
      });
      expect(sendRes.status).toBe(200);
      expect(await sendRes.json()).toMatchObject({
        ok: true,
        provider: 'waba-stub',
        status: 'stubbed',
      });

      const otpRes = await testApp.request(
        '/api/auth/test-otp?channel=whatsapp&recipient=%2B919820144120',
      );
      expect(otpRes.status).toBe(200);
      const otpBody = (await otpRes.json()) as { ok: boolean; otp: string };
      expect(otpBody.ok).toBe(true);
      expect(otpBody.otp).toMatch(/^\d{6}$/);
    } finally {
      await handle.sql.end({ timeout: 1 });
    }
  });
});
