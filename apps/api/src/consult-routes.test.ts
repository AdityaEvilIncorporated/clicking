import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DrugMatch } from '@clinic-os/db/drugs';
import { EditDiffSchema, type ApprovableRx, type RxDraft } from '@clinic-os/schemas';
import { SCRIBE_DRAFT_VERSION, type ScribeDraft } from '@clinic-os/scribe';
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import type { MiddlewareHandler } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  computeRxEditDiff,
  findUnconfirmedUngrounded,
  parseUnitsPerAdmin,
  resolveDosingForSafety,
  safetyAlertKey,
  tabletsFirst,
} from './consult-routes';
import { createApp } from './index';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-0000000001a1';
const ENCOUNTER_A = '00000000-0000-4000-8000-0000000002a1';

function sessionAs(role: 'owner' | 'doctor' | 'receptionist' | 'nurse', clinicId = CLINIC_A) {
  const mw: MiddlewareHandler = async (c, next) => {
    const session: AuthenticatedContext = {
      user: {
        id: USER_A,
        email: 'synthetic.doctor@example.test',
        full_name: 'Dr Synthetic',
        is_super_admin: false,
        two_factor_enabled: false,
      },
      memberships: [
        {
          clinic_id: clinicId,
          clinic_name: 'Synthetic Clinic',
          clinic_slug: 'synthetic-clinic',
          city: 'Testpur',
          role,
        },
      ],
      activeClinicId: clinicId,
      activeRole: role,
    };
    c.set('session', session);
    c.set('clinic', { userId: USER_A, clinicId });
    c.set('role', role);
    await next();
  };
  return mw;
}

function baseDraft(medications: RxDraft['medications'] = []): RxDraft {
  return {
    chief_complaints: [{ text: 'Fever 2 days', source_quote: 'bukhar do din se', confidence: 0.9 }],
    diagnosis: [
      {
        text: 'Viral fever',
        certainty: 'provisional',
        source_quote: 'viral lag raha hai',
        confidence: 0.85,
      },
    ],
    investigations: [],
    advice: [{ text: 'Rest and fluids', source_quote: 'aaram aur paani' }],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: { after_days: 3, condition: 'if fever persists', source_quote: 'teen din baad' },
    audio_quality: 'ok',
    medications,
  };
}

function completeMed(overrides: Partial<ApprovableRx['medications'][number]> = {}) {
  return {
    brand: 'Dolo 650',
    generic_salt: 'Paracetamol 650 mg',
    dose: '1 tablet',
    frequency: 'TDS' as const,
    duration: { value: 3, unit: 'days' as const },
    route: 'oral' as const,
    instructions: 'after food',
    source_quote: 'Dolo 650 subah dopahar raat teen din',
    confidence: 0.92,
    ...overrides,
  };
}

describe('the order of the medicine search', () => {
  const hit = (id: string, form: string, mg: number, score = 0.775, clinic: string | null = null) =>
    ({
      drug: {
        id,
        clinic_id: clinic,
        dosage_form: form,
        ingredients: [{ salt: 's', strength_mg: mg }],
      },
      score,
      band: 'AMBER',
      stages: [],
    }) as unknown as DrugMatch;
  const ids = (hits: DrugMatch[]) => tabletsFirst(hits).map((h) => h.drug.id);

  it('puts tablets before syrups and drips, the smaller strength first', () => {
    expect(
      ids([
        hit('drip', 'solution for infusion', 1000),
        hit('t1000', 'oral tablet', 1000),
        hit('syrup', 'oral suspension', 120),
        hit('t650', 'oral tablet', 650),
      ]),
    ).toEqual(['t650', 't1000', 'syrup', 'drip']);
  });

  it('never moves a medicine past one that fits better, and keeps the clinic’s own first', () => {
    expect(
      ids([
        hit('best', 'oral suspension', 120, 0.9),
        hit('a', 'oral tablet', 500),
        hit('own', 'oral suspension', 60, 0.775, 'c1'),
        hit('worse', 'oral tablet', 10, 0.4),
      ]),
    ).toEqual(['best', 'own', 'a', 'worse']);
  });
});

