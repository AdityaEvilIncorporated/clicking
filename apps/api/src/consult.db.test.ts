import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { EditDiffSchema, RxApprovedPayloadSchema, type RxDraft } from '@clinic-os/schemas';
import { SCRIBE_DRAFT_VERSION, type ScribeDraft } from '@clinic-os/scribe';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { safetyAlertKey } from './consult-routes';
import { createApp } from './index';

/*
 * T-022 end-to-end Consultation Workspace API + Postgres 16 RLS tests (D-024 topology):
 *   - Strict cross-clinic RLS isolation across GET / PUT draft / PATCH vitals / POST approve / queue
 *   - Drug master typeahead search (`GET /api/drugs/search`)
 *   - Working draft persistence with deterministic ALLERGY block alert + missing fields
 *   - Deterministic approval gates: null dose (400 INCOMPLETE_RX), unconfirmed RED ungrounded row
 *     (409 UNGROUNDED_UNCONFIRMED), unoverridden allergy block (409 SAFETY_OVERRIDE_REQUIRED)
 *   - Successful immutable approval -> approved prescription, completed encounter, zero-PII audit_logs,
 *     strict event_outbox payload, and realtime `rx.approved` publication.
 */
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const realtime = createMemoryRealtime();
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
let allergyPatientId: string;
let consultEncounterId: string;
let augmentinDrugId: string;

const ALLERGY_PATIENT_NAME = 'Synthetic Allergy Patient';
const ALLERGY_PATIENT_PHONE = '+919000077123';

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

function makeSyntheticDraft(opts: { dose: string | null }): {
  rx: RxDraft;
  aiDraft: ScribeDraft;
} {
  const med0: RxDraft['medications'][number] = {
    brand: 'Augmentin 625',
    generic_salt: 'amoxicillin + clavulanic acid',
    dose: opts.dose,
    frequency: 'BD',
    duration: { value: 5, unit: 'days' },
    route: 'oral',
    instructions: 'after food',
    source_quote: 'Augmentin 625 subah shaam paanch din',
    confidence: 0.91,
  };
  const med1: RxDraft['medications'][number] = {
    brand: 'PhantomCet 10',
    generic_salt: 'cetirizine 10 mg',
    dose: '1 tablet',
    frequency: 'OD',
    duration: { value: 3, unit: 'days' },
    route: 'oral',
    instructions: 'at night',
    source_quote: 'PhantomCet raat ko',
    confidence: 0.4,
  };

  const rx: RxDraft = {
    chief_complaints: [
      { text: 'Sore throat 3 days', source_quote: 'gale mein dard', confidence: 0.9 },
    ],
    diagnosis: [
      {
        text: 'Acute tonsillitis',
        certainty: 'provisional',
        source_quote: 'tonsillitis hai',
        confidence: 0.85,
      },
    ],
    investigations: [],
    advice: [{ text: 'Warm saline gargles', source_quote: 'garare karna' }],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: {
      after_days: 5,
      condition: 'review if fever persists',
      source_quote: 'paanch din baad',
    },
    audio_quality: 'ok',
    medications: [med0, med1],
  };

  const aiDraft: ScribeDraft = {
    version: SCRIBE_DRAFT_VERSION,
    rx: {
      ...rx,
      medications: [{ ...med0, dose: null }, med1],
    },
    review: [
      {
        status: 'AMBER',
        flags: ['NEEDS_INPUT', 'SAFETY_BLOCK'],
        grounding: { overlap: 0.9, speaker: 'doctor' },
        needs_doctor_input: ['dose'],
        removed: [],
        match: {
          drug_id: augmentinDrugId,
          brand: 'Augmentin 625',
          generic_salt: 'amoxicillin + clavulanic acid',
          score: 0.96,
          band: 'GREEN',
        },
        candidates: [],
      },
      {
        status: 'RED',
        flags: ['UNGROUNDED'],
        grounding: { overlap: 0.18, speaker: 'doctor' },
        needs_doctor_input: [],
        removed: [],
        match: null,
        candidates: [],
      },
    ],
    alerts: [
      {
        code: 'ALLERGY',
        severity: 'block',
        indexes: [0],
        allergen: 'penicillin',
      },
    ],
    moved_to_prior_meds: 0,
    approvable_as_is: false,
    provider: 'mock',
  };

  return { rx, aiDraft };
}

