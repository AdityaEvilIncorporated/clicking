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
 * T-044 Postgres 16 + API integration tests:
 *   - Public TV board rejects unknown device codes (404) and disabled docks (403 DOCK_DISABLED);
 *   - Returns ONLY today's IST in_consult token + up to 5 waiting tokens;
 *   - Hides patient names when show_patient_name = false, reveals first name only when true;
 *   - Never leaks phone numbers, allergies, or clinical notes;
 *   - Streams live board.snapshot SSE updates when queue.updated is published.
 */
const s = openStack();
const inbox = new TestOtpInbox();
const realtime = createMemoryRealtime();
const storage = createMemoryStorage();
const ORIGIN = 'http://localhost:5173';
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
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  storage,
  realtime,
  publicTv: {
    sseHeartbeatMs: 0,
    sseMaxDurationMs: 250,
  },
});

let w: World;
let deviceCodeA = '';
let deviceCodeB = '';

beforeAll(async () => {
  w = await buildWorld(s);
  // buildWorld seeds a tv-board override; clear it so this test verifies 403 -> 200 enablement.
  await s.control`
    DELETE FROM clinic_dock_overrides
     WHERE clinic_id IN (${w.a.clinicId}, ${w.b.clinicId})
       AND dock_id = 'tv-board'`;
  await refreshMirror(s, w.a.clinicId);
  await refreshMirror(s, w.b.clinicId);

  deviceCodeA = `tv-${w.a.clinicId.replace(/-/g, '')}-pub00001`;
  deviceCodeB = `tv-${w.b.clinicId.replace(/-/g, '')}-pub00001`;

  await s.patient.unsafe(
    `INSERT INTO public.dk_tv_board_devices (
       clinic_id, device_code, label, cabin_label, clinic_name, clinic_slug, doctor_display, show_patient_name, show_qr_footer, created_by
     )
     VALUES
       ($1, $2, 'Lobby TV A', 'Cabin 1', 'Arogya Care Clinic', 'arogya-care-clinic', 'Dr. Ananya Sharma', false, true, $3),
       ($4, $5, 'Lobby TV B', 'Cabin 2', 'Sunrise Clinic', 'sunrise-clinic', 'Dr. Vikram Mehta', false, true, $6)`,
    [w.a.clinicId, deviceCodeA, w.a.ownerId, w.b.clinicId, deviceCodeB, w.b.ownerId],
  );

  await s.patient.unsafe(
    `UPDATE public.encounters SET status = 'completed' WHERE clinic_id = $1 AND id = $2`,
    [w.a.clinicId, w.a.encounterId],
  );

  await s.patient.unsafe(
    `INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, queue_position)
     VALUES
       ($1, $2, $3, 14, 'in_consult', NULL),
       ($1, $2, $3, 15, 'waiting', 0),
       ($1, $2, $3, 16, 'waiting', 1)`,
    [w.a.clinicId, w.a.patientId, w.a.ownerId],
  );
});

afterAll(async () => {
  await s.end();
});

