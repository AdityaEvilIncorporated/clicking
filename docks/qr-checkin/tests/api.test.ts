import { createStaticEntitlements } from '@clinic-os/dock-sdk';
import { createDockRouter, type ClinicTxRunner } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION, type Role } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';
import { formatQueueToken, maskPhoneLast4, normalizeIndianPhone } from '../api/schemas';
import { manifest } from '../manifest';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-0000000001a1';

function mount(opts: { enabled?: string[]; role?: Role; rows?: unknown[] } = {}) {
  const app = new Hono<{
    Variables: {
      clinic: { clinicId: string; userId: string };
      role: Role;
      clinicDb: ClinicTxRunner;
    };
  }>();
  const fakeClinicDb: ClinicTxRunner = {
    async withClinic(_ctx, fn) {
      const tx = {
        execute: async () => opts.rows ?? [],
      } as unknown as Parameters<Parameters<ClinicTxRunner['withClinic']>[1]>[0];
      return fn(tx);
    },
  };
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
    c.set('role', opts.role ?? 'receptionist');
    c.set('clinicDb', fakeClinicDb);
    await next();
  });
  app.route(
    `/api/d/${manifest.id}`,
    createDockRouter(api, createStaticEntitlements({ enabled: opts.enabled ?? ['qr-checkin'] })),
  );
  return app;
}

describe('qr-checkin dock api & helpers', () => {
  it('normalizes 10-digit Indian mobile numbers and masks phone numbers', () => {
    expect(normalizeIndianPhone('98201 44120')).toBe('+919820144120');
    expect(normalizeIndianPhone('+91 90000 00111')).toBe('+919000000111');
    expect(normalizeIndianPhone('123')).toBeNull();
    expect(maskPhoneLast4('+919000000111')).toBe('••••••0111');
    expect(formatQueueToken('a', 18)).toBe('A-18');
    expect(formatQueueToken('A', 4)).toBe('A-04');
  });

  it('rejects requests when qr-checkin dock is disabled', async () => {
    const app = mount({ enabled: [] });
    const res = await app.request(`/api/d/${manifest.id}/qr-info`);
    expect(res.status).toBe(403);
  });

  it('returns qr-info and formatted submissions when enabled', async () => {
    const app = mount({
      rows: [
        {
          id: '00000000-0000-4000-8000-000000000901',
          status: 'unverified',
          full_name: 'Test Walk-in',
          age_years: 40,
          sex: 'female',
          phone: '+919000000101',
          symptom_chip: 'Fever',
          consent_whatsapp: true,
          consent_ambient: false,
          language: 'en',
          notice_version: CONSENT_NOTICE_VERSION,
          token_number: 18,
          queue_token_number: null,
          patient_id: null,
          patient_name: null,
          encounter_id: null,
          checked_in_at: '2026-12-21T10:00:00.000Z',
        },
      ],
    });
    const info = await app.request(`/api/d/${manifest.id}/qr-info`);
    expect(info.status).toBe(200);
    expect((await info.json()) as { dock: string }).toMatchObject({ dock: 'qr-checkin' });

    const subs = await app.request(`/api/d/${manifest.id}/submissions`);
    expect(subs.status).toBe(200);
    const body = (await subs.json()) as {
      submissions: Array<Record<string, unknown>>;
    };
    expect(body.submissions[0]).toMatchObject({
      status: 'unverified',
      checkinNumber: 'Q-18',
      queueToken: null,
      maskedPhone: '••••••0101',
      requestedWhatsapp: true,
      requestedAmbient: false,
    });
  });

  it('validates the confirm and dismiss input before touching the database', async () => {
    const app = mount();
    const post = (path: string, body: unknown) =>
      app.request(`/api/d/${manifest.id}/submissions/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const id = '00000000-0000-4000-8000-000000000901';
    expect((await post('not-a-uuid/confirm', {})).status).toBe(400);
    expect((await post(`${id}/confirm`, { patientId: null })).status).toBe(400);
    expect((await post('not-a-uuid/dismiss', {})).status).toBe(400);
    const missing = await post(`${id}/confirm`, {
      patientId: null,
      consents: { whatsapp_rx: false, ambient_recording: false },
    });
    expect(missing.status).toBe(404);
  });
});
