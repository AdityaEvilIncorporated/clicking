import type { Page } from '@playwright/test';

// A made-up patient and a made-up server for the consultation screen.

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
export const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000e0a01';
export const ENCOUNTER_2 = '00000000-0000-4000-8000-0000000e0a02';
const PATIENT_ID = '00000000-0000-4000-8000-0000000000p1';

export function makeWorkspace(opts: { empty?: boolean; checksOff?: string[] } = {}) {
  const medications = opts.empty
    ? []
    : [
        {
          brand: 'Dolo 650 Tab',
          generic_salt: 'Paracetamol 650 mg',
          dose: '1 tablet',
          frequency: '1-1-1',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Dolo 650 subah dopahar raat paanch din',
          confidence: 0.96,
        },
        {
          brand: 'Azee',
          generic_salt: 'Azithromycin 500 mg',
          dose: '1 tablet',
          frequency: '1-0-0',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Azee subah ek goli teen din',
          confidence: 0.78,
        },
        {
          brand: 'Augmentin 625 Duo',
          generic_salt: 'Amoxicillin 500 mg + Clavulanic Acid 125 mg',
          dose: null,
          frequency: '1-0-1',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Augmentin subah shaam',
          confidence: 0.55,
        },
      ];

  const aiDraft = opts.empty
    ? null
    : {
        version: 1,
        provider: 'mock',
        moved_to_prior_meds: 0,
        approvable_as_is: false,
        alerts: [{ code: 'ALLERGY', severity: 'block', indexes: [2], allergen: 'penicillin' }],
        rx: {
          audio_quality: 'ok',
          chief_complaints: [
            { text: 'Fever, dry cough x 3 days', source_quote: null, confidence: null },
          ],
          diagnosis: [
            {
              text: 'Acute Viral Fever',
              certainty: 'provisional',
              source_quote: null,
              confidence: null,
            },
          ],
          medications,
          investigations: [{ name: 'CBC if fever > 5 days', source_quote: null }],
          advice: [{ text: 'Steam inhalation, stay hydrated', source_quote: null }],
          follow_up: { after_days: 3, condition: null, source_quote: null },
          prior_meds_mentioned_not_prescribed: [],
        },
        review: [
          {
            status: 'GREEN',
            flags: [],
            grounding: { overlap: 0.95, speaker: 'doctor' },
            needs_doctor_input: [],
            removed: [],
            match: {
              drug_id: 'd1',
              brand: 'Dolo 650 Tab',
              generic_salt: 'Paracetamol 650 mg',
              score: 0.98,
              band: 'GREEN',
            },
            candidates: [],
          },
          {
            status: 'AMBER',
            flags: ['LOW_MATCH'],
            grounding: { overlap: 0.85, speaker: 'doctor' },
            needs_doctor_input: [],
            removed: [],
            match: null,
            candidates: [
              {
                drug_id: 'd2',
                brand: 'Azee 500 Tab',
                generic_salt: 'Azithromycin 500 mg',
                score: 0.81,
                band: 'AMBER',
              },
              {
                drug_id: 'd3',
                brand: 'Azithral 500 Tab',
                generic_salt: 'Azithromycin 500 mg',
                score: 0.74,
                band: 'AMBER',
              },
            ],
          },
          {
            status: 'RED',
            flags: ['UNGROUNDED', 'NEEDS_INPUT'],
            grounding: { overlap: 0.35, speaker: 'doctor' },
            needs_doctor_input: ['dose'],
            removed: [],
            match: null,
            candidates: [],
          },
        ],
      };

  const safetyAlerts = opts.empty
    ? []
    : [{ code: 'ALLERGY', severity: 'block', indexes: [2], allergen: 'penicillin' }];

  return {
    encounter: {
      id: ENCOUNTER_ID,
      token_number: 4,
      status: 'in_consult',
      vitals: { bp_systolic: 140, bp_diastolic: 90, temperature_f: 100.2, weight_kg: 72 },
      created_at: '2026-12-19T09:00:00.000Z',
    },
    patient: {
      id: PATIENT_ID,
      full_name: 'Test Ramesh Verma',
      phone: '+919000012345',
      age_years: 48,
      sex: 'male',
      weight_kg: 72,
      abha_number: null,
      allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
    },
    clinic: {
      id: CLINIC_ID,
      name: 'Test Arogya Clinic',
      city: 'Pune',
      state: 'Maharashtra',
      letterhead: {
        mode: 'blank',
        paper_size: 'A4',
        top_margin_mm: 28,
        bottom_margin_mm: 24,
        left_margin_mm: 16,
      },
      doctor_name: 'Dr. Ananya Sharma',
      doctor_profile: {
        qualifications: ['MBBS', 'MD'],
        registration_number: '2018/04/1942',
        council: 'MMC',
        specialty: 'General Medicine',
        signature_url: null,
      },
    },
    prescription: {
      id: '00000000-0000-4000-8000-0000000000r1',
      version: 1,
      status: 'draft',
      structured_rx: aiDraft
        ? aiDraft.rx
        : {
            audio_quality: null,
            chief_complaints: [],
            diagnosis: [],
            medications: [],
            investigations: [],
            advice: [],
            follow_up: null,
            prior_meds_mentioned_not_prescribed: [],
          },
      ai_draft_rx: aiDraft,
      approved_at: null,
      approved_by: null,
    },
    safety_alerts: safetyAlerts,
    missing: opts.empty ? [] : [{ index: 2, field: 'dose' }],
    checks_off: opts.checksOff ?? [],
    ambient_consent_granted: true,
    scribe_mode: 'ambient' as const,
    history: [
      {
        id: '00000000-0000-4000-8000-0000000000r0',
        encounter_id: ENCOUNTER_2,
        version: 1,
        approved_at: '2026-12-01T10:00:00.000Z',
        structured_rx: {
          audio_quality: null,
          chief_complaints: [{ text: 'Cold', source_quote: null, confidence: null }],
          diagnosis: [
            { text: 'URTI', certainty: 'confirmed', source_quote: null, confidence: null },
          ],
          medications: [
            {
              brand: 'Dolo 650 Tab',
              generic_salt: 'Paracetamol 650 mg',
              dose: '1 tablet',
              frequency: '1-0-1',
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
        },
      },
    ],
  };
}

export async function mockConsultApi(
  page: Page,
  opts: { enabledDocks: string[]; empty?: boolean; checksOff?: string[] },
) {
  const workspace = makeWorkspace({ empty: opts.empty ?? false, checksOff: opts.checksOff ?? [] });
  let approvedCount = 0;

  await page.route('**/api/docks', async (route) => {
    await route.fulfill({ status: 200, json: { ok: true, enabled: opts.enabledDocks } });
  });

  await page.route('**/api/realtime/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'event: connected\ndata: {"type":"connected"}\n\n',
    });
  });

  await page.route('**/api/consult/queue', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        items: [
          {
            encounter_id: ENCOUNTER_ID,
            token_number: 4,
            status: 'in_consult',
            queue_position: 1,
            created_at: '2026-12-19T09:00:00.000Z',
            patient: {
              id: PATIENT_ID,
              full_name: 'Test Ramesh Verma',
              age_years: 48,
              sex: 'male',
              allergies: workspace.patient.allergies,
            },
          },
          {
            encounter_id: ENCOUNTER_2,
            token_number: 5,
            status: 'waiting',
            queue_position: 2,
            created_at: '2026-12-19T09:10:00.000Z',
            patient: {
              id: '00000000-0000-4000-8000-0000000000p2',
              full_name: 'Test Sunita Deshmukh',
              age_years: 58,
              sex: 'female',
              allergies: [],
            },
          },
        ],
      },
    });
  });

  await page.route(`**/api/consult/${ENCOUNTER_ID}`, async (route) => {
    await route.fulfill({ status: 200, json: { ok: true, workspace } });
  });

  await page.route('**/api/consult/active', async (route) => {
    await route.fulfill({ status: 200, json: { ok: true, workspace } });
  });

  await page.route('**/api/drugs/search**', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        matches: [
          {
            drug_id: 'd1',
            brand_name: 'Dolo 650',
            generic_salt: 'Paracetamol 650 mg',
            strength: '650 mg',
            dosage_form: 'tablet',
            schedule: 'OTC',
            score: 0.99,
            band: 'GREEN',
            ingredients: [{ salt: 'paracetamol', strength_mg: 650 }],
            drug_classes: ['analgesic'],
          },
        ],
      },
    });
  });

  await page.route(`**/api/consult/${ENCOUNTER_ID}/safety-check`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      rx?: { medications?: { generic_salt?: string | null }[] };
    };
    const meds = body.rx?.medications ?? [];
    const alerts: Record<string, unknown>[] = [];
    meds.forEach((m, idx) => {
      if ((m.generic_salt ?? '').toLowerCase().includes('amoxicillin')) {
        alerts.push({ code: 'ALLERGY', severity: 'block', indexes: [idx], allergen: 'penicillin' });
      }
      if (m.generic_salt === null) {
        alerts.push({
          code: 'NOT_CHECKED',
          severity: 'warn',
          indexes: [idx],
          not_checked: ['allergy', 'dose', 'schedule', 'same_medicine'],
        });
      }
    });
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        alerts,
        missing: [],
        matchedDrugIds: meds.map(() => null),
        checks_off: opts.checksOff ?? [],
        approvable: !alerts.some((a) => a.severity === 'block'),
      },
    });
  });

  await page.route(`**/api/consult/${ENCOUNTER_ID}/draft`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        prescription: {
          id: '00000000-0000-4000-8000-0000000000r1',
          version: 1,
          status: 'draft',
          structured_rx: body.rx,
          approved_at: null,
          approved_by: null,
        },
        safety_alerts: [],
        missing: [],
      },
    });
  });

  await page.route(`**/api/consult/${ENCOUNTER_ID}/approve`, async (route) => {
    approvedCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        prescription: {
          id: '00000000-0000-4000-8000-0000000000r1',
          version: approvedCount,
          status: 'approved',
          structured_rx: body.rx,
          edit_diff: { had_ai_draft: true },
          approved_at: new Date().toISOString(),
          approved_by: 'doc-1',
          approver: {
            name: 'Dr. Saved Approver',
            qualifications: ['MBBS'],
            council: 'Test Medical Council',
            registration_number: 'TEST-77001',
          },
        },
        safety_alerts: [],
        handoff: {
          encounter_id: ENCOUNTER_ID,
          prescription_id: '00000000-0000-4000-8000-0000000000r1',
          version: approvedCount,
        },
      },
    });
  });

  return { getApprovedCount: () => approvedCount };
}