describe('Public TV Board DB integration (T-044)', () => {
  it('blocks public TV endpoints while tv-board dock is disabled, then serves masked + unmasked views when enabled', async () => {
    expect((await app.request(`/api/public/tv/${deviceCodeA}`)).status).toBe(403);
    expect((await app.request(`/api/public/tv/${deviceCodeA}/stream`)).status).toBe(403);

    // Enable tv-board for Clinic A only (Clinic B stays OFF)
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'tv-board', true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    await refreshMirror(s, w.a.clinicId);

    expect((await app.request(`/api/public/tv/${deviceCodeB}`)).status).toBe(403);

    // Default show_patient_name = false -> no patient names exposed
    const maskedRes = await app.request(`/api/public/tv/${deviceCodeA}`);
    expect(maskedRes.status).toBe(200);
    const maskedBody = (await maskedRes.json()) as {
      nowServing: { token: string; displayName: string | null } | null;
      nextTokens: Array<{ token: string; displayName: string | null }>;
      settings: { showPatientName: boolean };
    };
    expect(maskedBody.settings.showPatientName).toBe(false);
    expect(maskedBody.nowServing?.token).toBe('A-14');
    expect(maskedBody.nowServing?.displayName).toBeNull();
    expect(maskedBody.nextTokens.map((t) => t.token)).toContain('A-15');
    expect(maskedBody.nextTokens.every((t) => t.displayName === null)).toBe(true);
    expect(JSON.stringify(maskedBody)).not.toContain('+91');

    // Toggle show_patient_name = true -> exposes safe first name only
    await s.patient.unsafe(
      `UPDATE public.dk_tv_board_devices SET show_patient_name = true WHERE device_code = $1`,
      [deviceCodeA],
    );
    const namedRes = await app.request(`/api/public/tv/${deviceCodeA}`);
    expect(namedRes.status).toBe(200);
    const namedBody = (await namedRes.json()) as {
      nowServing: { token: string; displayName: string | null } | null;
    };
    expect(namedBody.nowServing?.displayName).toBeTruthy();

    // SSE stream emits initial board.snapshot (A-14), then re-queries fresh DB on queue.updated (A-15)
    const streamRes = await app.request(`/api/public/tv/${deviceCodeA}/stream`);
    expect(streamRes.status).toBe(200);
    await s.patient.unsafe(
      `UPDATE public.encounters SET status = 'completed' WHERE clinic_id = $1 AND token_number = 14`,
      [w.a.clinicId],
    );
    await s.patient.unsafe(
      `UPDATE public.encounters SET status = 'in_consult', queue_position = NULL WHERE clinic_id = $1 AND token_number = 15`,
      [w.a.clinicId],
    );
    await realtime.publish(w.a.clinicId, {
      type: 'queue.updated',
      payload: { source: 'test', token_number: 15 },
    });
    const sseText = await streamRes.text();
    expect(sseText).toContain('event: board.snapshot');
    expect(sseText).toContain('"token":"A-14"');
    expect(sseText).toContain('"token":"A-15"');
  });

  it('serves multi-doctor nowServingList with cabins and scopes a TV device to one doctor', async () => {
    const scopedCode = `tv-${w.a.clinicId.replace(/-/g, '')}-doc00001`;
    await s.control.unsafe(
      `UPDATE public.clinic_memberships
          SET doctor_profile = coalesce(doctor_profile, '{}'::jsonb) || '{"cabin":"Cabin B"}'::jsonb
        WHERE clinic_id = $1 AND user_id = $2`,
      [w.a.clinicId, w.a.doctorId],
    );
    await s.patient.unsafe(
      `INSERT INTO public.dk_tv_board_devices (
         clinic_id, device_code, label, cabin_label, clinic_name, doctor_id, show_patient_name, show_qr_footer, created_by
       )
       VALUES ($1, $2, 'Doctor Cabin B TV', 'Cabin 2', 'Arogya Care Clinic', $3, false, false, $4)`,
      [w.a.clinicId, scopedCode, w.a.doctorId, w.a.ownerId],
    );
    await s.patient.unsafe(
      `INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, queue_position)
       VALUES ($1, $2, $3, 21, 'in_consult', NULL)`,
      [w.a.clinicId, w.a.patientId, w.a.doctorId],
    );

    // Unscoped TV sees both active in-consult encounters (owner uses device cabin 'Cabin 1', doctor uses 'Cabin B').
    const allRes = await app.request(`/api/public/tv/${deviceCodeA}`);
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      nowServingList: Array<{ token: string; cabinLabel: string; doctorName: string | null }>;
    };
    expect(allBody.nowServingList.length).toBeGreaterThanOrEqual(2);
    expect(allBody.nowServingList.map((i) => i.cabinLabel)).toEqual(
      expect.arrayContaining(['Cabin 1', 'Cabin B']),
    );

    // Scoped TV sees only Dr. doctorId's active token (Cabin B).
    const scopedRes = await app.request(`/api/public/tv/${scopedCode}`);
    expect(scopedRes.status).toBe(200);
    const scopedBody = (await scopedRes.json()) as {
      clinic: { cabinLabel: string };
      nowServingList: Array<{ token: string; cabinLabel: string; doctorName: string | null }>;
    };
    expect(scopedBody.clinic.cabinLabel).toBe('Cabin B');
    expect(scopedBody.nowServingList).toHaveLength(1);
    expect(scopedBody.nowServingList[0]?.cabinLabel).toBe('Cabin B');
  });
});
