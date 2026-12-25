import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import {
  normalizePublicCheckinPhone,
  type PublicCheckinRouteOptions,
  type PublicSubmitInput,
} from './checkin-public-routes';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';

describe('public QR self-check-in API routes (T-043, T-081)', () => {
  it('normalizes 10-digit Indian mobiles and rejects malformed numbers', () => {
    expect(normalizePublicCheckinPhone('98201 44120')).toBe('+919820144120');
    expect(normalizePublicCheckinPhone('+919000000101')).toBe('+919000000101');
    expect(normalizePublicCheckinPhone('12345')).toBeNull();
  });

  it('returns 404 for unknown slug and 403 DOCK_DISABLED when qr-checkin is off', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      storage: createMemoryStorage(),
      publicCheckin: {
        lookupClinicBySlug: async (slug) =>
          slug === 'disabled-clinic'
            ? {
                id: CLINIC_A,
                name: 'Disabled Clinic',
                slug: 'disabled-clinic',
                city: 'Pune',
                state: 'MH',
                qr_checkin_enabled: false,
              }
            : null,
      },
    });

    const missing = await app.request('/api/public/checkin/no-such-clinic/info');
    expect(missing.status).toBe(404);

    const disabled = await app.request('/api/public/checkin/disabled-clinic/info');
    expect(disabled.status).toBe(403);
    expect((await disabled.json()) as { code: string }).toMatchObject({ code: 'DOCK_DISABLED' });
  });

  const clinic = {
    id: CLINIC_A,
    name: 'Arogya Care Clinic',
    slug: 'arogya-care-clinic',
    city: 'Pune',
    state: 'Maharashtra',
    qr_checkin_enabled: true,
  };
  const base = '/api/public/checkin/arogya-care-clinic';
  const post = (body: unknown, ip = '203.0.113.10') => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify(body),
  });
  const visitor = { phone: '98201 44120', fullName: 'Test Walk-in' };

  function makeApp(publicCheckin: PublicCheckinRouteOptions = {}) {
    return createApp({
      entitlements: createStaticEntitlements({ enabled: ['qr-checkin'] }),
      storage: createMemoryStorage(),
      publicCheckin: {
        lookupClinicBySlug: async (slug) => (slug === clinic.slug ? clinic : null),
        submitCheckin: async () => ({ token_number: 7, waiting_ahead: 2 }),
        ...publicCheckin,
      },
    });
  }

  it('serves info, stores what the visitor typed, and publishes an event without ids', async () => {
    const stored: PublicSubmitInput[] = [];
    const published: unknown[] = [];
    const app = makeApp({
      submitCheckin: async (input) => {
        stored.push(input);
        return { token_number: 7, waiting_ahead: 2 };
      },
      publishClinicEvent: async (_c, clinicId, event) => {
        published.push({ clinicId, ...event });
      },
    });

    const info = await app.request(`${base}/info`);
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({
      clinic: { name: 'Arogya Care Clinic', slug: 'arogya-care-clinic' },
    });

    const submit = await app.request(
      `${base}/submit`,
      post({ ...visitor, symptomChip: 'Fever', consentWhatsapp: true }),
    );
    expect(submit.status).toBe(201);
    // The whole body: no patient id, visit id or name.
    expect(await submit.json()).toEqual({
      ok: true,
      tokenNumber: 7,
      token: 'Q-7',
      waitingAhead: 2,
      estimatedWaitMinutes: 16,
    });
    expect(stored).toEqual([
      {
        clinicId: CLINIC_A,
        phone: '+919820144120',
        fullName: 'Test Walk-in',
        ageYears: null,
        sex: null,
        symptomChip: 'Fever',
        consentWhatsapp: true,
        consentAmbient: false,
        language: 'en',
        noticeVersion: null,
      },
    ]);
    expect(published).toEqual([
      { clinicId: CLINIC_A, type: 'queue.updated', payload: { source: 'qr_checkin' } },
    ]);
  });

  it.each([
    ['the notice in use', CONSENT_NOTICE_VERSION, CONSENT_NOTICE_VERSION],
    ['an older notice', '2026-12-v1', '2026-12-v1'],
    ['an empty version', '', null],
    ['no version', undefined, null],
  ])('checks the visitor in and passes on %s (T-138)', async (_, noticeVersion, passed) => {
    const stored: PublicSubmitInput[] = [];
    const app = makeApp({
      submitCheckin: async (input) => {
        stored.push(input);
        return { token_number: 7, waiting_ahead: 2 };
      },
    });
    const res = await app.request(`${base}/submit`, post({ ...visitor, noticeVersion }));
    expect(res.status).toBe(201);
    expect(stored.map((i) => i.noticeVersion)).toEqual([passed]);
  });

  it('has no phone lookup route', async () => {
    const app = makeApp();
    const res = await app.request(`${base}/lookup`, post({ phone: visitor.phone }));
    expect(res.status).toBe(404);
  });

  it('needs a typed name and refuses a patient id', async () => {
    const app = makeApp();
    const noName = await app.request(`${base}/submit`, post({ phone: visitor.phone }));
    expect(noName.status).toBe(400);
    const withId = await app.request(
      `${base}/submit`,
      post({ ...visitor, patientId: '00000000-0000-4000-8000-000000000501' }),
    );
    expect(withId.status).toBe(400);
  });

  it('rate-limits one address without blocking another', async () => {
    const app = makeApp({ rateLimit: { submitMax: 1, submitWindowSeconds: 60 } });
    expect((await app.request(`${base}/submit`, post(visitor))).status).toBe(201);
    const blocked = await app.request(`${base}/submit`, post(visitor));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect(await blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect((await app.request(`${base}/submit`, post(visitor, '203.0.113.11'))).status).toBe(201);
  });

  it('rate-limits a clinic across addresses, and bad requests do not use up its allowance', async () => {
    let stored = 0;
    const app = makeApp({
      rateLimit: { clinicMax: 2, clinicWindowSeconds: 60 },
      submitCheckin: async () => ({ token_number: ++stored, waiting_ahead: 0 }),
    });
    const bad = await app.request(`${base}/submit`, post({ phone: visitor.phone }, '203.0.113.1'));
    expect(bad.status).toBe(400);
    const statuses: number[] = [];
    for (const n of [2, 3, 4]) {
      statuses.push((await app.request(`${base}/submit`, post(visitor, `203.0.113.${n}`))).status);
    }
    expect(statuses).toEqual([201, 201, 429]);
    expect(stored).toBe(2);
  });
});
