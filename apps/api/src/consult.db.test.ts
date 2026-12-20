import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { alertKey, type ScribeDraft } from '@clinic-os/scribe';
import { createApp } from './index';

/*
 * T-022 consult workspace API on real Postgres (D-024 topology, RLS on): a synthetic draft with
 * one null dose and one allergy is refused, then approved once resolved; the approved version is
 * immutable (re-approval makes version + 1), with an audit row and an rx.approved outbox event.
 * Synthetic data only.
 */
const s = openStack();
const inbox = new TestOtpInbox();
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
});

class Browser {
  private jar = new Map<string, string>();
  async call(path: string, init: { method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = { origin: ORIGIN };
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
    await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    const code = inbox.take('email', email);
    const res = await this.call('/api/auth/sign-in/email-otp', { body: { email, otp: code?.otp } });
    expect(res.status).toBe(200);
  }
}

let w: World;
const tag = randomUUID().slice(0, 8);
const SALT = `testcillin ${tag}`;
const CLASS = `testcillins ${tag}`;
const ALLERGEN = `allergen ${tag}`;
const PCM = `testamol ${tag}`;
let allergicDrugId = '';
let pcmDrugId = '';

beforeAll(async () => {
  w = await buildWorld(s);
  const p = s.patient;
  await p`INSERT INTO salts (name, drug_classes, max_daily_mg, source) VALUES (${PCM}, '{}'::text[], 4000, 'sample')`;
  await p`INSERT INTO allergy_groups (allergen, covers, source) VALUES (${ALLERGEN}, ${[CLASS]}::text[], 'sample')`;
  const [a] = await p<{ id: string }[]>`
    INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients, drug_classes, schedule)
    VALUES (${`Moxtest ${tag} 500`}, ${`${SALT} 500 mg`}, 'brand_csv',
            ${p.json([{ salt: SALT, strength_mg: 500 }])}, ${[CLASS]}::text[], 'H')
    RETURNING id`;
  const [b] = await p<{ id: string }[]>`
    INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients, drug_classes)
    VALUES (${`Dolotest ${tag} 650`}, ${`${PCM} 650 mg`}, 'brand_csv',
            ${p.json([{ salt: PCM, strength_mg: 650 }])}, '{}'::text[])
    RETURNING id`;
  allergicDrugId = a?.id ?? '';
  pcmDrugId = b?.id ?? '';
});
afterAll(async () => {
  await s.end();
});

const med = (over: Partial<RxDraftDrug>): RxDraftDrug => ({
  brand: `Dolotest ${tag} 650`,
  generic_salt: `${PCM} 650 mg`,
  dose: '1 tablet',
  frequency: 'TDS',
  duration: { value: 5, unit: 'days' },
  route: 'oral',
  instructions: 'after food',
  source_quote: null,
  confidence: null,
  ...over,
});
const rxOf = (meds: RxDraftDrug[]): RxDraft => ({
  chief_complaints: [{ text: 'Fever x 3 days', source_quote: null, confidence: null }],
  diagnosis: [
    { text: 'Acute viral fever', certainty: 'provisional', source_quote: null, confidence: null },
  ],
  investigations: [],
  advice: [{ text: 'Plenty of fluids', source_quote: null }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 3, condition: null, source_quote: null },
  audio_quality: null,
  medications: meds,
});

async function newEncounter(doc: Browser): Promise<{ patientId: string; encounterId: string }> {
  const created = await doc.call('/api/patients', {
    body: {
      full_name: 'Synthetic Consult Patient',
      phone: '+919000012345',
      age_years: 48,
      sex: 'male',
      weight_kg: 72,
      allergies: [{ substance: ALLERGEN, reaction: 'Rash', severity: 'severe' }],
    },
  });
  expect(created.status).toBe(201);
  const patientId = created.body.patient.id as string;
  const queued = await doc.call(`/api/patients/${patientId}/queue`, { body: {} });
  expect(queued.status).toBe(201);
  return { patientId, encounterId: queued.body.encounter.id as string };
}

describe('consult a2 approve gate (T-022)', () => {
  it('blocks a null dose and an un-overridden allergy, then approves, audits and emits rx.approved', async () => {
    const doc = new Browser();
    await doc.signIn(`doctor-${w.a.doctorId}@example.test`);
    const { patientId, encounterId } = await newEncounter(doc);

    const queue = await doc.call('/api/consult/queue');
    expect(queue.status).toBe(200);
    expect(
      queue.body.queue.some((q: { encounter_id: string }) => q.encounter_id === encounterId),
    ).toBe(true);

    expect((await doc.call(`/api/consult/${encounterId}/start`, { body: {} })).body.status).toBe(
      'in_consult',
    );
    const view = await doc.call(`/api/consult/${encounterId}`);
    expect(view.status).toBe(200);
    expect(view.body.patient.allergies[0].substance).toBe(ALLERGEN);
    expect(view.body.prescription).toBeNull();
    expect(view.body.scribe.mode).toBe('dictation_or_manual');

    const drugs = await doc.call(
      `/api/consult/drugs?q=${encodeURIComponent(`Moxtest ${tag} 500`)}`,
    );
    expect(drugs.body.drugs[0]).toMatchObject({ drug_id: allergicDrugId, band: 'GREEN' });

    const blockedRx = rxOf([
      med({ dose: null }),
      med({ brand: `Moxtest ${tag} 500`, generic_salt: `${SALT} 500 mg`, frequency: 'BD' }),
    ]);
    const body1 = { rx: blockedRx, drug_ids: [pcmDrugId, allergicDrugId], overrides: {} };

    const check = await doc.call(`/api/consult/${encounterId}/check`, { body: body1 });
    expect(check.status).toBe(200);
    expect(check.body.alerts).toEqual([
      expect.objectContaining({ code: 'ALLERGY', severity: 'block', indexes: [1] }),
    ]);
    expect(check.body.blockers.map((b: { kind: string }) => b.kind)).toEqual([
      'missing',
      'override_needed',
    ]);

    const refused = await doc.call(`/api/consult/${encounterId}/approve`, { body: body1 });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('APPROVAL_BLOCKED');

    // Dose filled but the allergy still has no reason → still refused.
    const filled = rxOf([med({}), blockedRx.medications[1] as RxDraftDrug]);
    const stillBlocked = await doc.call(`/api/consult/${encounterId}/approve`, {
      body: { rx: filled, drug_ids: [pcmDrugId, allergicDrugId], overrides: {} },
    });
    expect(stillBlocked.status).toBe(409);
    // A free-text reason is not accepted (codes only).
    const freeText = await doc.call(`/api/consult/${encounterId}/approve`, {
      body: { rx: filled, drug_ids: [pcmDrugId, allergicDrugId], overrides: { x: 'because' } },
    });
    expect(freeText.status).toBe(400);

    // Save draft keeps the working copy without approving.
    const draft = await doc.call(`/api/consult/${encounterId}/draft`, {
      method: 'PUT',
      body: { rx: filled, drug_ids: [], overrides: {} },
    });
    expect(draft.body.prescription).toMatchObject({ version: 1, status: 'draft' });

    const alert = check.body.alerts[0];
    const key = alertKey(alert, filled);
    const ok = await doc.call(`/api/consult/${encounterId}/approve`, {
      body: {
        rx: filled,
        drug_ids: [pcmDrugId, allergicDrugId],
        overrides: { [key]: 'tolerated_before' },
      },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.prescription).toMatchObject({ version: 1, status: 'approved' });
    const rxId = ok.body.prescription.id as string;

    const p = s.patient;
    const [row] = await p<{ status: string; approved_by: string; edit_diff: unknown }[]>`
      SELECT status, approved_by, edit_diff FROM prescriptions WHERE id = ${rxId}`;
    expect(row).toMatchObject({ status: 'approved', approved_by: w.a.doctorId, edit_diff: null });
    const [audit] = await p<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_logs WHERE entity_id = ${rxId} AND action = 'rx.approved'`;
    expect(audit?.metadata).toMatchObject({
      overrides: 1,
      override_codes: 'ALLERGY:tolerated_before',
      medicines: 2,
    });
    expect(JSON.stringify(audit?.metadata)).not.toMatch(/Synthetic|Dolotest|Moxtest|fluids/);
    const [event] = await p<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM event_outbox WHERE idempotency_key = ${`rx-approved-${rxId}`}`;
    expect(event?.payload).toEqual({
      prescription_id: rxId,
      encounter_id: encounterId,
      patient_id: patientId,
      prescription_version: 1,
      approved_by: w.a.doctorId,
    });
    const [enc] = await p<
      { status: string }[]
    >`SELECT status FROM encounters WHERE id = ${encounterId}`;
    expect(enc?.status).toBe('completed');

    // The approved version is immutable: approving an edit makes version 2.
    const again = await doc.call(`/api/consult/${encounterId}/approve`, {
      body: { rx: rxOf([med({})]), drug_ids: [pcmDrugId], overrides: {} },
    });
    expect(again.status).toBe(200);
    expect(again.body.prescription.version).toBe(2);
    const [v1] = await p<{ n: number }[]>`
      SELECT jsonb_array_length(structured_rx->'medications')::int AS n FROM prescriptions WHERE id = ${rxId}`;
    expect(v1?.n).toBe(2);
  });

  it('a max daily dose blocks until overridden', async () => {
    const doc = new Browser();
    await doc.signIn(`doctor-${w.a.doctorId}@example.test`);
    const { encounterId } = await newEncounter(doc);
    const rx = rxOf([med({ dose: '2 tablets', frequency: 'QID' })]);
    const check = await doc.call(`/api/consult/${encounterId}/check`, {
      body: { rx, drug_ids: [pcmDrugId] },
    });
    expect(check.body.alerts[0]).toMatchObject({
      code: 'MAX_DAILY_DOSE',
      total_mg: 5200,
      limit_mg: 4000,
    });
    expect(
      (
        await doc.call(`/api/consult/${encounterId}/approve`, {
          body: { rx, drug_ids: [pcmDrugId] },
        })
      ).status,
    ).toBe(409);
  });

  it('keeps the AI draft and records the doctor’s edit diff', async () => {
    const doc = new Browser();
    await doc.signIn(`doctor-${w.a.doctorId}@example.test`);
    const { encounterId } = await newEncounter(doc);
    const aiRx = rxOf([med({ dose: null })]);
    const scribe: ScribeDraft = {
      version: 1,
      rx: aiRx,
      review: [
        {
          status: 'RED',
          flags: ['NEEDS_INPUT'],
          grounding: { overlap: 1, speaker: 'doctor' },
          needs_doctor_input: ['dose'],
          removed: [],
          match: null,
          candidates: [],
        },
      ],
      alerts: [],
      moved_to_prior_meds: 0,
      approvable_as_is: false,
      provider: 'mock',
    };
    await s.patient`INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx, ai_draft_rx)
      VALUES (${w.a.clinicId}, ${encounterId}, 1, 'draft', ${s.patient.json(aiRx)}, ${s.patient.json(scribe)})`;
    const view = await doc.call(`/api/consult/${encounterId}`);
    expect(view.body.ai_draft.review[0].needs_doctor_input).toEqual(['dose']);

    const ok = await doc.call(`/api/consult/${encounterId}/approve`, {
      body: { rx: rxOf([med({})]), drug_ids: [pcmDrugId] },
    });
    expect(ok.status).toBe(200);
    const [row] = await s.patient<{ edit_diff: unknown; ai: unknown }[]>`
      SELECT edit_diff, ai_draft_rx AS ai FROM prescriptions WHERE id = ${ok.body.prescription.id}`;
    expect(row?.edit_diff).toEqual([
      { op: 'replace', path: '/medications/0/dose', before: null, after: '1 tablet' },
    ]);
    expect(row?.ai).not.toBeNull();
  });

  it('another clinic cannot open or approve this consult', async () => {
    const docA = new Browser();
    await docA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const { encounterId } = await newEncounter(docA);
    const docB = new Browser();
    await docB.signIn(`doctor-${w.b.doctorId}@example.test`);
    expect((await docB.call(`/api/consult/${encounterId}`)).status).toBe(404);
    const res = await docB.call(`/api/consult/${encounterId}/approve`, {
      body: { rx: rxOf([med({})]), drug_ids: [] },
    });
    expect(res.status).toBe(404);
    expect((await docB.call('/api/consult/not-a-uuid')).status).toBe(404);
  });
});
