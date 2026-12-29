import { createDockRouter, createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';
import {
  buildWhatsAppConfirmationUrl,
  expandTimeWindow,
  formatTime12h,
  normalizeAppointmentPhone,
} from '../api/schemas';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function appWith(enabled: string[], signedIn = true, role: Role = 'receptionist') {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (signedIn) {
      c.set('clinic', ctx);
      c.set('role', role);
    }
    await next();
  });
  app.route('/api/d/appointments', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}

describe('appointments api', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await appWith([]).request('/api/d/appointments');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'appointments' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect((await appWith(['appointments'], false).request('/api/d/appointments')).status).toBe(
      401,
    );
  });

  it('answers when the dock is enabled', async () => {
    const res = await appWith(['appointments']).request('/api/d/appointments');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'appointments', ok: true });
  });

  it('validates schedule query parameters and booking payloads', async () => {
    const badSchedule = await appWith(['appointments']).request(
      '/api/d/appointments/schedule?date=not-a-date',
    );
    expect(badSchedule.status).toBe(400);

    const badBooking = await appWith(['appointments']).request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Test',
        patientPhone: '12345',
        slotDate: '2026-12-22',
        slotTime: '10:30',
      }),
    });
    expect(badBooking.status).toBe(400);

    const badCheckinId = await appWith(['appointments']).request(
      '/api/d/appointments/bookings/not-a-uuid/check-in',
      { method: 'POST' },
    );
    expect(badCheckinId.status).toBe(400);

    const badPatch = await appWith(['appointments']).request(
      '/api/d/appointments/bookings/00000000-0000-4000-8000-000000000001',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(badPatch.status).toBe(400);

    const badDuration = await appWith(['appointments']).request(
      '/api/d/appointments/bookings/00000000-0000-4000-8000-000000000001',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ durationMins: 2 }),
      },
    );
    expect(badDuration.status).toBe(400);
  });

  it('formats time windows, Indian phones, and wa.me confirmation links deterministically', () => {
    expect(normalizeAppointmentPhone('98201 44120')).toBe('+919820144120');
    expect(normalizeAppointmentPhone('+919000000201')).toBe('+919000000201');
    expect(normalizeAppointmentPhone('123')).toBeNull();
    expect(formatTime12h('00:15')).toBe('12:15 AM');
    expect(formatTime12h('17:30')).toBe('05:30 PM');
    expect(expandTimeWindow('10:00', '11:00', 30)).toEqual(['10:00', '10:30']);
    const wa = buildWhatsAppConfirmationUrl({
      phone: '+919000000201',
      patientName: 'Ramesh Verma',
      slotDate: '2026-12-22',
      slotTime: '10:30',
      doctorName: 'Dr. Ananya Sharma',
    });
    expect(wa).toContain('https://wa.me/919000000201?text=');
    expect(decodeURIComponent(wa)).toContain('10:30 AM');
  });
});
