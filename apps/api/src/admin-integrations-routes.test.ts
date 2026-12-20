import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import type { MiddlewareHandler } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './index';

function sessionFor(
  overrides: Partial<AuthenticatedContext['user']> = {},
  totpVerifiedAt: string | null = new Date().toISOString(),
): AuthenticatedContext {
  return {
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'admin@example.test',
      full_name: 'Admin',
      is_super_admin: true,
      two_factor_enabled: true,
      ...overrides,
    },
    memberships: [],
    activeClinicId: null,
    activeRole: null,
    totp_verified_at: totpVerifiedAt,
  };
}

describe('T-028: admin integrations routes (auth, TOTP, & validation)', () => {
  it('requires authentication on GET/PUT/POST /api/admin/integrations and data-mode', async () => {
    const app = createApp();
    expect((await app.request('/api/admin/integrations')).status).toBe(401);
    expect(
      (
        await app.request('/api/admin/integrations/ai', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider_id: 'mock' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/api/admin/integrations/ai/test', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider_id: 'mock' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/api/admin/integrations/ai/disable', {
          method: 'POST',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/api/admin/system/data-mode', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data_mode: 'real' }),
        })
      ).status,
    ).toBe(401);
  });

  it('enforces super-admin + fresh TOTP 2FA and rejects unknown integration kinds', async () => {
    const plainApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set(
          'session',
          sessionFor({ is_super_admin: false, two_factor_enabled: false }),
        );
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    expect((await plainApp.request('/api/admin/integrations')).status).toBe(403);

    const staleTotpApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set(
          'session',
          sessionFor({}, new Date(Date.now() - 13 * 60 * 60_000).toISOString()),
        );
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    const staleRes = await staleTotpApp.request('/api/admin/integrations');
    expect(staleRes.status).toBe(403);
    expect(await staleRes.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });

    const adminApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set('session', sessionFor());
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    const badKind = await adminApp.request('/api/admin/integrations/unknown/disable', {
      method: 'POST',
    });
    expect(badKind.status).toBe(400);
    expect(await badKind.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
