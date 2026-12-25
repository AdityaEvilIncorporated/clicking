import { createDockRouter, createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppointmentsApi } from '../api';

/*
 * Cross-clinic isolation for every dk_appointments_* table (AGENTS A1.2) plus full end-to-end
 * check-in lifecycle test (atomic IST token allocation, encounter.created outbox, queue.updated SSE,
 * zero-PII audit_logs, and double-booking protection).
 */

const DOCK = 'appointments';
const TABLES = ['dk_appointments_slots', 'dk_appointments_bookings'] as const;
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;

const tomorrowIst = (): string => {
  const istToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const parts = istToday.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
};

beforeAll(async () => {
  w = await buildWorld(s);
  for (const [clinicId, docName, patientName, phone] of [
    [w.a.clinicId, 'Dr. Alpha Synthetic', 'Patient A', '+919000000301'],
    [w.b.clinicId, 'Dr. Beta Synthetic', 'Patient B', '+919000000302'],
  ] as const) {
    await owner.unsafe(
      `INSERT INTO public.dk_appointments_slots (clinic_id, doctor_name, specialty, day_of_week, start_time, end_time, slot_duration_mins)
       VALUES ($1, $2, 'General Medicine', 1, '10:00', '12:00', 30)`,
      [clinicId, docName],
    );
    await owner.unsafe(
      `INSERT INTO public.dk_appointments_bookings (clinic_id, patient_name, patient_phone, slot_date, slot_time, duration_mins, status, source)
       VALUES ($1, $2, $3, $4::date, '10:00', 30, 'booked', 'clinic')`,
      [clinicId, patientName, phone, tomorrowIst()],
    );
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (table: string, ctx: { userId: string; clinicId: string }) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n,
  );

describe('dk_appointments_* isolation & lifecycle', () => {
  it('forces RLS with strictly dock_isolation and migration_owner policies on all dock tables', async () => {
    for (const table of TABLES) {
      const [t] =
        await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
      expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await owner<{ policyname: string }[]>`
        SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
      expect(policies.map((p) => p.policyname)).toEqual([
        'dock_isolation',
        'migration_owner',
        ...(table === 'dk_appointments_bookings' ? ['owner_download'] : []),
      ]);
    }
  });

  it('denies access entirely while the clinic lacks the appointments dock', async () => {
    for (const table of TABLES) {
      expect(await countAs(table, asA())).toBe(0);
    }
    const insSlot = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.dk_appointments_slots (clinic_id, doctor_name, day_of_week, start_time, end_time, slot_duration_mins)
         VALUES ($1, 'Denied', 1, '10:00', '11:00', 15)`,
        [w.a.clinicId],
      ),
    );
    expect(insSlot.code).toBe('42501');
  });

  it('isolates Clinic A from Clinic B rows when enabled', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      slots: await q.unsafe(`SELECT clinic_id FROM public.dk_appointments_slots`),
      bookings: await q.unsafe(`SELECT clinic_id FROM public.dk_appointments_bookings`),
      insB: await attempt(
        q,
        `INSERT INTO public.dk_appointments_bookings (clinic_id, patient_name, patient_phone, slot_date, slot_time, duration_mins)
         VALUES ($1, 'Hijack', '+919000000399', $2::date, '11:30', 30)`,
        [w.b.clinicId, tomorrowIst()],
      ),
      updB: await attempt(
        q,
        `UPDATE public.dk_appointments_bookings SET status = 'cancelled' WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delB: await attempt(q, `DELETE FROM public.dk_appointments_bookings WHERE clinic_id = $1`, [
        w.b.clinicId,
      ]),
    }));

    expect(res.slots.length).toBeGreaterThan(0);
    expect(res.slots.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.bookings.length).toBeGreaterThan(0);
    expect(res.bookings.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
  });

  it('books, rejects double-booking, checks in to queue with outbox + SSE, and patches status via API', async () => {
    const publishedEvents: Array<{ clinicId: string; type: string }> = [];
    const dockApi = createAppointmentsApi({
      publishClinicEvent: async (clinicId, event) => {
        publishedEvents.push({ clinicId, type: event.type });
      },
    });
    const hono = new Hono<DockEnv>();
    hono.use('*', async (c, next) => {
      c.set('clinic', { userId: w.a.ownerId, clinicId: w.a.clinicId });
      c.set('role', 'receptionist' satisfies Role);
      c.set('db', s.orm('patientApp'));
      await next();
    });
    hono.route(
      '/api/d/appointments',
      createDockRouter(dockApi, createStaticEntitlements({ enabled: [DOCK] })),
    );

    const slotDate = tomorrowIst();
    const createRes = await hono.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Sunita Synthetic',
        patientPhone: '9820144120',
        slotDate,
        slotTime: '11:00',
        durationMins: 30,
        reason: 'Follow-up check',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { booking: { id: string; whatsappUrl: string } };
    expect(created.booking.whatsappUrl).toContain('https://wa.me/919820144120?text=');

    // Double booking same slot must return 409
    const dupRes = await hono.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Duplicate Attempt',
        patientPhone: '9820144121',
        slotDate,
        slotTime: '11:00',
        durationMins: 30,
      }),
    });
    expect(dupRes.status).toBe(409);

    // Check in to queue in 1 click
    const checkInRes = await hono.request(
      `/api/d/appointments/bookings/${created.booking.id}/check-in`,
      {
        method: 'POST',
      },
    );
    expect(checkInRes.status).toBe(200);
    const checkedIn = (await checkInRes.json()) as {
      encounterId: string;
      tokenNumber: number;
      booking: { status: string; encounterId: string };
    };
    expect(checkedIn.tokenNumber).toBeGreaterThan(0);
    expect(checkedIn.booking.status).toBe('checked_in');
    expect(publishedEvents).toEqual([{ clinicId: w.a.clinicId, type: 'queue.updated' }]);

    const [outbox] = await owner<{ type: string }[]>`
      SELECT type FROM event_outbox
       WHERE clinic_id = ${w.a.clinicId}
         AND idempotency_key = ${`appt-checkin:${created.booking.id}`}`;
    expect(outbox?.type).toBe('encounter.created');

    const [audit] = await owner<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId}
         AND entity_id = ${created.booking.id}
         AND action = 'appointment.checked_in'`;
    expect(JSON.stringify(audit?.metadata)).not.toContain('Sunita');

    // Checked-in booking must reject reverting status or moving its slot (409 invalid_transition).
    for (const invalidPatch of [
      { status: 'booked' },
      { status: 'cancelled' },
      { status: 'no_show' },
      { slotTime: '12:00' },
    ]) {
      const blocked = await hono.request(`/api/d/appointments/bookings/${created.booking.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalidPatch),
      });
      expect(blocked.status).toBe(409);
      expect((await blocked.json()) as { error: string }).toMatchObject({
        error: 'invalid_transition',
      });
    }

    // Completing a checked-in booking succeeds, and subsequent status changes are blocked.
    const completeRes = await hono.request(`/api/d/appointments/bookings/${created.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });
    expect(completeRes.status).toBe(200);
    const reopenRes = await hono.request(`/api/d/appointments/bookings/${created.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'booked' }),
    });
    expect(reopenRes.status).toBe(409);

    // Patch status -> no_show on a new booking
    const secondRes = await hono.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'NoShow Synthetic',
        patientPhone: '9820144122',
        slotDate,
        slotTime: '11:30',
        durationMins: 30,
      }),
    });
    const second = (await secondRes.json()) as { booking: { id: string } };
    const patchRes = await hono.request(`/api/d/appointments/bookings/${second.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'no_show' }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { booking: { status: string } }).booking.status).toBe(
      'no_show',
    );
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    for (const table of TABLES) {
      expect(await countAs(table, asA())).toBe(0);
    }
  });
});