beforeAll(async () => {
  w = await buildWorld(s);
  const p = s.patient;

  // Curated allergy group rule: penicillin -> penicillins + amoxicillin.
  await p`
    INSERT INTO allergy_groups (allergen, covers, source)
    VALUES ('penicillin', ARRAY['penicillins', 'amoxicillin'], 'sample')
    ON CONFLICT (allergen) DO UPDATE SET covers = ARRAY['penicillins', 'amoxicillin']
  `;

  // Seed Augmentin 625 in Clinic A's drug master with amoxicillin ingredient + penicillins class.
  augmentinDrugId = randomUUID();
  await p`
    INSERT INTO drugs_master (
      id, clinic_id, brand_name, generic_salt, strength, dosage_form, schedule, source, ingredients, drug_classes
    )
    VALUES (
      ${augmentinDrugId},
      ${w.a.clinicId},
      'Augmentin 625',
      'amoxicillin + clavulanic acid',
      '625 mg',
      'tablet',
      'H',
      'custom',
      ${p.json([
        { salt: 'amoxicillin', strength_mg: 500 },
        { salt: 'clavulanic acid', strength_mg: 125 },
      ])},
      ARRAY['penicillins']
    )
  `;

  // Seed a patient with Penicillin allergy and a fresh waiting encounter in Clinic A.
  allergyPatientId = randomUUID();
  consultEncounterId = randomUUID();
  await p`
    INSERT INTO patients (id, clinic_id, phone, full_name, age_years, sex, weight_kg, allergies)
    VALUES (
      ${allergyPatientId},
      ${w.a.clinicId},
      ${ALLERGY_PATIENT_PHONE},
      ${ALLERGY_PATIENT_NAME},
      38,
      'female',
      62,
      ${p.json([{ substance: 'Penicillin', reaction: 'Hives', severity: 'severe' }])}
    )
  `;
  await p`
    INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
    VALUES (${consultEncounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 7, 'waiting', 1)
  `;
});

afterAll(async () => {
  await s.end();
});

