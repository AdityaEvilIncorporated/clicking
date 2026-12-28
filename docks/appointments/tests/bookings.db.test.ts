import { createDockRouter, createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import { buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppointmentsApi } from '../api';

/*
 * T-162: reschedule + duration update, doctorName serialization, ad-hoc cancelled/no_show not
 * creating phantom slots, reopen + 409 slot_taken, and completed encounter reflection in schedule.
 */

const DOCK = 'appointments';
const s = openStack();
const owner = s.patient;
let w: World;

const futureDateIst = (offsetDays: number): string => {
  const istToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const parts = istToday.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
};

function makeApp(world: World) {
  const dockApi = createAppointmentsApi({
    publishClinicEvent: async () => undefined,
  });
  const hono = new Hono<DockEnv>();
  hono.use('*', async (c, next) => {
    c.set('clinic', { userId: world.a.ownerId, clinicId: world.a.clinicId });
    c.set('role', 'receptionist' satisfies Role);
    c.set('db', s.orm('patientApp'));
    c.set('clinicPeople', async () => [
      { id: world.a.doctorId, name: 'Dr. Synthetic Alpha', role: 'doctor' },
    ]);
    await next();
  });
  hono.route(
    '/api/d/appointments',
    createDockRouter(dockApi, createStaticEntitlements({ enabled: [DOCK] })),
  );
  return hono;
}

beforeAll(async () => {
  w = await buildWorld(s);
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${w.a.clinicId}, ${DOCK}, true, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
  await refreshMirror(s, w.a.clinicId);
});

afterAll(async () => {
  await s.end();
});

describe('appointments T-162 upgrades', () => {
  it('reschedules, updates durationMins, and populates doctorName on PATCH and check-in', async () => {
    const app = makeApp(w);
    const day1 = futureDateIst(3);
    const day2 = futureDateIst(4);

    const createRes = await app.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Reschedule Test',
        patientPhone: '9820144201',
        doctorId: w.a.doctorId,
        slotDate: day1,
        slotTime: '09:00',
        durationMins: 15,
        reason: 'Fever',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      booking: { id: string; doctorName: string | null; durationMins: number };
    };
    expect(created.booking.doctorName).toBe('Dr. Synthetic Alpha');

    const patchRes = await app.request(`/api/d/appointments/bookings/${created.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slotDate: day2,
        slotTime: '14:30',
        doctorId: w.a.doctorId,
        durationMins: 30,
        reason: 'Extended follow-up',
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      booking: {
        slotDate: string;
        slotTime: string;
        durationMins: number;
        doctorName: string | null;
        reason: string | null;
      };
    };
    expect(patched.booking).toMatchObject({
      slotDate: day2,
      slotTime: '14:30',
      durationMins: 30,
      doctorName: 'Dr. Synthetic Alpha',
      reason: 'Extended follow-up',
    });

    const checkInRes = await app.request(
      `/api/d/appointments/bookings/${created.booking.id}/check-in`,
      { method: 'POST' },
    );
    expect(checkInRes.status).toBe(200);
    const checkedIn = (await checkInRes.json()) as {
      encounterId: string;
      booking: { doctorName: string | null; status: string };
    };
    expect(checkedIn.booking.doctorName).toBe('Dr. Synthetic Alpha');

    // Mark the underlying encounter completed and confirm schedule reflects status = completed.
    await owner`UPDATE encounters SET status = 'completed', queue_position = NULL WHERE id = ${checkedIn.encounterId}`;
    const schedRes = await app.request(`/api/d/appointments/schedule?date=${day2}&view=day`);
    expect(schedRes.status).toBe(200);
    const sched = (await schedRes.json()) as {
      days: Array<{
        bookings: Array<{ id: string; status: string; encounterStatus: string | null }>;
      }>;
    };
    const match = sched.days[0]?.bookings.find((b) => b.id === created.booking.id);
    expect(match?.status).toBe('completed');
    expect(match?.encounterStatus).toBe('completed');
  });

  it('does not create phantom free slots for cancelled ad-hoc bookings, supports reopen & slot conflict', async () => {
    const app = makeApp(w);
    const day = futureDateIst(5);

    const createRes = await app.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Cancel Phantom Test',
        patientPhone: '9820144202',
        doctorId: w.a.doctorId,
        slotDate: day,
        slotTime: '18:15',
        durationMins: 15,
      }),
    });
    expect(createRes.status).toBe(201);
    const first = (await createRes.json()) as { booking: { id: string } };

    // Cancel the ad-hoc booking.
    const cancelRes = await app.request(`/api/d/appointments/bookings/${first.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(cancelRes.status).toBe(200);

    // Schedule must NOT expose 18:15 as a phantom slot, yet keeps it in day.bookings.
    const schedRes = await app.request(`/api/d/appointments/schedule?date=${day}&view=day`);
    expect(schedRes.status).toBe(200);
    const sched = (await schedRes.json()) as {
      days: Array<{
        slots: Array<{ slotTime: string }>;
        bookings: Array<{ id: string; status: string }>;
      }>;
    };
    expect(sched.days[0]?.slots.some((sl) => sl.slotTime === '18:15')).toBe(false);
    expect(sched.days[0]?.bookings.find((b) => b.id === first.booking.id)?.status).toBe(
      'cancelled',
    );

    // Reopen works while free.
    const reopenOk = await app.request(`/api/d/appointments/bookings/${first.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'booked' }),
    });
    expect(reopenOk.status).toBe(200);

    // Mark no_show, let another booking take 18:15, then confirm reopen returns 409 slot_taken.
    expect(
      (
        await app.request(`/api/d/appointments/bookings/${first.booking.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'no_show' }),
        })
      ).status,
    ).toBe(200);

    const blockerRes = await app.request('/api/d/appointments/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patientName: 'Blocker Patient',
        patientPhone: '9820144203',
        doctorId: w.a.doctorId,
        slotDate: day,
        slotTime: '18:15',
        durationMins: 15,
      }),
    });
    expect(blockerRes.status).toBe(201);

    const reopenConflict = await app.request(`/api/d/appointments/bookings/${first.booking.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'booked' }),
    });
    expect(reopenConflict.status).toBe(409);
    expect(await reopenConflict.json()).toMatchObject({ error: 'slot_taken' });
  });
});
