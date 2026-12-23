import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import type { MiddlewareHandler } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const CLINIC_B = '00000000-0000-4000-8000-0000000000b1';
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

describe('patients & settings API guards and signature storage (T-026)', () => {
  it('rejects unauthenticated callers with 401', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      storage: createMemoryStorage(),
    });
    for (const [method, path] of [
      ['GET', '/api/patients'],
      ['POST', '/api/patients/search'],
      ['GET', `/api/patients/${CLINIC_A}`],
      ['POST', `/api/patients/${CLINIC_A}/queue`],
      ['GET', '/api/settings'],
      ['PUT', '/api/settings'],
      ['GET', '/api/audit-logs'],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('enforces role gates on settings writes, invites, and DPDP deletion', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('receptionist'),
      storage: createMemoryStorage(),
    });

    const putSettings = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ practice_type: 'polyclinic' }),
    });
    expect(putSettings.status).toBe(403);

    const invite = await app.request('/api/settings/staff/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'staff@example.test',
        full_name: 'Test Nurse',
        role: 'nurse',
      }),
    });
    expect(invite.status).toBe(403);

    const member = `/api/settings/staff/members/${CLINIC_A}`;
    expect((await app.request(member, { method: 'DELETE' })).status).toBe(403);
    const changeRole = await app.request(member, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'owner' }),
    });
    expect(changeRole.status).toBe(403);

    const delPatient = await app.request(`/api/patients/${CLINIC_A}`, { method: 'DELETE' });
    expect(delPatient.status).toBe(403);

    const uploadSig = await app.request('/api/settings/signature', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array([137, 80, 78, 71]),
    });
    expect(uploadSig.status).toBe(403);
  });

  it('validates UUID path params before querying', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('owner'),
      storage: createMemoryStorage(),
    });
    for (const [method, path] of [
      ['GET', '/api/patients/not-a-uuid'],
      ['POST', '/api/patients/not-a-uuid/queue'],
      ['GET', '/api/patients/not-a-uuid/export'],
      ['DELETE', '/api/patients/not-a-uuid'],
      ['DELETE', '/api/settings/staff/invites/not-a-uuid'],
      ['DELETE', '/api/settings/staff/members/not-a-uuid'],
      ['PATCH', '/api/settings/staff/members/not-a-uuid'],
      // A doctor needs registration details, so an empty profile is refused before any query.
      ['PATCH', `/api/settings/staff/members/${CLINIC_A}`],
    ] as const) {
      const res = await app.request(path, {
        method,
        ...(method === 'PATCH' ? { body: JSON.stringify({ role: 'doctor' }) } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(400);
    }
  });

  it('stores and serves doctor signatures via ObjectStorage with clinic-scoped keys', async () => {
    const storage = createMemoryStorage();
    const appA = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('owner', CLINIC_A),
      storage,
    });
    const appB = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('owner', CLINIC_B),
      storage,
    });

    // Rejects unsupported MIME type (e.g. SVG could execute scripts)
    const badMime = await appA.request('/api/settings/signature', {
      method: 'POST',
      headers: { 'content-type': 'image/svg+xml' },
      body: '<svg/>',
    });
    expect(badMime.status).toBe(400);

    // Rejects oversized files (> 512 KB)
    const tooBig = await appA.request('/api/settings/signature', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(512 * 1024 + 1),
    });
    expect(tooBig.status).toBe(413);

    // Multipart upload works cleanly
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const form = new FormData();
    form.set('file', new File([pngBytes], 'sig.png', { type: 'image/png' }));
    const ok = await appA.request('/api/settings/signature', { method: 'POST', body: form });
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { key: string; signature_url: string; size: number };
    expect(body.key).toMatch(new RegExp(`^clinics/${CLINIC_A}/signatures/${USER_A}-.+\\.png$`));
    expect(body.size).toBe(pngBytes.byteLength);
    expect(() => new URL(body.signature_url)).not.toThrow();

    // Clinic A can read its own signature back
    const fetchOwn = await appA.request(
      `/api/settings/signature?key=${encodeURIComponent(body.key)}`,
    );
    expect(fetchOwn.status).toBe(200);
    expect(fetchOwn.headers.get('content-type')).toBe('image/png');
    expect(fetchOwn.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await fetchOwn.arrayBuffer())).toEqual(pngBytes);

    // Clinic B cannot read Clinic A's signature key
    const fetchCross = await appB.request(
      `/api/settings/signature?key=${encodeURIComponent(body.key)}`,
    );
    expect(fetchCross.status).toBe(403);
  });

  it('fails closed in production when GCS credentials are missing', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('owner', CLINIC_A),
      authEnv: {
        BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
        BETTER_AUTH_URL: 'https://api.example.test',
        WEB_ORIGIN: 'https://app.example.test',
        APP_ENV: 'production',
        AUTH_OTP_PROVIDER: 'none',
      },
    });
    const res = await app.request('/api/settings/signature', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array([137, 80, 78, 71]),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'STORAGE_NOT_CONFIGURED' });
  });
});
