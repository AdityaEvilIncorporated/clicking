import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import { normalizePublicCheckinPhone } from './checkin-public-routes';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';

describe('public QR self-check-in API routes (T-043)', () => {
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

  it('serves info, family chip lookup, and submit with SSE queue.updated event', async () => {
    const published: Array<{ clinicId: string; type: string; payload: Record<string, unknown> }> =
      [];
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: ['qr-checkin'] }),
      storage: createMemoryStorage(),
      publicCheckin: {
        lookupClinicBySlug: async (slug) =>
          slug === 'arogya-care-clinic'
            ? {
                id: CLINIC_A,
                name: 'Arogya Care Clinic',
                slug: 'arogya-care-clinic',
                city: 'Pune',
                state: 'Maharashtra',
                qr_checkin_enabled: true,
              }
            : null,
        lookupFamily: async () => [
          {
            id: '00000000-0000-4000-8000-000000000501',
            display_name: 'Ramesh',
            age_years: 48,
            sex: 'male',
          },
        ],
        submitCheckin: async () => ({
          encounter_id: '00000000-0000-4000-8000-000000000701',
          patient_id: '00000000-0000-4000-8000-000000000501',
          token_number: 18,
          waiting_ahead: 2,
          display_name: 'Ramesh',
        }),
        publishClinicEvent: async (_c, clinicId, event) => {
          published.push({ clinicId, type: event.type, payload: event.payload });
        },
      },
    });

    const info = await app.request('/api/public/checkin/arogya-care-clinic/info');
    expect(info.status).toBe(200);
    expect((await info.json()) as { clinic: { name: string } }).toMatchObject({
      clinic: { name: 'Arogya Care Clinic', slug: 'arogya-care-clinic' },
    });

    const lookup = await app.request('/api/public/checkin/arogya-care-clinic/lookup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '98201 44120' }),
    });
    expect(lookup.status).toBe(200);
    const lookupBody = (await lookup.json()) as {
      members: Array<{ displayName: string; ageYears: number }>;
    };
    expect(lookupBody.members).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000501',
        displayName: 'Ramesh',
        ageYears: 48,
        sex: 'male',
      },
    ]);

    const submit = await app.request('/api/public/checkin/arogya-care-clinic/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        phone: '98201 44120',
        patientId: '00000000-0000-4000-8000-000000000501',
        symptomChip: 'Fever',
        consentWhatsapp: true,
        consentAmbient: true,
        language: 'en',
      }),
    });
    expect(submit.status).toBe(201);
    const submitBody = (await submit.json()) as {
      token: string;
      tokenNumber: number;
      estimatedWaitMinutes: number;
    };
    expect(submitBody).toMatchObject({
      token: 'A-18',
      tokenNumber: 18,
      estimatedWaitMinutes: 16,
    });
    expect(published).toEqual([
      {
        clinicId: CLINIC_A,
        type: 'queue.updated',
        payload: {
          encounter_id: '00000000-0000-4000-8000-000000000701',
          patient_id: '00000000-0000-4000-8000-000000000501',
          token_number: 18,
          source: 'qr_checkin',
        },
      },
    ]);
  });

  it('validates missing patientId and fullName on submit with 400', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: ['qr-checkin'] }),
      storage: createMemoryStorage(),
      publicCheckin: {
        lookupClinicBySlug: async () => ({
          id: CLINIC_A,
          name: 'Arogya Care Clinic',
          slug: 'arogya-care-clinic',
          city: null,
          state: null,
          qr_checkin_enabled: true,
        }),
      },
    });

    const bad = await app.request('/api/public/checkin/arogya-care-clinic/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        phone: '9820144120',
        consentWhatsapp: true,
      }),
    });
    expect(bad.status).toBe(400);
  });

  it('rate-limits repeated /lookup and /submit calls with 429 RATE_LIMITED and Retry-After', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: ['qr-checkin'] }),
      storage: createMemoryStorage(),
      publicCheckin: {
        rateLimit: { lookupMax: 2, lookupWindowSeconds: 60, submitMax: 1, submitWindowSeconds: 60 },
        lookupClinicBySlug: async () => ({
          id: CLINIC_A,
          name: 'Arogya Care Clinic',
          slug: 'arogya-care-clinic',
          city: null,
          state: null,
          qr_checkin_enabled: true,
        }),
        lookupFamily: async () => [],
        submitCheckin: async () => ({
          encounter_id: '00000000-0000-4000-8000-000000000701',
          patient_id: '00000000-0000-4000-8000-000000000501',
          token_number: 19,
          waiting_ahead: 0,
          display_name: 'Sunita',
        }),
      },
    });

    const ipHeader = { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' };
    for (let i = 0; i < 2; i++) {
      const ok = await app.request('/api/public/checkin/arogya-care-clinic/lookup', {
        method: 'POST',
        headers: ipHeader,
        body: JSON.stringify({ phone: '9820144120' }),
      });
      expect(ok.status).toBe(200);
    }
    const blockedLookup = await app.request('/api/public/checkin/arogya-care-clinic/lookup', {
      method: 'POST',
      headers: ipHeader,
      body: JSON.stringify({ phone: '9820144120' }),
    });
    expect(blockedLookup.status).toBe(429);
    expect(blockedLookup.headers.get('retry-after')).toBeTruthy();
    expect((await blockedLookup.json()) as { code: string }).toMatchObject({
      code: 'RATE_LIMITED',
    });

    const firstSubmit = await app.request('/api/public/checkin/arogya-care-clinic/submit', {
      method: 'POST',
      headers: ipHeader,
      body: JSON.stringify({
        phone: '9820144120',
        fullName: 'Sunita Test',
        ageYears: 44,
        sex: 'female',
      }),
    });
    expect(firstSubmit.status).toBe(201);

    const blockedSubmit = await app.request('/api/public/checkin/arogya-care-clinic/submit', {
      method: 'POST',
      headers: ipHeader,
      body: JSON.stringify({
        phone: '9820144120',
        fullName: 'Sunita Test',
        ageYears: 44,
        sex: 'female',
      }),
    });
    expect(blockedSubmit.status).toBe(429);
    expect(blockedSubmit.headers.get('retry-after')).toBeTruthy();
  });
});
