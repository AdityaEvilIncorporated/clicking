import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import { normalizePublicBookPhone } from './book-public-routes';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const DOC_A = '00000000-0000-4000-8000-000000000d01';

describe('public online booking API routes (T-046)', () => {
  it('normalizes 10-digit Indian WhatsApp mobiles and rejects invalid values', () => {
    expect(normalizePublicBookPhone('98201 44120')).toBe('+919820144120');
    expect(normalizePublicBookPhone('+919000000201')).toBe('+919000000201');
    expect(normalizePublicBookPhone('12345')).toBeNull();
  });

  it('returns 404 for unknown slug and 403 DOCK_DISABLED when appointments is off', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      storage: createMemoryStorage(),
      publicBook: {
        lookupClinicBySlug: async (slug) =>
          slug === 'disabled-clinic'
            ? { id: CLINIC_A, name: 'Disabled Clinic', slug, city: 'Pune', state: 'MH' }
            : null,
        listOpenSlots: async () => {
          const err = new Error('appointments dock is not enabled') as Error & { code?: string };
          err.code = '42501';
          throw err;
        },
      },
    });

    const missing = await app.request('/api/public/book/no-such-clinic/info');
    expect(missing.status).toBe(404);

    const disabled = await app.request('/api/public/book/disabled-clinic/info');
    expect(disabled.status).toBe(403);
    expect((await disabled.json()) as { code: string }).toMatchObject({ code: 'DOCK_DISABLED' });
  });

  it('serves open slots with zero patient PII and books a slot atomically', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: ['appointments'] }),
      storage: createMemoryStorage(),
      publicBook: {
        lookupClinicBySlug: async () => ({
          id: CLINIC_A,
          name: 'Arogya Care Clinic',
          slug: 'arogya-care-clinic',
          city: 'Pune',
          state: 'Maharashtra',
        }),
        listOpenSlots: async () => [
          {
            doctor_id: DOC_A,
            doctor_name: 'Dr. Ananya Sharma',
            specialty: 'General Medicine',
            slot_date: '2026-12-22',
            slot_time: '10:30:00',
            duration_mins: 30,
          },
        ],
        createBooking: async (input) => ({
          booking_id: '00000000-0000-4000-8000-000000000801',
          doctor_id: input.doctorId,
          doctor_name: 'Dr. Ananya Sharma',
          slot_date: input.slotDate,
          slot_time: input.slotTime,
          duration_mins: 30,
          status: 'booked',
        }),
      },
    });

    const info = await app.request('/api/public/book/arogya-care-clinic/info');
    expect(info.status).toBe(200);
    const infoBody = (await info.json()) as {
      clinic: { name: string };
      days: string[];
      slots: Array<Record<string, unknown>>;
    };
    expect(infoBody.clinic.name).toBe('Arogya Care Clinic');
    expect(infoBody.days).toEqual(['2026-12-22']);
    expect(infoBody.slots[0]).not.toHaveProperty('patientName');
    expect(infoBody.slots[0]).not.toHaveProperty('patientPhone');

    const submit = await app.request('/api/public/book/arogya-care-clinic/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        doctorId: DOC_A,
        slotDate: '2026-12-22',
        slotTime: '10:30',
        patientPhone: '98201 44120',
      }),
    });
    expect(submit.status).toBe(201);
    expect((await submit.json()) as Record<string, unknown>).toMatchObject({
      ok: true,
      bookingId: '00000000-0000-4000-8000-000000000801',
      doctorName: 'Dr. Ananya Sharma',
      slotTimeLabel: '10:30 AM',
      status: 'booked',
    });
  });

  it('returns 409 SLOT_TAKEN on double-booking and 429 RATE_LIMITED when throttled', async () => {
    let calls = 0;
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: ['appointments'] }),
      storage: createMemoryStorage(),
      publicBook: {
        rateLimit: { submitMax: 2, submitWindowSeconds: 60 },
        lookupClinicBySlug: async () => ({
          id: CLINIC_A,
          name: 'Arogya Care Clinic',
          slug: 'arogya-care-clinic',
          city: null,
          state: null,
        }),
        createBooking: async (input) => {
          calls += 1;
          if (calls === 2) {
            const err = new Error('duplicate') as Error & { code?: string };
            err.code = '23505';
            throw err;
          }
          return {
            booking_id: '00000000-0000-4000-8000-000000000802',
            doctor_id: input.doctorId,
            doctor_name: 'Dr. Ananya Sharma',
            slot_date: input.slotDate,
            slot_time: input.slotTime,
            duration_mins: 30,
            status: 'booked',
          };
        },
      },
    });

    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.44' };
    const payload = JSON.stringify({
      doctorId: DOC_A,
      slotDate: '2026-12-22',
      slotTime: '11:00',
      patientPhone: '9820144120',
    });

    expect(
      (
        await app.request('/api/public/book/arogya-care-clinic/submit', {
          method: 'POST',
          headers,
          body: payload,
        })
      ).status,
    ).toBe(201);

    const conflict = await app.request('/api/public/book/arogya-care-clinic/submit', {
      method: 'POST',
      headers,
      body: payload,
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()) as { code: string }).toMatchObject({ code: 'SLOT_TAKEN' });

    const limited = await app.request('/api/public/book/arogya-care-clinic/submit', {
      method: 'POST',
      headers,
      body: payload,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });
});