describe('consultation workspace API + Postgres RLS isolation (T-022)', () => {
  it('enforces cross-clinic RLS isolation across consult endpoints and drug search', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const doctorB = new Browser();
    await doctorB.signIn(`doctor-${w.b.doctorId}@example.test`);

    const completeDraft = makeSyntheticDraft({ dose: '1 tablet' }).rx;

    // Clinic A doctor cannot GET, PUT /draft, PATCH /vitals, or POST /approve Clinic B's encounter.
    expect((await doctorA.call(`/api/consult/${w.b.encounterId}`)).status).toBe(404);
    expect(
      (
        await doctorA.call(`/api/consult/${w.b.encounterId}/draft`, {
          method: 'PUT',
          body: { rx: completeDraft },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await doctorA.call(`/api/consult/${w.b.encounterId}/vitals`, {
          method: 'PATCH',
          body: { bp_systolic: 130, bp_diastolic: 84, pulse_bpm: 78 },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await doctorA.call(`/api/consult/${w.b.encounterId}/safety-check`, {
          method: 'POST',
          body: { rx: completeDraft },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await doctorA.call(`/api/consult/${w.b.encounterId}/approve`, {
          method: 'POST',
          body: { rx: completeDraft },
        })
      ).status,
    ).toBe(404);

    // Clinic A queue never leaks Clinic B encounters.
    const queueA = await doctorA.call('/api/consult/queue');
    expect(queueA.status).toBe(200);
    const encIdsA = queueA.body.items.map((i: { encounter_id: string }) => i.encounter_id);
    expect(encIdsA).toContain(consultEncounterId);
    expect(encIdsA).not.toContain(w.b.encounterId);

    // Drug search returns Clinic A's Augmentin 625 for Clinic A, never for Clinic B.
    const searchA = await doctorA.call('/api/drugs/search?q=Augmentin');
    expect(searchA.status).toBe(200);
    expect(searchA.body.matches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          drug_id: augmentinDrugId,
          brand_name: 'Augmentin 625',
          generic_salt: 'amoxicillin + clavulanic acid',
        }),
      ]),
    );

    const searchB = await doctorB.call('/api/drugs/search?q=Augmentin');
    expect(searchB.status).toBe(200);
    expect(
      searchB.body.matches.some((m: { drug_id: string }) => m.drug_id === augmentinDrugId),
    ).toBe(false);
  });

  it('saves draft with allergy alert, enforces all approval gates, and writes immutable Rx + audit + outbox + realtime', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);

    // 1. Save draft with null dose on Augmentin 625 + RED ungrounded row.
    const { rx: draftRx, aiDraft } = makeSyntheticDraft({ dose: null });
    const saveRes = await doctorA.call(`/api/consult/${consultEncounterId}/draft`, {
      method: 'PUT',
      body: { rx: draftRx, ai_draft: aiDraft },
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.prescription.version).toBe(1);
    expect(saveRes.body.prescription.status).toBe('draft');
    expect(saveRes.body.missing).toEqual([{ index: 0, field: 'dose' }]);
    const allergyAlert = saveRes.body.safety_alerts.find(
      (a: { code: string; severity: string }) => a.code === 'ALLERGY' && a.severity === 'block',
    );
    expect(allergyAlert).toBeDefined();
    expect(allergyAlert).toMatchObject({
      code: 'ALLERGY',
      severity: 'block',
      indexes: [0],
      allergen: 'penicillin',
    });

    // 2. Approve blocked on null dose (400 INCOMPLETE_RX), prescription stays draft.
    const blockedNullRes = await doctorA.call(`/api/consult/${consultEncounterId}/approve`, {
      method: 'POST',
      body: { rx: draftRx },
    });
    expect(blockedNullRes.status).toBe(400);
    expect(blockedNullRes.body.code).toBe('INCOMPLETE_RX');
    expect(blockedNullRes.body.missing).toEqual([{ index: 0, field: 'dose' }]);

    const afterNullWs = await doctorA.call(`/api/consult/${consultEncounterId}`);
    expect(afterNullWs.status).toBe(200);
    expect(afterNullWs.body.workspace.prescription.status).toBe('draft');

    // 3. Approve blocked on unconfirmed RED ungrounded row (409 UNGROUNDED_UNCONFIRMED).
    const { rx: resolvedRx } = makeSyntheticDraft({ dose: '1 tablet' });
    const blockedUngroundedRes = await doctorA.call(`/api/consult/${consultEncounterId}/approve`, {
      method: 'POST',
      body: { rx: resolvedRx, confirmed_ungrounded_indexes: [] },
    });
    expect(blockedUngroundedRes.status).toBe(409);
    expect(blockedUngroundedRes.body.code).toBe('UNGROUNDED_UNCONFIRMED');
    expect(blockedUngroundedRes.body.unconfirmed_indexes).toEqual([1]);

    // 4. Approve blocked on Penicillin allergy without override reason (409 SAFETY_OVERRIDE_REQUIRED).
    const expectedKey = safetyAlertKey(allergyAlert);
    const blockedAllergyRes = await doctorA.call(`/api/consult/${consultEncounterId}/approve`, {
      method: 'POST',
      body: {
        rx: resolvedRx,
        confirmed_ungrounded_indexes: [1],
        overrides: {},
      },
    });
    expect(blockedAllergyRes.status).toBe(409);
    expect(blockedAllergyRes.body.code).toBe('SAFETY_OVERRIDE_REQUIRED');
    expect(blockedAllergyRes.body.missing_override_keys).toEqual([expectedKey]);

    // 5. Approve succeeds once dose is resolved, ungrounded row confirmed, and allergy override given.
    const sub = await realtime.subscribe(w.a.clinicId);
    const approvedRes = await doctorA.call(`/api/consult/${consultEncounterId}/approve`, {
      method: 'POST',
      body: {
        rx: resolvedRx,
        confirmed_ungrounded_indexes: [1],
        overrides: {
          [expectedKey]: 'Patient previously tolerated oral amoxicillin safely',
        },
      },
    });
    expect(approvedRes.status).toBe(200);
    expect(approvedRes.body.ok).toBe(true);
    expect(approvedRes.body.prescription).toMatchObject({
      version: 1,
      status: 'approved',
      approved_by: w.a.doctorId,
    });
    expect(typeof approvedRes.body.prescription.approved_at).toBe('string');
    expect(EditDiffSchema.parse(approvedRes.body.prescription.edit_diff)).toContainEqual({
      op: 'replace',
      path: '/medications/0/dose',
      before: null,
      after: '1 tablet',
    });
    const approvedPrescriptionId = approvedRes.body.prescription.id as string;

    // The approver's details and the typed override reason are saved with it (T-088).
    const [saved] = await s.patient`
      SELECT approver, safety_overrides FROM prescriptions WHERE id = ${approvedPrescriptionId}`;
    expect(saved?.approver).toEqual({
      name: 'Test Doctor',
      qualifications: ['MBBS'],
      council: 'Test Medical Council',
      registration_number: 'TEST-99999',
    });
    expect(approvedRes.body.prescription.approver).toEqual(saved?.approver);
    const overrides = [
      {
        code: 'ALLERGY',
        indexes: [0],
        subject: 'penicillin',
        reason: 'Patient previously tolerated oral amoxicillin safely',
      },
    ];
    expect(saved?.safety_overrides).toEqual(overrides);
    const reloaded = await doctorA.call(`/api/consult/${consultEncounterId}`);
    expect(reloaded.body.workspace.history[0]).toMatchObject({
      id: approvedPrescriptionId,
      safety_overrides: overrides,
    });

    // Verify realtime broker published `rx.approved` for Clinic A.
    const nextEvent = await sub[Symbol.asyncIterator]().next();
    sub.close();
    expect(nextEvent.done).toBe(false);
    expect(nextEvent.value).toMatchObject({
      clinicId: w.a.clinicId,
      type: 'rx.approved',
      payload: {
        prescription_id: approvedPrescriptionId,
        encounter_id: consultEncounterId,
        patient_id: allergyPatientId,
        prescription_version: 1,
      },
    });

    // Verify database state: immutable prescription, completed encounter, zero-PII audit log, strict outbox.
    const [rxRow] = await s.patient`
      SELECT status, approved_by, approved_at, edit_diff
      FROM prescriptions
      WHERE id = ${approvedPrescriptionId}
    `;
    expect(rxRow?.status).toBe('approved');
    expect(rxRow?.approved_by).toBe(w.a.doctorId);
    expect(rxRow?.approved_at).not.toBeNull();
    expect(EditDiffSchema.parse(rxRow?.edit_diff)).toContainEqual({
      op: 'replace',
      path: '/medications/0/dose',
      before: null,
      after: '1 tablet',
    });

    const [encRow] = await s.patient`
      SELECT status FROM encounters WHERE id = ${consultEncounterId}
    `;
    expect(encRow?.status).toBe('completed');

    const [auditRow] = await s.patient`
      SELECT action, entity_type, entity_id, actor_user_id, metadata
      FROM audit_logs
      WHERE clinic_id = ${w.a.clinicId}
        AND action = 'rx.approved'
        AND entity_id = ${approvedPrescriptionId}
    `;
    expect(auditRow).toBeDefined();
    expect(auditRow?.entity_type).toBe('prescription');
    expect(auditRow?.actor_user_id).toBe(w.a.doctorId);
    const auditMetadataText = JSON.stringify(auditRow?.metadata ?? {});
    expect(auditMetadataText).not.toContain(ALLERGY_PATIENT_NAME);
    expect(auditMetadataText).not.toContain(ALLERGY_PATIENT_PHONE);
    expect(auditMetadataText).not.toContain('tolerated');

    const [outboxRow] = await s.patient`
      SELECT type, payload
      FROM event_outbox
      WHERE clinic_id = ${w.a.clinicId}
        AND type = 'rx.approved'
        AND idempotency_key = ${`rx.approved:${approvedPrescriptionId}:v1`}
    `;
    expect(outboxRow).toBeDefined();
    expect(RxApprovedPayloadSchema.parse(outboxRow?.payload)).toEqual({
      prescription_id: approvedPrescriptionId,
      encounter_id: consultEncounterId,
      patient_id: allergyPatientId,
      prescription_version: 1,
      approved_by: w.a.doctorId,
    });

    // Saving by itself (T-142): the approved words again make no new version, a change does.
    const [approvedRx] = await s.patient`
      SELECT structured_rx FROM prescriptions WHERE id = ${approvedPrescriptionId}`;
    const put = (rx: unknown) =>
      doctorA.call(`/api/consult/${consultEncounterId}/draft`, { method: 'PUT', body: { rx } });
    const same = approvedRx?.structured_rx as RxDraft;
    expect((await put(same)).body.prescription).toMatchObject({ version: 1, status: 'approved' });
    const changed = { ...same, advice: [{ text: 'Rest', source_quote: null }] };
    const both = await Promise.all([put(changed), put(changed)]);
    for (const res of both) {
      expect(res.body.prescription).toMatchObject({ version: 2, status: 'draft' });
    }
    const versions = await s.patient`
      SELECT version, status FROM prescriptions
       WHERE encounter_id = ${consultEncounterId} ORDER BY version`;
    expect([...versions]).toEqual([
      { version: 1, status: 'approved' },
      { version: 2, status: 'draft' },
    ]);
  });

  it('needs a reason for a duplicate medicine, and saves only the reasons it asked for (T-119)', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 8, 'waiting', 2)`;
    const med = (brand: string, generic_salt: string): RxDraft['medications'][number] => ({
      brand,
      generic_salt,
      dose: '1 tablet',
      frequency: 'OD',
      duration: { value: 3, unit: 'days' },
      route: 'oral',
      instructions: null,
      source_quote: null,
      confidence: null,
    });
    const rxOf = (...medications: RxDraft['medications']): RxDraft => ({
      ...makeSyntheticDraft({ dose: null }).rx,
      medications,
    });
    const approve = (rx: RxDraft, overrides: Record<string, string>) =>
      doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx, overrides } });
    const versions = () => s.patient`
      SELECT version, status, safety_overrides FROM prescriptions
      WHERE encounter_id = ${encounterId} ORDER BY version`;

    const twice = rxOf(
      med('ZyntestA', 'levocetirizine 5 mg'),
      med('ZyntestB', 'levocetirizine 5 mg'),
    );
    const checked = await doctorA.call(`/api/consult/${encounterId}/safety-check`, {
      body: { rx: twice },
    });
    expect(checked.body.alerts).toEqual([
      { code: 'DUPLICATE_SALT', severity: 'warn', indexes: [0, 1], salt: 'levocetirizine' },
      // Typed by hand, not in the list: said so, but it blocks nothing (T-057).
      ...[0, 1].map((i) => ({
        code: 'NOT_CHECKED',
        severity: 'warn',
        indexes: [i],
        not_checked: ['allergy', 'dose', 'schedule'],
      })),
    ]);
    const duplicateKey = safetyAlertKey(checked.body.alerts[0]);

    // Refused like an allergy, and nothing is saved.
    const refused = await approve(twice, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('SAFETY_OVERRIDE_REQUIRED');
    expect(refused.body.missing_override_keys).toEqual([duplicateKey]);
    expect((await approve(twice, { [duplicateKey]: ' ok ' })).status).toBe(400);
    expect(await versions()).toHaveLength(0);
    const [enc] = await s.patient`SELECT status FROM encounters WHERE id = ${encounterId}`;
    expect(enc?.status).toBe('waiting');

    // Saved with the salt and the rows, and shown under History. An unasked reason is dropped.
    const duplicate = {
      code: 'DUPLICATE_SALT',
      indexes: [0, 1],
      subject: 'levocetirizine',
      reason: 'Different times of day',
    };
    const saved = await approve(twice, {
      [duplicateKey]: duplicate.reason,
      'ALLERGY:0:penicillin': 'Nobody asked for this',
    });
    expect(saved.status).toBe(200);
    expect((await versions())[0]).toMatchObject({
      status: 'approved',
      safety_overrides: [duplicate],
    });
    const reloaded = await doctorA.call(`/api/consult/${encounterId}`);
    expect(reloaded.body.workspace.history[0]).toMatchObject({
      encounter_id: encounterId,
      safety_overrides: [duplicate],
    });

    // Duplicate and allergy together: each needs its own reason.
    const both = rxOf(med('Augmentin 625', 'amoxicillin + clavulanic acid'), ...twice.medications);
    const allergyKey = 'ALLERGY:0:penicillin';
    const bothDuplicateKey = 'DUPLICATE_SALT:1,2:levocetirizine';
    const half = await approve(both, { [allergyKey]: 'Tolerated before' });
    expect(half.status).toBe(409);
    expect(half.body.missing_override_keys).toEqual([bothDuplicateKey]);
    expect(await versions()).toHaveLength(1);
    const full = await approve(both, {
      [allergyKey]: 'Tolerated before',
      [bothDuplicateKey]: duplicate.reason,
    });
    expect(full.status).toBe(200);
    expect((await versions())[1]?.safety_overrides).toEqual([
      { code: 'ALLERGY', indexes: [0], subject: 'penicillin', reason: 'Tolerated before' },
      { ...duplicate, indexes: [1, 2] },
    ]);

    // Nothing to answer: no reason is needed, and one sent anyway is not saved.
    const single = await approve(rxOf(med('ZyntestA', 'levocetirizine 5 mg')), {
      [duplicateKey]: 'Nobody asked for this',
    });
    expect(single.status).toBe(200);
    expect((await versions())[2]?.safety_overrides).toEqual([]);
  });

  it('approves a typed medicine without a salt, and says that it was not checked (D-057)', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 57, 'waiting', 57)`;
    const rxOf = (brand: string, source_quote: string | null = null): RxDraft => ({
      ...makeSyntheticDraft({ dose: null }).rx,
      medications: [
        {
          brand,
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: null,
          source_quote,
          confidence: null,
        },
      ],
    });
    const check = (rx: RxDraft) =>
      doctorA.call(`/api/consult/${encounterId}/safety-check`, { body: { rx } });
    const approve = (rx: RxDraft) =>
      doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx } });
    const nothingChecked = {
      code: 'NOT_CHECKED',
      severity: 'warn',
      indexes: [0],
      not_checked: ['allergy', 'dose', 'schedule', 'same_medicine'],
    };

    const checked = (await check(rxOf('Qwxzyltor'))).body;
    expect(checked).toMatchObject({ alerts: [nothingChecked], missing: [], approvable: true });

    // Nearly the name of a listed medicine: its checks run, and the note says it is a guess.
    const alike = await check(rxOf('Augmentinn'));
    expect(alike.body.alerts).toContainEqual(nothingChecked);
    expect(alike.body.alerts).toContainEqual(
      expect.objectContaining({ code: 'ALLERGY', severity: 'block' }),
    );
    expect((await approve(rxOf('Augmentinn'))).status).toBe(409);

    // Heard by the scribe and not in the list: the doctor confirms the name first.
    expect((await approve(rxOf('Qwxzyltor', 'Qwxzyltor ek roz'))).status).toBe(409);

    expect((await approve(rxOf('Qwxzyltor'))).status).toBe(200);
  });

  it('leaves out only the checks that are off, and keeps them with the prescription (D-067)', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 67, 'waiting', 67)`;
    const { rx: full } = makeSyntheticDraft({ dose: null });
    const rx = { ...full, medications: full.medications.slice(0, 1) };
    const check = async () =>
      (await doctorA.call(`/api/consult/${encounterId}/safety-check`, { body: { rx } })).body;
    const approve = () => doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx } });
    const turn = (checkId: string, off: boolean) =>
      s.control`INSERT INTO clinic_check_changes (clinic_id, check_id, off, reason, changed_by)
                VALUES (${w.a.clinicId}, ${checkId}, ${off}, 'Made-up reason', ${w.superAdminId})`;

    expect(await check()).toMatchObject({ checks_off: [], missing: [{ index: 0, field: 'dose' }] });
    expect((await approve()).body.code).toBe('INCOMPLETE_RX');
    try {
      // The dose may be missing now, but the allergy still blocks.
      await turn('missing_dose', true);
      expect(await check()).toMatchObject({ checks_off: ['missing_dose'], missing: [] });
      expect((await approve()).body.code).toBe('SAFETY_OVERRIDE_REQUIRED');

      await turn('allergy', true);
      const open = await doctorA.call(`/api/consult/${encounterId}`);
      expect(open.body.workspace.checks_off).toEqual(['allergy', 'missing_dose']);
      const codes = ((await check()).alerts as { code: string }[]).map((a) => a.code);
      expect(codes).not.toContain('ALLERGY');
      const done = await approve();
      expect(done.status).toBe(200);
      // Never filled in.
      expect(done.body.prescription.structured_rx.medications[0].dose).toBeNull();
      const [row] = await s.patient`
        SELECT checks_off FROM prescriptions WHERE id = ${done.body.prescription.id}`;
      expect(row?.checks_off).toEqual(['allergy', 'missing_dose']);
    } finally {
      await turn('missing_dose', false);
      await turn('allergy', false);
    }
    expect((await check()).checks_off).toEqual([]);
    expect((await approve()).body.code).toBe('INCOMPLETE_RX');
  });

  it('keeps a copied dose marked with the draft, and refuses Approve while one is open (T-144)', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 44, 'waiting', 44)`;
    const med = (brand: string, dose = '1 tablet'): RxDraft['medications'][number] => ({
      brand,
      generic_salt: `${brand} salt`,
      dose,
      frequency: 'OD',
      duration: { value: 3, unit: 'days' },
      route: 'oral',
      instructions: null,
      source_quote: null,
      confidence: null,
    });
    const rxOf = (...medications: RxDraft['medications']): RxDraft => ({
      ...makeSyntheticDraft({ dose: null }).rx,
      medications,
    });
    const save = (rx: RxDraft, doses_to_confirm?: number[]) =>
      doctorA.call(`/api/consult/${encounterId}/draft`, {
        method: 'PUT',
        body: { rx, ...(doses_to_confirm ? { doses_to_confirm } : {}) },
      });
    const approve = (rx: RxDraft) =>
      doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx } });
    // Every load is a new page: a reload, or another computer.
    const marks = async () => {
      const { body } = await doctorA.call(`/api/consult/${encounterId}`);
      const { version, status, doses_to_confirm } = body.workspace.prescription;
      return [version, status, doses_to_confirm];
    };

    const copied = rxOf(med('CopyA'), med('CopyB'));
    expect((await save(copied, [1, 0, 9])).body.prescription.doses_to_confirm).toEqual([0, 1]);
    expect(await marks()).toEqual([1, 'draft', [0, 1]]);

    const refused = await approve(copied);
    expect([refused.status, refused.body.code]).toEqual([409, 'COPIED_DOSE_UNCONFIRMED']);
    expect(refused.body.unconfirmed_indexes).toEqual([0, 1]);
    // A changed dose counts as confirmed, the other one stays open.
    const oneChanged = await approve(rxOf(med('CopyA', '2 tablets'), med('CopyB')));
    expect(oneChanged.body.unconfirmed_indexes).toEqual([1]);
    expect(await marks()).toEqual([1, 'draft', [0, 1]]);

    // A page that says nothing about the marks can't clear them.
    expect((await save(rxOf(med('CopyB')))).status).toBe(200);
    expect(await marks()).toEqual([1, 'draft', [0]]);
    expect((await save(copied, [0])).status).toBe(200);
    expect((await approve(copied)).status).toBe(409);

    // Not even around the API.
    await expect(
      s.patient`
        UPDATE prescriptions SET status = 'approved', approved_at = now(), approved_by = ${w.a.doctorId}
         WHERE encounter_id = ${encounterId}`,
    ).rejects.toMatchObject({ constraint_name: 'prescriptions_approved_doses_confirmed' });

    expect((await save(copied, [])).status).toBe(200);
    expect((await approve(copied)).status).toBe(200);
    expect(await marks()).toEqual([1, 'approved', []]);

    // Copied again onto the approved one, word for word: a new draft with its marks.
    expect((await save(copied)).body.prescription.version).toBe(1);
    expect((await save(copied, [0, 1])).status).toBe(200);
    expect(await marks()).toEqual([2, 'draft', [0, 1]]);
    expect((await approve(copied)).status).toBe(409);
    expect((await save(copied, [-1])).status).toBe(400);
  });

  it('still blocks allergy, duplicate and dose problems after an old "off" for safety checks (T-137)', async () => {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
      VALUES (${w.a.clinicId}, 'safety-checks', false, 'override', 'saved before T-137')`;
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 11, 'waiting', 5)`;
    await s.patient`INSERT INTO salts (name, max_daily_mg, source)
      VALUES ('zyntestmol', 4000, 'sample')`;
    const { rx } = makeSyntheticDraft({ dose: '1 tablet' });
    const [first] = rx.medications;
    if (!first) throw new Error('the made-up draft has no medicine');
    const med = (brand: string, generic_salt: string, dose: string | null) => ({
      ...first,
      brand,
      generic_salt,
      dose,
      frequency: 'QID',
      source_quote: null,
      confidence: null,
    });
    const approve = (medications: RxDraft['medications']) =>
      doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx: { ...rx, medications } } });

    const unsaid = await approve([med('ZyntestA', 'levocetirizine 5 mg', null)]);
    expect(unsaid.body.code).toBe('INCOMPLETE_RX');

    const risky = await approve([
      med('Augmentin 625', 'amoxicillin + clavulanic acid', '1 tablet'),
      med('ZyntestP', 'zyntestmol 1000 mg', '2 tablets'),
      med('ZyntestQ', 'zyntestmol 1000 mg', '2 tablets'),
    ]);
    expect(risky.body.code).toBe('SAFETY_OVERRIDE_REQUIRED');
    const keys = (risky.body.missing_override_keys as string[]).map((k) => k.split(':')[0]);
    expect(keys).toEqual(expect.arrayContaining(['ALLERGY', 'DUPLICATE_SALT', 'MAX_DAILY_DOSE']));
  });

  it('names what nobody confirmed, and blocks exactly what it blocked before (T-057)', async () => {
    const doctorA = new Browser();
    await doctorA.signIn(`doctor-${w.a.doctorId}@example.test`);
    const encounterId = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, queue_position)
      VALUES (${encounterId}, ${w.a.clinicId}, ${allergyPatientId}, ${w.a.doctorId}, 9, 'waiting', 3)`;
    // Made-up medicines: one with every fact known, one with none.
    await s.patient`INSERT INTO salts (name, drug_classes, max_daily_mg, source) VALUES
      ('tknownsalt', '{}', 1000, 'sample'), ('topensalt', '{}', NULL, 'cdci')`;
    await s.patient`INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients, schedule) VALUES
      ('Qwxknown 500', 'tknownsalt', 'brand_csv', ${s.patient.json([{ salt: 'tknownsalt', strength_mg: 500 }])}, 'H'),
      ('Zvjopened 500', 'topensalt', 'cdci', ${s.patient.json([{ salt: 'topensalt', strength_mg: 500 }])}, NULL)`;
    const rxOf = (brand: string, generic_salt: string, dose = '1 tablet'): RxDraft => ({
      ...makeSyntheticDraft({ dose: null }).rx,
      medications: [
        {
          brand,
          generic_salt,
          dose,
          frequency: 'OD',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: null,
          source_quote: null,
          confidence: null,
        },
      ],
    });
    const alertsOf = async (rx: RxDraft) =>
      (await doctorA.call(`/api/consult/${encounterId}/safety-check`, { body: { rx } })).body
        .alerts;
    const note = (...not_checked: string[]) => ({
      code: 'NOT_CHECKED',
      severity: 'warn',
      indexes: [0],
      not_checked,
    });

    const listed = rxOf('Qwxknown 500', 'tknownsalt');
    const open = rxOf('Zvjopened 500', 'topensalt');
    const typed = rxOf('Hjkhandtyped', 'tothersalt 5 mg');
    expect(await alertsOf(listed)).toEqual([]);
    expect(await alertsOf(open)).toEqual([note('allergy', 'dose', 'schedule')]);
    expect(await alertsOf(typed)).toEqual([note('allergy', 'dose', 'schedule')]);

    // A check that still works on a typed medicine still runs, and is not called skipped.
    const tooMuch = await alertsOf(rxOf('Hjkhandtyped', 'tknownsalt 500 mg', '3 tablets'));
    expect(tooMuch).toMatchObject([
      { code: 'MAX_DAILY_DOSE', severity: 'block', total_mg: 1500, limit_mg: 1000 },
      note('allergy', 'schedule'),
    ]);
    const allergic = rxOf('Hjkhandtyped', 'penicillin 5 mg');
    expect(await alertsOf(allergic)).toMatchObject([
      { code: 'ALLERGY', severity: 'block' },
      note('allergy', 'dose', 'schedule'),
    ]);

    // T-128: "500 mg" of a one-salt 500 mg tablet is one tablet; what can't be added up is said.
    await s.patient`UPDATE drugs_master SET dosage_form = 'tablet' WHERE brand_name = 'Qwxknown 500'`;
    expect(await alertsOf(rxOf('Qwxknown 500', 'tknownsalt', '500 mg'))).toEqual([]);
    expect(await alertsOf(rxOf('Qwxknown 500', 'tknownsalt', '1500 mg'))).toMatchObject([
      { code: 'MAX_DAILY_DOSE', severity: 'block', total_mg: 1500 },
    ]);
    // T-131: without a space, and as a capsule, it is the same dose. It was read as 500 units.
    await s.patient`UPDATE drugs_master SET dosage_form = 'capsule' WHERE brand_name = 'Qwxknown 500'`;
    expect(await alertsOf(rxOf('Qwxknown 500', 'tknownsalt', '500mg'))).toEqual([]);
    expect(await alertsOf(rxOf('Qwxknown 500', 'tknownsalt', '250mg'))).toEqual([note('dose')]);
    expect(await alertsOf(rxOf('Qwxknown 500', 'tknownsalt', '1500mg'))).toMatchObject([
      { code: 'MAX_DAILY_DOSE', severity: 'block', total_mg: 1500 },
    ]);
    const unclear = rxOf('Qwxknown 500', 'tknownsalt', 'as directed');
    expect(await alertsOf(unclear)).toEqual([note('dose')]);

    // Approve asks for a reason for the allergy, as before, and for nothing because of the note.
    const approve = (rx: RxDraft) =>
      doctorA.call(`/api/consult/${encounterId}/approve`, { body: { rx, overrides: {} } });
    const refused = await approve(allergic);
    expect([refused.status, refused.body.code]).toEqual([409, 'SAFETY_OVERRIDE_REQUIRED']);
    expect(refused.body.missing_override_keys).toHaveLength(1);
    for (const rx of [listed, open, typed, unclear]) expect((await approve(rx)).status).toBe(200);
  });
});
