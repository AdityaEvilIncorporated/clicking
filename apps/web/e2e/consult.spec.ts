import { expect, test } from '@playwright/test';
import { fakeServer } from './scribe-harness';

// T-022: Consultation workspace A2 (/consult) with flags, hover quotes, approve-blocking,
// ambient-scribe slot, and manual fallback when dock is OFF.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000e0a01';
const ENCOUNTER_2 = '00000000-0000-4000-8000-0000000e0a02';
const PATIENT_ID = '00000000-0000-4000-8000-0000000000p1';

function makeWorkspace(opts: { empty?: boolean } = {}) {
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
      vitals: { bp: '140/90', temp_f: 100.2, weight_kg: 72 },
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

async function mockConsultApi(
  page: import('@playwright/test').Page,
  opts: { enabledDocks: string[]; empty?: boolean },
) {
  const workspace = makeWorkspace(opts.empty ? { empty: true } : {});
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
    });
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        alerts,
        missing: [],
        matchedDrugIds: meds.map(() => null),
        approvable: alerts.length === 0,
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

test.describe('Consultation Workspace A2 (T-022)', () => {
  test('draft states -> resolve null dose + ungrounded + allergy override -> approve succeeds + Stitch screenshot', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const externalFonts: string[] = [];
    page.on('request', (req) => {
      const u = req.url();
      if (u.includes('fonts.googleapis.com') || u.includes('fonts.gstatic.com')) {
        externalFonts.push(u);
      }
    });

    const api = await mockConsultApi(page, { enabledDocks: ['ambient-scribe'] });
    await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe`);

    // Patient header, queue popover, and zero anti-clutter tokens
    await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByText('Allergy: Penicillin')).toBeVisible();
    await expect(page.getByText('BP 140/90 · 100.2°F · 72kg')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toBeVisible();
    await expect(page.locator('text=slot:')).toHaveCount(0);
    await expect(page.locator('text=Verified')).toHaveCount(0);

    // Screenshot of blocked A2 state for Stitch comparison
    await page.screenshot({ path: 'test-results/consult-a2.png', fullPage: false });

    // Queue popover opens and lists waiting patient
    await page.getByRole('button', { name: 'Queue (2)' }).click();
    await expect(page.getByText('Test Sunita Deshmukh · 58F')).toBeVisible();
    await page.getByRole('button', { name: 'Queue (2)' }).click();

    // Hover/click info icon on verified Dolo 650 row shows 1-line source quote
    await page.getByRole('button', { name: 'View source quote for Dolo 650 Tab' }).click();
    await expect(page.getByRole('tooltip')).toContainText('Dolo 650 subah dopahar raat paanch din');

    // Approve button is blocked initially
    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeDisabled();
    await expect(
      page.getByText('1 missing dose · 1 unconfirmed medicine · 1 allergy alert'),
    ).toBeVisible();

    // 1. Resolve null dose via 1-tap Select dose popover
    await page.locator('[data-missing-field="dose"]').click();
    await page
      .getByRole('listbox', { name: 'Dose options' })
      .getByRole('button', { name: '1 tablet', exact: true })
      .click();

    // 2. Pick AMBER candidate
    await page.getByRole('button', { name: 'Azee', exact: true }).click();
    await page.getByRole('button', { name: /Azee 500 Tab/ }).click();

    // 3. Confirm RED ungrounded row
    await page.getByRole('button', { name: 'Keep', exact: true }).click();

    // 4. Provide Penicillin allergy override reason
    await page
      .getByLabel('Override reason for ALLERGY')
      .fill('Patient tolerated oral amoxicillin previously');
    await page.getByRole('button', { name: 'Confirm override' }).click();

    // Now Approve is enabled!
    await expect(approveBtn).toBeEnabled();
    await approveBtn.click();

    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);

    // Language switcher renders strictly one language at a time
    await page.getByLabel('Prescription language').selectOption('hi');
    await expect(page.locator('article[data-rx-lang="hi"]')).toContainText('दवाइयाँ');
    await page.getByLabel('Prescription language').selectOption('en');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Rx');

    expect(externalFonts).toEqual([]);
  });

  test('works without ambient-scribe dock via manual entry + typeahead', async ({ page }) => {
    const api = await mockConsultApi(page, { enabledDocks: [], empty: true });
    await page.goto(`/consult/${ENCOUNTER_ID}`);

    await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);

    // Add medicine from drug master typeahead
    await page.getByLabel('Add medicine').fill('Dolo');
    await page.getByRole('button', { name: /Dolo 650/ }).click();

    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeDisabled();

    // Resolve dose, frequency, days
    await page.locator('[data-missing-field="dose"]').click();
    await page.getByRole('button', { name: '1 tablet', exact: true }).click();
    await page.locator('[data-missing-field="frequency"]').click();
    await page.getByRole('button', { name: '1-1-1', exact: true }).click();
    await page.locator('[data-missing-field="duration"]').click();
    await page.getByRole('button', { name: '5d', exact: true }).click();

    await expect(approveBtn).toBeEnabled();
    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);
  });

  test('ambient-scribe slot records with fake mic, extracts draft into consult, and wipes audio', async ({
    page,
  }) => {
    const srv = fakeServer(page);
    await mockConsultApi(page, { enabledDocks: ['ambient-scribe'], empty: true });
    await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe&scribe_vad=off`);

    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(1_400);
    await page.getByRole('button', { name: 'Pause recording' }).click();
    await expect.poll(async () => (await srv.storage.list('scribe-audio/')).length).toBe(1);

    await page.getByRole('button', { name: 'Finish' }).click();
    // Mock extractor populates Dolo 650 into the consult workspace & live Rx preview
    await expect(page.getByText('Dolo 650').first()).toBeVisible();
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Dolo 650');
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
  });
});
