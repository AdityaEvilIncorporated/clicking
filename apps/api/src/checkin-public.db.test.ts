import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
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
 * T-043 / T-081 Postgres 16 + API integration tests for the public QR check-in:
 *   - blocked while the dock is off, unknown links are 404;
 *   - known and unknown phone numbers get the same reply;
 *   - a submission is only an unverified request: no patient, consent, visit or outbox row;
 *   - the database refuses the old lookup, the old submit and the dock helper to clinic_app.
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

const submit = (slug: string, body: Record<string, unknown>, ip: string) =>
  app.request(`/api/public/checkin/${slug}/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify(body),
  });

/** Everything about a clinic's patients that a stranger must not be able to change. */
async function clinicalSnapshot(clinicId: string) {
  return {
    patients: await s.patient`SELECT * FROM patients WHERE clinic_id = ${clinicId} ORDER BY id`,
    consents: await s.patient`SELECT * FROM consents WHERE clinic_id = ${clinicId} ORDER BY id`,
    encounters: await s.patient`SELECT * FROM encounters WHERE clinic_id = ${clinicId} ORDER BY id`,
    outbox: await s.patient`SELECT * FROM event_outbox WHERE clinic_id = ${clinicId} ORDER BY id`,
  };
}

describe('Public QR Self Check-In DB integration (T-043, T-081)', () => {
  it('is blocked while the dock is off and opens for the enabled clinic only', async () => {
    expect((await app.request(`/api/public/checkin/${clinicASlug}/info`)).status).toBe(403);

    // Enable qr-checkin for Clinic A only (Clinic B stays OFF)
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'qr-checkin', true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    await refreshMirror(s, w.a.clinicId);

    expect((await app.request(`/api/public/checkin/${clinicASlug}/info`)).status).toBe(200);
    expect((await app.request(`/api/public/checkin/${clinicBSlug}/info`)).status).toBe(403);
    const offB = await submit(
      clinicBSlug,
      { phone: '9000000000', fullName: 'Test Walk-in' },
      '198.51.100.1',
    );
    expect(offB.status).toBe(403);
  });

  it('answers known and unknown phone numbers identically and changes no patient data', async () => {
    const [known] = await s.patient<{ phone: string; full_name: string }[]>`
      SELECT phone, full_name FROM patients WHERE id = ${w.a.patientId}`;
    const unknownPhone = '+919811100099';
    expect(
      await s.patient`SELECT 1 FROM patients WHERE phone = ${unknownPhone} AND clinic_id = ${w.a.clinicId}`,
    ).toHaveLength(0);
    const before = await clinicalSnapshot(w.a.clinicId);
    expect(before.consents.length).toBeGreaterThan(0);

    const sub = await realtime.subscribe(w.a.clinicId);
    const replies: { status: number; headers: string[][]; body: Record<string, unknown> }[] = [];
    for (const [idx, phone] of [known?.phone, unknownPhone].entries()) {
      // The known number even comes with the patient's exact name and the opposite consents.
      const res = await submit(
        clinicASlug,
        {
          phone,
          fullName: known?.full_name,
          symptomChip: 'Cough / Cold',
          consentWhatsapp: true,
          consentAmbient: false,
          language: 'hi',
          noticeVersion: CONSENT_NOTICE_VERSION,
        },
        `198.51.100.${idx + 10}`,
      );
      replies.push({
        status: res.status,
        headers: [...res.headers.entries()],
        body: (await res.json()) as Record<string, unknown>,
      });
    }

    const [a, b] = replies;
    expect(a?.status).toBe(201);
    expect(b?.status).toBe(a?.status);
    expect(b?.headers).toEqual(a?.headers);
    // Only the running numbers move, by one, as they do for any two visitors.
    const n = a?.body.tokenNumber as number;
    const ahead = a?.body.waitingAhead as number;
    const reply = (token: number, waiting: number) => ({
      ok: true,
      tokenNumber: token,
      token: `Q-${token}`,
      waitingAhead: waiting,
      estimatedWaitMinutes: Math.max(5, waiting * 8),
    });
    expect(a?.body).toEqual(reply(n, ahead));
    expect(b?.body).toEqual(reply(n + 1, ahead + 1));

    expect(await clinicalSnapshot(w.a.clinicId)).toEqual(before);

    const stored = await s.patient<Record<string, unknown>[]>`
      SELECT id, status, patient_id, encounter_id, phone, full_name, symptom_chip,
             consent_whatsapp, consent_ambient, language, notice_version
        FROM dk_qr_checkin_submissions WHERE clinic_id = ${w.a.clinicId} ORDER BY token_number`;
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      status: 'unverified',
      patient_id: null,
      encounter_id: null,
      phone: known?.phone,
      full_name: known?.full_name,
      consent_whatsapp: true,
      consent_ambient: false,
      language: 'hi',
      notice_version: CONSENT_NOTICE_VERSION,
    });

    const audit = await s.patient<
      { action: string; actor_user_id: string | null; metadata: unknown }[]
    >`
      SELECT action, actor_user_id, metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND entity_id = ${String(stored[0]?.id)}`;
    expect(audit).toEqual([
      {
        action: 'qr_checkin.submitted',
        actor_user_id: null,
        metadata: { token_number: n, language: 'hi' },
      },
    ]);

    let received: unknown = null;
    const timer = setTimeout(() => sub.close(), 500);
    for await (const msg of sub) {
      if (msg.type === 'queue.updated') {
        received = msg.payload;
        break;
      }
    }
    clearTimeout(timer);
    expect(received).toEqual({ source: 'qr_checkin' });
  });

  it('refuses every public attempt to name an existing patient or use the old lookup', async () => {
    const before = await clinicalSnapshot(w.a.clinicId);
    const named = await submit(
      clinicASlug,
      { phone: '9000000000', fullName: 'Test Walk-in', patientId: w.a.patientId },
      '198.51.100.20',
    );
    expect(named.status).toBe(400);
    const lookup = await app.request(`/api/public/checkin/${clinicASlug}/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '9000000000' }),
    });
    expect(lookup.status).toBe(404);
    expect(await clinicalSnapshot(w.a.clinicId)).toEqual(before);
  });

  it('is enforced by the database, not only the route', async () => {
    const gone = await s.patient`
      SELECT p.oid::regprocedure::text AS f FROM pg_proc p
       WHERE p.proname IN ('public_qr_lookup_family', 'dk_qr_checkin_record_submission')`;
    expect(gone).toEqual([]);
    const submitArgs = await s.patient<{ args: string }[]>`
      SELECT pg_get_function_identity_arguments(oid) AS args FROM pg_proc
       WHERE proname = 'public_qr_submit_checkin'`;
    expect(submitArgs).toHaveLength(1);
    expect(submitArgs[0]?.args).not.toContain('patient_id');

    // The role the public function runs as can't write patient data at all.
    const [can] = await s.patient`
      SELECT has_any_column_privilege('clinic_security', 'patients', 'INSERT') AS patients,
             has_any_column_privilege('clinic_security', 'consents', 'INSERT') AS consents,
             has_any_column_privilege('clinic_security', 'encounters', 'INSERT') AS encounters,
             has_any_column_privilege('clinic_security', 'event_outbox', 'INSERT') AS outbox,
             has_function_privilege('clinic_app',
               'public.dk_qr_checkin_insert_request(uuid,text,text,integer,text,text,boolean,boolean,text,text)',
               'EXECUTE') AS helper`;
    expect(can).toEqual({
      patients: false,
      consents: false,
      encounters: false,
      outbox: false,
      helper: false,
    });
  });
});
