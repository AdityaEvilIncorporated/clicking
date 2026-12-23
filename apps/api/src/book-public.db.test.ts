import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';

/*
 * T-046 Postgres 16 + API integration tests for public online booking (/api/public/book/:slug/*):
 *   - 404 unknown slug, 403 DOCK_DISABLED while appointments dock is OFF;
 *   - lists open slots for next 7 IST days with zero patient PII;
 *   - atomically creates a public_web booking and rejects double-booking with 409 SLOT_TAKEN;
 *   - writes zero-PII audit_logs entry (`appointment.public_booked`).
 */
const s = openStack();
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: 'http://localhost:5173',
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: new TestOtpInbox(),
  storage: createMemoryStorage(),
  realtime: createMemoryRealtime(),
});

let w: World;
let clinicASlug = '';
let clinicBSlug = '';

beforeAll(async () => {
  w = await buildWorld(s);
  const rows = await s.control<{ id: string; slug: string }[]>`
    SELECT id, slug FROM clinics WHERE id IN (${w.a.clinicId}, ${w.b.clinicId})`;
  clinicASlug = rows.find((r) => r.id === w.a.clinicId)?.slug ?? '';
  clinicBSlug = rows.find((r) => r.id === w.b.clinicId)?.slug ?? '';

  // Seed daily active morning slot windows for Clinic A (all 7 days of week)
  for (let dow = 0; dow <= 6; dow += 1) {
    await s.patient`
      INSERT INTO dk_appointments_slots (
        clinic_id, doctor_id, doctor_name, specialty, day_of_week, start_time, end_time, slot_duration_mins
      )
      VALUES (${w.a.clinicId}, ${w.a.ownerId}, 'Dr. Ananya Sharma', 'General Medicine', ${dow}, '10:00', '12:00', 30)`;
  }
});

afterAll(async () => {
  await s.end();
});

describe('Public online booking DB integration (T-046)', () => {
  it('blocks when dock is off, lists open slots with zero PII, books atomically, and prevents double-booking', async () => {
    const missing = await app.request('/api/public/book/does-not-exist-999/info');
    expect(missing.status).toBe(404);

    const offRes = await app.request(`/api/public/book/${clinicASlug}/info`);
    expect(offRes.status).toBe(403);
    expect((await offRes.json()) as { code: string }).toMatchObject({ code: 'DOCK_DISABLED' });

    // Enable appointments for Clinic A only (Clinic B stays OFF)
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'appointments', true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    await refreshMirror(s, w.a.clinicId);

    const stillOffB = await app.request(`/api/public/book/${clinicBSlug}/info`);
    expect(stillOffB.status).toBe(403);

    const infoRes = await app.request(`/api/public/book/${clinicASlug}/info`);
    expect(infoRes.status).toBe(200);
    const infoBody = (await infoRes.json()) as {
      ok: boolean;
      clinic: { name: string };
      days: string[];
      slots: Array<{ doctorId: string; slotDate: string; slotTime: string }>;
    };
    expect(infoBody.ok).toBe(true);
    expect(infoBody.slots.length).toBeGreaterThan(0);
    const picked =
      infoBody.slots.find((slot) => slot.slotDate !== infoBody.days[0]) ?? infoBody.slots[0];
    expect(picked).toBeDefined();
    expect(JSON.stringify(infoBody)).not.toContain('phone');
    expect(JSON.stringify(infoBody)).not.toContain('allergies');

    const submitPayload = {
      doctorId: picked?.doctorId,
      slotDate: picked?.slotDate,
      slotTime: picked?.slotTime,
      patientPhone: '9820144120',
      patientName: 'Ramesh Synthetic',
    };

    const first = await app.request(`/api/public/book/${clinicASlug}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(submitPayload),
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { bookingId: string; status: string };
    expect(firstBody.status).toBe('booked');

    // Concurrent/duplicate booking on the exact same slot MUST fail with 409 SLOT_TAKEN
    const second = await app.request(`/api/public/book/${clinicASlug}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...submitPayload, patientPhone: '9820144199' }),
    });
    expect(second.status).toBe(409);
    expect((await second.json()) as { code: string }).toMatchObject({ code: 'SLOT_TAKEN' });

    // Booked slot must no longer appear in open slots list
    const afterInfo = await app.request(`/api/public/book/${clinicASlug}/info`);
    const afterBody = (await afterInfo.json()) as {
      slots: Array<{ slotDate: string; slotTime: string }>;
    };
    expect(
      afterBody.slots.some(
        (slot) => slot.slotDate === picked?.slotDate && slot.slotTime === picked?.slotTime,
      ),
    ).toBe(false);

    // Zero-PII audit log written
    const [audit] = await s.patient<
      { action: string; actor_user_id: string | null; metadata: Record<string, unknown> }[]
    >`
      SELECT action, actor_user_id, metadata
        FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND entity_id = ${firstBody.bookingId}`;
    expect(audit?.action).toBe('appointment.public_booked');
    expect(audit?.actor_user_id).toBeNull();
    expect(JSON.stringify(audit?.metadata)).not.toContain('Ramesh');
    expect(JSON.stringify(audit?.metadata)).not.toContain('9820144120');
  });
});
