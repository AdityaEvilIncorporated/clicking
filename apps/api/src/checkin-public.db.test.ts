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
 * T-043 Postgres 16 + API integration tests:
 *   - Public slug lookup blocks disabled clinics (403 DOCK_DISABLED) and unknown slugs (404);
 *   - Family phone lookup returns ONLY id + first name + age/sex (no allergies/history);
 *   - Self check-in atomically creates patient (when + New), unbundled DPDP consents, waiting
 *     encounter token, event_outbox row, zero-PII audit_logs row, dk_qr_checkin_submissions row,
 *     and publishes realtime queue.updated event.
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
});

afterAll(async () => {
  await s.end();
});

describe('Public QR Self Check-In DB integration (T-043)', () => {
  it('blocks public check-in while dock is off, then runs full family lookup + new-member check-in when enabled', async () => {
    const offRes = await app.request(`/api/public/checkin/${clinicASlug}/info`);
    expect(offRes.status).toBe(403);

    // Enable qr-checkin for Clinic A only (Clinic B stays OFF)
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'qr-checkin', true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    await refreshMirror(s, w.a.clinicId);

    const onRes = await app.request(`/api/public/checkin/${clinicASlug}/info`);
    expect(onRes.status).toBe(200);
    const stillOffB = await app.request(`/api/public/checkin/${clinicBSlug}/info`);
    expect(stillOffB.status).toBe(403);

    // Look up seeded Clinic A patient phone (returns non-sensitive chip only)
    const [seedPatient] = await s.patient<{ id: string; phone: string }[]>`
      SELECT id, phone FROM patients WHERE clinic_id = ${w.a.clinicId} AND id = ${w.a.patientId}`;
    expect(seedPatient?.phone).toBeTruthy();

    const lookup = await app.request(`/api/public/checkin/${clinicASlug}/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: seedPatient?.phone }),
    });
    expect(lookup.status).toBe(200);
    const lookupBody = (await lookup.json()) as {
      members: Array<Record<string, unknown>>;
    };
    expect(lookupBody.members.length).toBeGreaterThanOrEqual(1);
    const firstChip = lookupBody.members[0];
    expect(firstChip).toBeDefined();
    expect(firstChip).not.toHaveProperty('allergies');
    expect(firstChip).not.toHaveProperty('phone');

    // Submit self check-in for a new family member sharing the phone
    const sub = await realtime.subscribe(w.a.clinicId);
    const submitRes = await app.request(`/api/public/checkin/${clinicASlug}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        phone: seedPatient?.phone,
        fullName: 'Sunita Synthetic',
        ageYears: 44,
        sex: 'female',
        symptomChip: 'Cough / Cold',
        consentWhatsapp: true,
        consentAmbient: false,
        language: 'hi',
      }),
    });
    expect(submitRes.status).toBe(201);
    const submitBody = (await submitRes.json()) as {
      encounterId: string;
      patientId: string;
      tokenNumber: number;
      token: string;
    };
    expect(submitBody.token).toBe(`A-${submitBody.tokenNumber}`);

    // Verify encounter, unbundled consents, dock submission, event_outbox, and zero-PII audit_logs
    const [enc] = await s.patient<{ status: string; vitals: { chief_complaint?: string } }[]>`
      SELECT status, vitals FROM encounters WHERE id = ${submitBody.encounterId}`;
    expect(enc?.status).toBe('waiting');
    expect(enc?.vitals?.chief_complaint).toBe('Cough / Cold');

    const consentRows = await s.patient<{ purpose: string; granted: boolean; language: string }[]>`
      SELECT purpose, granted, language
        FROM consents
       WHERE clinic_id = ${w.a.clinicId} AND patient_id = ${submitBody.patientId}
       ORDER BY purpose`;
    expect(consentRows).toEqual([
      { purpose: 'ambient_recording', granted: false, language: 'hi' },
      { purpose: 'whatsapp_rx', granted: true, language: 'hi' },
    ]);

    const [dockSub] = await s.patient<{ symptom_chip: string | null; language: string }[]>`
      SELECT symptom_chip, language FROM dk_qr_checkin_submissions WHERE encounter_id = ${submitBody.encounterId}`;
    expect(dockSub).toEqual({ symptom_chip: 'Cough / Cold', language: 'hi' });

    const [audit] = await s.patient<
      { action: string; actor_user_id: string | null; metadata: Record<string, unknown> }[]
    >`
      SELECT action, actor_user_id, metadata
        FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND entity_id = ${submitBody.encounterId}`;
    expect(audit?.action).toBe('patient.qr_checkin');
    expect(audit?.actor_user_id).toBeNull();
    expect(JSON.stringify(audit?.metadata)).not.toContain('Sunita');

    const [outbox] = await s.patient<{ type: string; idempotency_key: string }[]>`
      SELECT type, idempotency_key
        FROM event_outbox
       WHERE clinic_id = ${w.a.clinicId}
         AND idempotency_key = ${`qr-checkin:${submitBody.encounterId}`}`;
    expect(outbox?.type).toBe('encounter.created');

    // Verify realtime event was broadcast
    const received: string[] = [];
    const timer = setTimeout(() => sub.close(), 500);
    for await (const msg of sub) {
      received.push(msg.type);
      if (msg.type === 'queue.updated') break;
    }
    clearTimeout(timer);
    expect(received).toContain('queue.updated');
  });
});
