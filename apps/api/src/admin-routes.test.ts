import { describe, expect, it } from 'vitest';
import { createMemoryRealtime, parseSseStream } from '@clinic-os/station/realtime';
import type { MiddlewareHandler } from 'hono';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { evalRunSummary } from './admin/eval-summary';
import { createApp } from './index';

function sessionFor(
  overrides: Partial<AuthenticatedContext['user']> = {},
  totpVerifiedAt: string | null = new Date().toISOString(),
): AuthenticatedContext {
  return {
    user: {
      id: '00000000-0000-4000-8000-000000000100',
      email: 'superadmin@example.test',
      full_name: 'Test Super Admin',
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

describe('admin routes unit tests (T-010)', () => {
  it('enforces 401/403 super-admin and TOTP 2FA gates across all /api/admin/* endpoints', async () => {
    const anonApp = createApp();
    for (const [method, path] of [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/clinics'],
      ['GET', '/api/admin/requests'],
      ['GET', '/api/admin/catalog'],
      ['POST', '/api/admin/plans'],
      ['PUT', '/api/admin/plans/00000000-0000-4000-8000-000000000001/docks/hello-dock'],
      ['GET', '/api/admin/system/drugs'],
      ['POST', '/api/admin/system/drugs/lists'],
      ['POST', '/api/admin/system/drugs/reviews'],
      ['GET', '/api/admin/system/ai-ops'],
    ] as const) {
      const res = await anonApp.request(path, { method });
      expect(res.status).toBe(401);
    }

    const plainUserApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set(
          'session',
          sessionFor({ is_super_admin: false, two_factor_enabled: false }),
        );
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    const rPlain = await plainUserApp.request('/api/admin/overview');
    expect(rPlain.status).toBe(403);
    expect(await rPlain.json()).toMatchObject({ code: 'FORBIDDEN' });

    const noTotpAdminApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set(
          'session',
          sessionFor({ is_super_admin: true, two_factor_enabled: false }),
        );
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    const rNoTotp = await noTotpAdminApp.request('/api/admin/clinics');
    expect(rNoTotp.status).toBe(403);
    expect(await rNoTotp.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });

    const staleTotpAdminApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set(
          'session',
          sessionFor(
            { is_super_admin: true, two_factor_enabled: true },
            new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
          ),
        );
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });
    const rStale = await staleTotpAdminApp.request('/api/admin/clinics');
    expect(rStale.status).toBe(403);
    expect(await rStale.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });

    const rStaleCatalog = await staleTotpAdminApp.request('/api/admin/catalog');
    expect(rStaleCatalog.status).toBe(403);
    expect(await rStaleCatalog.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });

    const rStaleDrugs = await staleTotpAdminApp.request('/api/admin/system/drugs');
    expect(rStaleDrugs.status).toBe(403);
    expect(await rStaleDrugs.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });

    const rStaleAiOps = await staleTotpAdminApp.request('/api/admin/system/ai-ops');
    expect(rStaleAiOps.status).toBe(403);
    expect(await rStaleAiOps.json()).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });
  });

  it('validates payloads and query params on T-039 catalog/plan/drug endpoints', async () => {
    const adminApp = createApp({
      auth: (async (c, next) => {
        (c as unknown as { set: (k: string, v: unknown) => void }).set('session', sessionFor());
        await next();
      }) as MiddlewareHandler<DockEnv>,
    });

    // Invalid planId UUID
    const badToggle = await adminApp.request('/api/admin/plans/not-a-uuid/docks/hello-dock', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(badToggle.status).toBe(400);
    expect(await badToggle.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    // No DB configured -> 503 on valid admin call
    const noDbCatalog = await adminApp.request('/api/admin/catalog');
    expect(noDbCatalog.status).toBe(503);

    const noDbCreatePlan = await adminApp.request('/api/admin/plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: 'growth_plus',
        name: 'Growth Plus',
        monthly_price_paise: 349900,
      }),
    });
    expect(noDbCreatePlan.status).toBe(503);

    // Invalid schedule param on drug master search
    const badSchedule = await adminApp.request('/api/admin/system/drugs?schedule=INVALID');
    expect(badSchedule.status).toBe(400);
    expect(await badSchedule.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    // Invalid page param on drug master search
    const badPage = await adminApp.request('/api/admin/system/drugs?page=0');
    expect(badPage.status).toBe(400);
    expect(await badPage.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    const noDbDrugs = await adminApp.request('/api/admin/system/drugs?q=dolo');
    expect(noDbDrugs.status).toBe(503);

    const noDbAiOps = await adminApp.request('/api/admin/system/ai-ops');
    expect(noDbAiOps.status).toBe(503);
  });

  it('evaluates T-021 scribe gate rules deterministically', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      dataset: 'owner_clips' as const,
      provider: 'vertex',
      ai_mode: 'vertex_mumbai' as const,
      cases: 10,
      tp: 24,
      fp: 1,
      fn: 1,
      predicted_rows: 25,
      hallucinated_rows: 0,
      pipeline_version: 'v1.0.0',
      report_sha256: 'a'.repeat(64),
      recorded_at: '2026-12-20T09:00:00Z',
    };
    const pass = evalRunSummary(base);
    expect(pass.passes_gate).toBe(true);
    expect(pass.f1).toBeCloseTo(0.96, 2);

    expect(evalRunSummary({ ...base, report_sha256: null }).passes_gate).toBe(false);
    expect(evalRunSummary({ ...base, hallucinated_rows: 1 }).passes_gate).toBe(false);
    expect(evalRunSummary({ ...base, dataset: 'synthetic_gold' }).passes_gate).toBe(false);
    expect(evalRunSummary({ ...base, ai_mode: 'dev_synthetic' }).passes_gate).toBe(false);
    expect(evalRunSummary({ ...base, provider: 'mock' }).passes_gate).toBe(false);
    expect(evalRunSummary({ ...base, tp: 10, fp: 4, fn: 4 }).passes_gate).toBe(false);
  });

  it('streams realtime events when published through the shared broker', async () => {
    const clinicId = '00000000-0000-4000-8000-0000000000a1';
    const realtime = createMemoryRealtime();
    const api = createApp({
      realtime,
      auth: async (c, next) => {
        c.set('clinic', { userId: '00000000-0000-4000-8000-0000000001a1', clinicId });
        await next();
      },
    });
    const ac = new AbortController();
    const res = await api.fetch(
      new Request('http://localhost/api/realtime/stream', { signal: ac.signal }),
    );
    expect(res.status).toBe(200);
    const stream = parseSseStream(res.body as ReadableStream<Uint8Array>, ac.signal);
    await realtime.publish(clinicId, {
      type: 'docks.updated',
      payload: { dock_id: 'hello-dock', enabled: true, enabled_docks: ['hello-dock'] },
    });
    const first = await stream.next();
    ac.abort();
    expect(first.value?.type).toBe('docks.updated');
    expect(first.value?.payload).toMatchObject({
      dock_id: 'hello-dock',
      enabled_docks: ['hello-dock'],
    });
  });
});
