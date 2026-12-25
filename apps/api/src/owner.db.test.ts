import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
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
 * T-041 end-to-end API + Postgres RLS tests on the D-024 topology:
 *   - GET /api/owner/docks-plan: plan, usage meters, active/trial/locked catalog, clinic requests;
 *   - POST /api/owner/dock-requests: owner/doctor create open request, nurse 403, duplicate 409,
 *     non-PHI platform_audit_events row, strict Clinic A/B RLS isolation;
 *   - GET /api/owner/overview: 7-day patients_seen, collections (with optional dk_fee_tally_entries),
 *     avg_wait_minutes, scribe_adoption_pct, daily_volume (7 days), top_diagnoses, digest_enabled;
 *   - PATCH /api/owner/digest: owner-only toggle stored in clinic_settings.settings jsonb + audit_logs.
 */
const s = openStack();
const inbox = new TestOtpInbox();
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
});

let w: World;

function currentIstPeriodStart(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

class Browser {
  private jar = new Map<string, string>();
  async call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(sc)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  async signIn(email: string) {
    const sent = await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    expect(sent.status).toBe(200);
    const code = inbox.take('email', email);
    expect(code?.otp).toMatch(/^\d{6}$/);
    const res = await this.call('/api/auth/sign-in/email-otp', {
      body: { email, otp: code?.otp },
    });
    expect(res.status).toBe(200);
    return res;
  }
}

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

describe('T-041: Owner Docks & Plan + Overview + RLS isolation', () => {
  it('lists docks/plan/meters, creates dock requests with duplicate & role guards, and isolates clinics', async () => {
    const periodStart = currentIstPeriodStart();
    // Seed a current-month meter + a limit in the deal + 7d trial override for Clinic A.
    await s.control`
      UPDATE clinic_deals
      SET features = jsonb_set(features, '{ambient-scribe,limits}', ${s.control.json({ consults: 600 })})
      WHERE clinic_id = ${w.a.clinicId}`;
    await s.control`
      INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
      VALUES (${w.a.clinicId}, 'ambient-scribe', 'consults', ${periodStart}, 14)
      ON CONFLICT (clinic_id, dock_id, meter_key, period_start) DO UPDATE SET used = EXCLUDED.used`;
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at, reason)
      VALUES (${w.a.clinicId}, 'mini-pharmacy', true, 'trial', now() + interval '7 days', 'pilot trial')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, source = EXCLUDED.source, expires_at = EXCLUDED.expires_at`;

    // Add a nurse in Clinic A to test 403 on dock-requests and digest.
    const nurseId = randomUUID();
    const nurseEmail = `nurse-${w.a.clinicId.slice(0, 8)}@example.test`;
    await s.control`
      INSERT INTO users (id, email, full_name, email_verified)
      VALUES (${nurseId}, ${nurseEmail}, 'Test Nurse A', true)`;
    await s.control`
      INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
      VALUES (${w.a.clinicId}, ${nurseId}, 'nurse', NULL)`;
    await refreshMirror(s, w.a.clinicId);

    const ownerA = new Browser();
    await ownerA.signIn(`owner-${w.a.ownerId}@example.test`);
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const nurseA = new Browser();
    await nurseA.signIn(nurseEmail);
    const ownerB = new Browser();
    await ownerB.signIn(`owner-${w.b.ownerId}@example.test`);

    const planRes = await ownerA.call('/api/owner/docks-plan');
    expect(planRes.status).toBe(200);
    expect(planRes.body.subscription.plan).toMatchObject({
      billing_period: 'monthly',
      amount_paise: 0,
    });
    // The price is the owner's: other staff get the features without it.
    const nursePlan = await nurseA.call('/api/owner/docks-plan');
    expect(nursePlan.body.subscription.plan).toBeNull();
    expect(nursePlan.body.meters).toEqual(planRes.body.meters);
    expect(planRes.body.meters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dock_id: 'ambient-scribe',
          meter_key: 'consults',
          used: 14,
          limit: 600,
        }),
      ]),
    );
    const docksById = new Map(
      (
        planRes.body.docks as Array<{ id: string; status: string; trial_days_left: number | null }>
      ).map((d) => [d.id, d]),
    );
    expect(docksById.get('ambient-scribe')?.status).toBe('active');
    expect(docksById.get('mini-pharmacy')?.status).toBe('trial');
    expect(docksById.get('mini-pharmacy')?.trial_days_left).toBeGreaterThanOrEqual(6);
    expect(docksById.get('qr-checkin')?.status).toBe('locked');

    // Nurse cannot request a dock (403)
    const nurseReq = await nurseA.call('/api/owner/dock-requests', {
      body: { dock_id: 'qr-checkin', note: 'Nurse trying to request' },
    });
    expect(nurseReq.status).toBe(403);

    // Doctor can submit a dock request -> 201 + zero-PII platform_audit_events row
    const docReq = await doctorA.call('/api/owner/dock-requests', {
      body: { dock_id: 'qr-checkin', note: 'Desk QR check-in needed' },
    });
    expect(docReq.status).toBe(201);
    expect(docReq.body.request).toMatchObject({
      dock_id: 'qr-checkin',
      status: 'open',
      note: 'Desk QR check-in needed',
    });

    const [auditEvt] = await s.control<
      { action: string; target: string; metadata: Record<string, unknown> }[]
    >`
      SELECT action, target, metadata FROM platform_audit_events
      WHERE target = ${`clinic:${w.a.clinicId}`} AND action = 'dock_request.created'
      ORDER BY created_at DESC LIMIT 1`;
    expect(auditEvt).toBeDefined();
    expect(auditEvt?.metadata).toMatchObject({ dock_id: 'qr-checkin', has_note: true });
    expect(JSON.stringify(auditEvt?.metadata)).not.toContain('Desk QR check-in needed');

    // Duplicate open request for same (clinic, dock) returns 409
    const dupReq = await ownerA.call('/api/owner/dock-requests', {
      body: { dock_id: 'qr-checkin' },
    });
    expect(dupReq.status).toBe(409);

    // Clinic B does not see Clinic A's dock request or trial override
    const planB = await ownerB.call('/api/owner/docks-plan');
    expect(planB.status).toBe(200);
    expect(
      (planB.body.requests as Array<{ dock_id: string }>).some((r) => r.dock_id === 'qr-checkin'),
    ).toBe(false);
    const bMini = (planB.body.docks as Array<{ id: string; status: string }>).find(
      (d) => d.id === 'mini-pharmacy',
    );
    expect(bMini?.status).toBe('locked');
  });

  it('aggregates 7-day clinic overview metrics, handles optional fee tally, and persists digest toggle', async () => {
    // Seed an approved prescription with a diagnosis & ai_draft_rx on Clinic A, plus fee-tally entries
    const rxText = {
      audio_quality: 'ok',
      chief_complaints: [],
      diagnosis: [
        { text: 'Acute Viral Fever', certainty: 'confirmed', source_quote: null, confidence: null },
      ],
      medications: [
        {
          brand: 'Dolo 650',
          generic_salt: 'Paracetamol 650 mg',
          dose: '1 tablet',
          frequency: '1-1-1',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
      investigations: [],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
    };
    // Note: approved prescriptions are immutable via trigger, so insert a second encounter + approved Rx
    const enc2 = randomUUID();
    const rx2 = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${enc2}, ${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 2, 'completed', now() - interval '12 minutes')`;
    await s.patient`
      INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, ai_draft_rx, approved_at, approved_by)
      VALUES (${rx2}, ${w.a.clinicId}, ${enc2}, 1, 'approved', ${s.patient.json(rxText)},
              ${s.patient.json({ version: 1, provider: 'mock' })}, now(), ${w.a.doctorId})`;

    // Insert fee-tally entries for Clinic A (75% UPI = 150000 paise, 25% Cash = 50000 paise)
    const [feeReg] = await s.patient<{ exists: boolean }[]>`
      SELECT to_regclass('public.dk_fee_tally_entries') IS NOT NULL AS exists`;
    if (feeReg?.exists) {
      await s.patient`
        INSERT INTO dk_fee_tally_entries (clinic_id, encounter_id, patient_id, fee_status, amount_paise, recorded_by)
        VALUES
          (${w.a.clinicId}, ${w.a.encounterId}, ${w.a.patientId}, 'upi', 150000, ${w.a.ownerId}),
          (${w.a.clinicId}, ${enc2}, ${w.a.patientId}, 'cash', 50000, ${w.a.ownerId})`;
    }

    // Seed a different diagnosis on Clinic B to verify cross-clinic isolation
    const encB2 = randomUUID();
    const rxB2 = randomUUID();
    const rxBText = {
      ...rxText,
      diagnosis: [
        {
          text: 'Clinic B Secret Diagnosis',
          certainty: 'confirmed',
          source_quote: null,
          confidence: null,
        },
      ],
    };
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${encB2}, ${w.b.clinicId}, ${w.b.patientId}, ${w.b.doctorId}, 2, 'completed')`;
    await s.patient`
      INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
      VALUES (${rxB2}, ${w.b.clinicId}, ${encB2}, 1, 'approved', ${s.patient.json(rxBText)}, now(), ${w.b.doctorId})`;

    const ownerA = new Browser();
    await ownerA.signIn(`owner-${w.a.ownerId}@example.test`);
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const ownerB = new Browser();
    await ownerB.signIn(`owner-${w.b.ownerId}@example.test`);

    const ovA = await ownerA.call('/api/owner/overview');
    expect(ovA.status).toBe(200);
    expect(ovA.body.patients_seen).toBeGreaterThanOrEqual(2);
    expect(ovA.body.scribe_consults).toBeGreaterThanOrEqual(1);
    expect(ovA.body.scribe_adoption_pct).toBeGreaterThan(0);
    expect(ovA.body.daily_volume).toHaveLength(7);
    expect(ovA.body.top_diagnoses[0]).toMatchObject({ text: 'Acute Viral Fever', count: 1 });
    expect(
      (ovA.body.top_diagnoses as Array<{ text: string }>).some(
        (d) => d.text === 'Clinic B Secret Diagnosis',
      ),
    ).toBe(false);
    expect(ovA.body.digest_enabled).toBe(false);
    if (feeReg?.exists && ovA.body.fee_tally_available) {
      expect(ovA.body.total_collections_paise).toBe(200000);
      expect(ovA.body.upi_pct).toBe(75);
      expect(ovA.body.cash_pct).toBe(25);
    }

    // Doctor cannot toggle WhatsApp digest (owner-only 403)
    const docDigest = await doctorA.call('/api/owner/digest', {
      method: 'PATCH',
      body: { enabled: true },
    });
    expect(docDigest.status).toBe(403);

    // Owner toggles WhatsApp digest ON -> stored as jsonb object in clinic_settings.settings + audit_logs
    const toggleOn = await ownerA.call('/api/owner/digest', {
      method: 'PATCH',
      body: { enabled: true },
    });
    expect(toggleOn.status).toBe(200);
    expect(toggleOn.body.digest_enabled).toBe(true);

    const [settingsRow] = await s.patient<{ jt: string; val: string }[]>`
      SELECT jsonb_typeof(settings) AS jt, settings->>'whatsapp_daily_digest_enabled' AS val
      FROM clinic_settings WHERE clinic_id = ${w.a.clinicId}`;
    expect(settingsRow).toEqual({ jt: 'object', val: 'true' });

    const [auditRow] = await s.patient<{ action: string; metadata: Record<string, unknown> }[]>`
      SELECT action, metadata FROM audit_logs
      WHERE clinic_id = ${w.a.clinicId} AND action = 'clinic.digest_updated'
      ORDER BY occurred_at DESC LIMIT 1`;
    expect(auditRow).toEqual({
      action: 'clinic.digest_updated',
      metadata: { whatsapp_daily_digest_enabled: true },
    });

    const ovAAfter = await ownerA.call('/api/owner/overview');
    expect(ovAAfter.body.digest_enabled).toBe(true);

    // Clinic B's digest remains untouched
    const ovB = await ownerB.call('/api/owner/overview');
    expect(ovB.status).toBe(200);
    expect(ovB.body.digest_enabled).toBe(false);
  });
});
