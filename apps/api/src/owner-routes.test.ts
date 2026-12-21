import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import type { MiddlewareHandler } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-0000000001a1';

function sessionAs(role: 'owner' | 'doctor' | 'receptionist' | 'nurse', clinicId = CLINIC_A) {
  const mw: MiddlewareHandler = async (c, next) => {
    const session: AuthenticatedContext = {
      user: {
        id: USER_A,
        email: 'synthetic.user@example.test',
        full_name: 'Test Member',
        is_super_admin: false,
        two_factor_enabled: false,
      },
      memberships: [
        {
          clinic_id: clinicId,
          clinic_name: 'Test Clinic',
          clinic_slug: 'test-clinic',
          city: 'Testpur',
          role,
        },
      ],
      activeClinicId: clinicId,
      activeRole: role,
    };
    c.set('session', session);
    c.set('clinic', { userId: USER_A, clinicId });
    c.set('role', role);
    await next();
  };
  return mw;
}

describe('owner overview & docks-plan API guards and validation (T-041)', () => {
  it('rejects unauthenticated callers with 401', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      storage: createMemoryStorage(),
    });
    for (const [method, path] of [
      ['GET', '/api/owner/docks-plan'],
      ['POST', '/api/owner/dock-requests'],
      ['GET', '/api/owner/overview'],
      ['PATCH', '/api/owner/digest'],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('enforces role gates: nurse cannot submit dock requests, non-owner cannot toggle digest', async () => {
    for (const role of ['nurse', 'receptionist'] as const) {
      const app = createApp({
        entitlements: createStaticEntitlements({ enabled: [] }),
        auth: sessionAs(role),
        storage: createMemoryStorage(),
      });
      const reqRes = await app.request('/api/owner/dock-requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dock_id: 'mini-pharmacy', note: 'Need pharmacy' }),
      });
      expect(reqRes.status, `${role} dock-requests`).toBe(403);
    }

    for (const role of ['doctor', 'receptionist', 'nurse'] as const) {
      const app = createApp({
        entitlements: createStaticEntitlements({ enabled: [] }),
        auth: sessionAs(role),
        storage: createMemoryStorage(),
      });
      const digestRes = await app.request('/api/owner/digest', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(digestRes.status, `${role} digest`).toBe(403);
    }
  });

  it('validates payloads with strict Zod schemas before touching DB', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('owner'),
      storage: createMemoryStorage(),
    });

    const badDockId = await app.request('/api/owner/dock-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dock_id: 'INVALID_DOCK!' }),
    });
    expect(badDockId.status).toBe(400);

    const extraFieldReq = await app.request('/api/owner/dock-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dock_id: 'mini-pharmacy', extra: 'nope' }),
    });
    expect(extraFieldReq.status).toBe(400);

    const badDigest = await app.request('/api/owner/digest', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: 'yes' }),
    });
    expect(badDigest.status).toBe(400);

    const extraDigestField = await app.request('/api/owner/digest', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, clinic_id: CLINIC_A }),
    });
    expect(extraDigestField.status).toBe(400);
  });
});