describe('consult pure helpers (T-022)', () => {
  it('safetyAlertKey produces deterministic, sorted, lowercased keys', () => {
    expect(
      safetyAlertKey({
        code: 'ALLERGY',
        severity: 'block',
        indexes: [2, 0],
        allergen: '  Penicillin ',
      }),
    ).toBe('ALLERGY:0,2:penicillin');

    expect(
      safetyAlertKey({
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [1, 0],
        salt: 'Paracetamol',
        total_mg: 5200,
        limit_mg: 4000,
      }),
    ).toBe('MAX_DAILY_DOSE:0,1:paracetamol@5200');

    expect(
      safetyAlertKey({
        code: 'PEDIATRIC_WEIGHT_MISSING',
        severity: 'warn',
        indexes: [0],
      }),
    ).toBe('PEDIATRIC_WEIGHT_MISSING:0');
  });

  it('parseUnitsPerAdmin extracts positive numeric units and handles half/invalid strings', () => {
    expect(parseUnitsPerAdmin(null)).toBeNull();
    expect(parseUnitsPerAdmin('')).toBeNull();
    expect(parseUnitsPerAdmin('   ')).toBeNull();
    expect(parseUnitsPerAdmin('0 tablets')).toBeNull();
    expect(parseUnitsPerAdmin('as directed')).toBeNull();
    expect(parseUnitsPerAdmin('1 tablet')).toBe(1);
    expect(parseUnitsPerAdmin('0.5 tab')).toBe(0.5);
    expect(parseUnitsPerAdmin('  2.5 ml ')).toBe(2.5);
    expect(parseUnitsPerAdmin('half')).toBe(0.5);
    expect(parseUnitsPerAdmin('Half tablet')).toBe(0.5);
    // Mass/concentration strings must never be treated as tablet counts (AGENTS A1.3).
    expect(parseUnitsPerAdmin('500 mg')).toBeNull();
    expect(parseUnitsPerAdmin('500mg')).toBeNull();
    expect(parseUnitsPerAdmin('1 g')).toBeNull();
    expect(parseUnitsPerAdmin('250 mcg')).toBeNull();
    expect(parseUnitsPerAdmin('1000 IU')).toBeNull();
  });

  it('resolveDosingForSafety pairs n-n-n patterns with units_per_admin = 1 to avoid double/under-counting', () => {
    expect(resolveDosingForSafety('2 tablets', '2-0-2')).toEqual({
      units_per_admin: 1,
      admins_per_day: 4,
    });
    expect(resolveDosingForSafety('0.5 tablet', '0.5-0-0.5')).toEqual({
      units_per_admin: 1,
      admins_per_day: 1,
    });
    expect(resolveDosingForSafety('2 tablets', 'TDS')).toEqual({
      units_per_admin: 2,
      admins_per_day: 3,
    });
    expect(resolveDosingForSafety('500 mg', 'TDS')).toEqual({
      units_per_admin: null,
      admins_per_day: 3,
    });
  });

  it('computeRxEditDiff returns null for manual prescriptions without an AI draft', () => {
    const signed: ApprovableRx = {
      ...baseDraft([completeMed()]),
      medications: [completeMed()],
    };
    const diff = computeRxEditDiff(null, signed);
    expect(diff).toBeNull();
  });

  it('computeRxEditDiff produces valid EditDiffSchema JSON Pointer entries for edited AI drafts', () => {
    const aiRx = baseDraft([
      {
        ...completeMed(),
        dose: null,
        duration: null,
      },
      completeMed({
        brand: 'OldDrug 10',
        generic_salt: 'cetirizine 10 mg',
        source_quote: 'OldDrug raat ko',
      }),
    ]);
    const signed: ApprovableRx = {
      ...baseDraft([
        completeMed({ dose: '1 tablet', duration: { value: 5, unit: 'days' } }),
        completeMed({
          brand: 'Pan 40',
          generic_salt: 'pantoprazole 40 mg',
          frequency: 'OD',
          source_quote: null,
        }),
      ]),
      diagnosis: [
        {
          text: 'Acute pharyngitis',
          certainty: 'confirmed',
          source_quote: null,
          confidence: null,
        },
      ],
      follow_up: { after_days: 5, condition: 'review', source_quote: null },
      medications: [
        completeMed({ dose: '1 tablet', duration: { value: 5, unit: 'days' } }),
        completeMed({
          brand: 'Pan 40',
          generic_salt: 'pantoprazole 40 mg',
          frequency: 'OD',
          source_quote: null,
        }),
      ],
    };

    const diff = computeRxEditDiff(aiRx, signed);
    expect(diff).not.toBeNull();
    expect(EditDiffSchema.parse(diff)).toEqual(diff);
    expect(diff).toContainEqual({
      op: 'replace',
      path: '/medications/0/dose',
      before: null,
      after: '1 tablet',
    });
    expect(diff).toContainEqual({
      op: 'replace',
      path: '/medications/0/duration',
      before: null,
      after: { value: 5, unit: 'days' },
    });
    expect(diff).toContainEqual({
      op: 'replace',
      path: '/diagnosis/0/text',
      before: 'Viral fever',
      after: 'Acute pharyngitis',
    });
  });

  it('findUnconfirmedUngrounded flags RED UNGROUNDED rows until confirmed or removed', () => {
    const med0 = completeMed({ brand: 'Dolo 650', source_quote: 'Dolo 650 TDS' });
    const med1 = completeMed({ brand: 'PhantomMed 50', source_quote: 'PhantomMed nightly' });
    const med2 = completeMed({ brand: 'AmberMed 20', source_quote: 'AmberMed once' });

    const aiDraft: ScribeDraft = {
      version: SCRIBE_DRAFT_VERSION,
      rx: baseDraft([med0, med1, med2]),
      review: [
        {
          status: 'GREEN',
          flags: [],
          grounding: { overlap: 0.95, speaker: 'doctor' },
          needs_doctor_input: [],
          removed: [],
          match: null,
          candidates: [],
        },
        {
          status: 'RED',
          flags: ['UNGROUNDED'],
          grounding: { overlap: 0.2, speaker: 'doctor' },
          needs_doctor_input: [],
          removed: [],
          match: null,
          candidates: [],
        },
        {
          status: 'AMBER',
          flags: ['LOW_MATCH'],
          grounding: { overlap: 0.85, speaker: 'doctor' },
          needs_doctor_input: [],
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

    expect(findUnconfirmedUngrounded(null, aiDraft.rx, [])).toEqual([]);
    // Heard, but not in the list and without a salt: the doctor confirms the name (D-057). A name
    // the doctor typed is theirs already.
    const unlisted = completeMed({ brand: 'Testolo', source_quote: 'Testolo do baar' });
    const unknown = baseDraft([{ ...unlisted, generic_salt: null }]);
    expect(findUnconfirmedUngrounded(null, unknown, [])).toEqual([0]);
    expect(findUnconfirmedUngrounded(null, unknown, [0])).toEqual([]);
    const typed = baseDraft([{ ...unlisted, generic_salt: null, source_quote: null }]);
    expect(findUnconfirmedUngrounded(null, typed, [])).toEqual([]);
    expect(findUnconfirmedUngrounded(aiDraft, aiDraft.rx, [])).toEqual([1]);
    expect(findUnconfirmedUngrounded(aiDraft, aiDraft.rx, [1])).toEqual([]);

    // Removing the ungrounded row clears the gate without needing confirmation.
    const withoutUngrounded = baseDraft([med0, med2]);
    expect(findUnconfirmedUngrounded(aiDraft, withoutUngrounded, [])).toEqual([]);

    // Matching still works case-insensitively even if the doctor reordered rows.
    const reordered = baseDraft([
      completeMed({ brand: 'phantommed 50', source_quote: null }),
      med0,
    ]);
    expect(findUnconfirmedUngrounded(aiDraft, reordered, [])).toEqual([0]);
    expect(findUnconfirmedUngrounded(aiDraft, reordered, [0])).toEqual([]);

    // A one-step reading has no transcript behind it, so every row waits for the doctor.
    const oneStep: ScribeDraft = {
      ...aiDraft,
      review: aiDraft.review.map((r) => ({
        ...r,
        status: 'AMBER',
        flags: ['QUOTE_UNCHECKED'],
      })),
    };
    expect(findUnconfirmedUngrounded(oneStep, oneStep.rx, [])).toEqual([0, 1, 2]);
    expect(findUnconfirmedUngrounded(oneStep, oneStep.rx, [0, 2])).toEqual([1]);
  });
});

describe('consult API route guards & deterministic approval gate (T-022)', () => {
  it('returns 401 when unauthenticated on consult endpoints', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      storage: createMemoryStorage(),
    });

    for (const [method, path] of [
      ['GET', '/api/consult/queue'],
      ['GET', '/api/consult/active'],
      ['GET', `/api/consult/${ENCOUNTER_A}`],
      ['GET', '/api/drugs/search?q=dolo'],
      ['PATCH', `/api/consult/${ENCOUNTER_A}/vitals`],
      ['POST', `/api/consult/${ENCOUNTER_A}/safety-check`],
      ['PUT', `/api/consult/${ENCOUNTER_A}/draft`],
      ['POST', `/api/consult/${ENCOUNTER_A}/approve`],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('returns 403 for receptionist role on prescribe endpoints (approve & draft)', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('receptionist'),
      storage: createMemoryStorage(),
    });

    const approveRes = await app.request(`/api/consult/${ENCOUNTER_A}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rx: baseDraft([completeMed()]) }),
    });
    expect(approveRes.status).toBe(403);

    const draftRes = await app.request(`/api/consult/${ENCOUNTER_A}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rx: baseDraft([completeMed()]) }),
    });
    expect(draftRes.status).toBe(403);
  });

  it('returns 400 INCOMPLETE_RX with deterministic missing list when dose, frequency or duration is null', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('doctor'),
      storage: createMemoryStorage(),
    });

    const cases = [
      { field: 'dose', med: { ...completeMed(), dose: null } },
      { field: 'frequency', med: { ...completeMed(), frequency: null } },
      { field: 'duration', med: { ...completeMed(), duration: null } },
    ] as const;

    for (const c of cases) {
      const res = await app.request(`/api/consult/${ENCOUNTER_A}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rx: baseDraft([c.med]) }),
      });
      expect(res.status, `null ${c.field}`).toBe(400);
      const body = (await res.json()) as {
        ok: boolean;
        code: string;
        missing: Array<{ index: number; field: string }>;
      };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('INCOMPLETE_RX');
      expect(body.missing).toEqual([{ index: 0, field: c.field }]);
    }

    // Multiple missing fields across multiple rows are all reported deterministically.
    const multiRes = await app.request(`/api/consult/${ENCOUNTER_A}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rx: baseDraft([
          { ...completeMed(), dose: null, frequency: null },
          { ...completeMed({ brand: 'Augmentin 625' }), generic_salt: null, duration: null },
        ]),
      }),
    });
    expect(multiRes.status).toBe(400);
    const multiBody = (await multiRes.json()) as {
      code: string;
      missing: Array<{ index: number; field: string }>;
    };
    expect(multiBody.code).toBe('INCOMPLETE_RX');
    expect(multiBody.missing).toEqual([
      { index: 0, field: 'dose' },
      { index: 0, field: 'frequency' },
      { index: 1, field: 'duration' },
    ]);
  });

  it('never leaks PII or transcript text in error responses', async () => {
    const app = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: sessionAs('doctor'),
      storage: createMemoryStorage(),
    });

    const piiName = 'SYNTH_PATIENT_SECRET_991';
    const piiPhone = '+919876543210';
    const piiQuote = 'SYNTH_TRANSCRIPT_QUOTE_XYZ';

    // 1. Zod validation error with PII embedded in rejected values
    const zodRes = await app.request(`/api/consult/${ENCOUNTER_A}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rx: {
          ...baseDraft([
            {
              ...completeMed({ source_quote: `${piiName} ${piiPhone} ${piiQuote}` }),
              frequency: `INVALID_${piiName}`,
            },
          ]),
        },
      }),
    });
    expect(zodRes.status).toBe(400);
    const zodText = await zodRes.text();
    expect(zodText).not.toContain(piiName);
    expect(zodText).not.toContain(piiPhone);
    expect(zodText).not.toContain(piiQuote);

    // 2. INCOMPLETE_RX error with PII embedded in source_quote / brand
    const incRes = await app.request(`/api/consult/${ENCOUNTER_A}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rx: baseDraft([
          {
            ...completeMed({
              brand: piiName,
              source_quote: `${piiPhone} ${piiQuote}`,
            }),
            dose: null,
          },
        ]),
      }),
    });
    expect(incRes.status).toBe(400);
    const incText = await incRes.text();
    expect(incText).not.toContain(piiName);
    expect(incText).not.toContain(piiPhone);
    expect(incText).not.toContain(piiQuote);

    // 3. Invalid JSON body
    const badJsonRes = await app.request(`/api/consult/${ENCOUNTER_A}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: `{"rx":"${piiName} ${piiPhone}`,
    });
    expect(badJsonRes.status).toBe(500);
    const badJsonText = await badJsonRes.text();
    expect(badJsonText).not.toContain(piiName);
    expect(badJsonText).not.toContain(piiPhone);

    // 4. Invalid UUID path param containing PII
    const badUuidRes = await app.request(`/api/consult/${piiName}/vitals`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bp_systolic: 120, bp_diastolic: 80 }),
    });
    expect(badUuidRes.status).toBe(400);
    const badUuidText = await badUuidRes.text();
    expect(badUuidText).not.toContain(piiName);
  });
});
