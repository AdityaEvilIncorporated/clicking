import { expect, test } from './signed-in';

// T-023: Fallbacks — Quick Dictation (push-to-talk <= 60 s) + Repeat Last Rx
// Both must work when ambient-scribe is OFF or its per-clinic gate is closed.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000e2301';
const PRIOR_ENCOUNTER_ID = '00000000-0000-4000-8000-0000000e2300';
const PATIENT_ID = '00000000-0000-4000-8000-0000000000p1';
const PRIOR_RX_ID = '00000000-0000-4000-8000-0000000023r0';

const PRIOR_APPROVED_RX = {
  audio_quality: null,
  chief_complaints: [{ text: 'BP follow-up', source_quote: null, confidence: null }],
  diagnosis: [
    {
      text: 'Essential hypertension',
      certainty: 'confirmed' as const,
      source_quote: null,
      confidence: null,
    },
  ],
  medications: [
    {
      brand: 'Telma 40',
      generic_salt: 'Telmisartan 40 mg',
      dose: '1 tablet',
      frequency: '1-0-0',
      duration: { value: 30, unit: 'days' as const },
      route: 'oral' as const,
      instructions: 'after food',
      source_quote: null,
      confidence: null,
    },
    {
      brand: 'Amlokind 5',
      generic_salt: 'Amlodipine 5 mg',
      dose: '1 tablet',
      frequency: '0-0-1',
      duration: { value: 30, unit: 'days' as const },
      route: 'oral' as const,
      instructions: 'after food',
      source_quote: null,
      confidence: null,
    },
  ],
  investigations: [{ name: 'Serum Creatinine', source_quote: null }],
  advice: [{ text: 'Low salt diet', source_quote: null }],
  follow_up: null,
  prior_meds_mentioned_not_prescribed: [],
};

const MANUAL_WORKING_RX = {
  audio_quality: null,
  chief_complaints: [{ text: 'Acidity', source_quote: null, confidence: null }],
  diagnosis: [
    { text: 'Gastritis', certainty: 'provisional' as const, source_quote: null, confidence: null },
  ],
  medications: [
    {
      brand: 'Pan 40 Tab',
      generic_salt: 'Pantoprazole 40 mg',
      dose: '1 tablet',
      frequency: '1-0-0',
      duration: { value: 5, unit: 'days' as const },
      route: 'oral' as const,
      instructions: 'before food',
      source_quote: null,
      confidence: null,
    },
  ],
  investigations: [],
  advice: [{ text: 'Avoid spicy food', source_quote: null }],
  follow_up: null,
  prior_meds_mentioned_not_prescribed: [],
};

const EMPTY_RX = {
  audio_quality: null,
  chief_complaints: [],
  diagnosis: [],
  medications: [],
  investigations: [],
  advice: [],
  follow_up: null,
  prior_meds_mentioned_not_prescribed: [],
};

function makeWorkspace(opts: {
  structuredRx: typeof MANUAL_WORKING_RX | typeof EMPTY_RX;
  consent?: boolean;
}) {
  return {
    encounter: {
      id: ENCOUNTER_ID,
      token_number: 7,
      status: 'in_consult',
      vitals: { bp_systolic: 132, bp_diastolic: 84, temperature_f: 99.1, weight_kg: 68 },
      created_at: '2026-12-20T09:00:00.000Z',
    },
    patient: {
      id: PATIENT_ID,
      full_name: 'Test Meera Nair',
      phone: '+919000054321',
      age_years: 52,
      sex: 'female',
      weight_kg: 68,
      abha_number: null,
      allergies: [],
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
      id: '00000000-0000-4000-8000-0000000023r1',
      version: 1,
      status: 'draft',
      structured_rx: opts.structuredRx,
      ai_draft_rx: null,
      approved_at: null,
      approved_by: null,
    },
    safety_alerts: [],
    missing: [],
    // Ambient scribe gate explicitly CLOSED. The patient agreed to voice recording.
    ambient_consent_granted: opts.consent ?? true,
    scribe_mode: 'dictation_or_manual' as const,
    history: [
      {
        id: PRIOR_RX_ID,
        encounter_id: PRIOR_ENCOUNTER_ID,
        version: 1,
        approved_at: '2026-12-01T10:00:00.000Z',
        structured_rx: PRIOR_APPROVED_RX,
      },
    ],
  };
}

async function setupConsultRoutes(
  page: import('@playwright/test').Page,
  opts: {
    enabledDocks: string[];
    structuredRx: typeof MANUAL_WORKING_RX | typeof EMPTY_RX;
    consent?: boolean;
  },
) {
  const workspace = makeWorkspace(opts);
  let approvedCount = 0;
  let dictateRequestCount = 0;
  let lastDictateBytes = 0;
  let lastDictateContentType = '';
  let repeatApiCalled = 0;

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
            token_number: 7,
            status: 'in_consult',
            queue_position: 1,
            created_at: '2026-12-20T09:00:00.000Z',
            patient: {
              id: PATIENT_ID,
              full_name: 'Test Meera Nair',
              age_years: 52,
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

  await page.route(`**/api/consult/${ENCOUNTER_ID}/safety-check`, async (route) => {
    await route.fulfill({
      status: 200,
      json: { ok: true, alerts: [], missing: [], matchedDrugIds: [], approvable: true },
    });
  });

  await page.route(`**/api/consult/${ENCOUNTER_ID}/draft`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        prescription: {
          id: '00000000-0000-4000-8000-0000000023r1',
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
          id: '00000000-0000-4000-8000-0000000023r1',
          version: approvedCount,
          status: 'approved',
          structured_rx: body.rx,
          edit_diff: { had_ai_draft: false },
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
          prescription_id: '00000000-0000-4000-8000-0000000023r1',
          version: approvedCount,
        },
      },
    });
  });

  await page.route(`**/api/d/quick-dictate/encounters/${ENCOUNTER_ID}/dictate**`, async (route) => {
    dictateRequestCount += 1;
    const buf = route.request().postDataBuffer();
    lastDictateBytes = buf ? buf.byteLength : 0;
    lastDictateContentType = route.request().headers()['content-type'] ?? '';

    const dictatedDraft = {
      version: 1,
      provider: 'mock',
      moved_to_prior_meds: 0,
      approvable_as_is: true,
      alerts: [],
      rx: {
        audio_quality: 'ok',
        chief_complaints: [{ text: 'Fever', source_quote: 'Bukhar hai', confidence: 0.94 }],
        diagnosis: [],
        investigations: [],
        advice: [{ text: 'Stay hydrated', source_quote: 'Pani zyada pijiye' }],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: { after_days: 3, condition: null, source_quote: 'Teen din baad milna' },
        medications: [
          {
            brand: 'Dolo 650 Tab',
            generic_salt: 'Paracetamol 650 mg',
            dose: '1 tablet',
            frequency: 'BD',
            duration: { value: 3, unit: 'days' },
            route: 'oral',
            instructions: 'after food',
            source_quote: 'Dolo 650 ek goli din mein do baar teen din',
            confidence: 0.96,
          },
        ],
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
      ],
    };

    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        clipId: '00000000-0000-4000-8000-00000000c231',
        draft: dictatedDraft,
        wipedAt: new Date().toISOString(),
      },
    });
  });

  await page.route(
    `**/api/d/quick-dictate/encounters/${ENCOUNTER_ID}/repeat-last`,
    async (route) => {
      repeatApiCalled += 1;
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          status: 'draft',
          auto_approved: false,
          source_prescription_id: PRIOR_RX_ID,
          needs_confirm: [0, 1],
          medication_confirmations: [
            { index: 0, needs_confirm: true },
            { index: 1, needs_confirm: true },
          ],
          draft: {
            ...PRIOR_APPROVED_RX,
            chief_complaints: [],
          },
        },
      });
    },
  );

  return {
    getApprovedCount: () => approvedCount,
    getDictateStats: () => ({
      count: dictateRequestCount,
      bytes: lastDictateBytes,
      contentType: lastDictateContentType,
    }),
    getRepeatApiCalled: () => repeatApiCalled,
  };
}

test.describe('T-023 Fallbacks: Quick Dictation + Repeat Last Rx', () => {
  test('Quick Dictate records short clip with ambient-scribe OFF and merges into manual draft without wiping edits', async ({
    page,
  }) => {
    const api = await setupConsultRoutes(page, {
      enabledDocks: ['quick-dictate'],
      structuredRx: MANUAL_WORKING_RX,
    });

    await page.goto(`/consult/${ENCOUNTER_ID}?docks=quick-dictate`);

    await expect(page.getByRole('heading', { name: 'Test Meera Nair · 52F' })).toBeVisible();
    // Ambient scribe is OFF & gate is closed -> Start Recording must NOT appear.
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);

    // Existing manual edit is visible before dictation.
    await expect(page.locator('[data-med-row="0"]')).toContainText('Pan 40 Tab');

    // Push-to-talk Quick Dictation clip (<= 60 s)
    const dictateBtn = page.getByRole('button', { name: 'Quick Dictate up to 60 seconds' });
    await expect(dictateBtn).toBeVisible();
    await dictateBtn.click();

    await expect(page.locator('[data-quick-dictate-timer]')).toBeVisible();
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: /Stop quick dictation/ }).click();

    // Dictated drug merges alongside manual Pan 40 Tab without wiping manual edits.
    await expect(page.locator('[data-med-row="0"]')).toContainText('Pan 40 Tab');
    await expect(page.locator('[data-med-row="1"]')).toContainText('Dolo 650 Tab');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Pan 40 Tab');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Dolo 650 Tab');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Acidity, Fever');

    const stats = api.getDictateStats();
    expect(stats.count).toBe(1);
    expect(stats.bytes).toBeGreaterThan(0);
    expect(stats.contentType).toMatch(/^audio\//);

    // Doctor can finish and approve the merged prescription.
    const approveBtn = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeEnabled();
    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);
  });

  test('a patient who said no to recording is not offered Quick Dictate, and a line says why', async ({
    page,
  }) => {
    await setupConsultRoutes(page, {
      enabledDocks: ['quick-dictate'],
      structuredRx: EMPTY_RX,
      consent: false,
    });
    await page.goto(`/consult/${ENCOUNTER_ID}`);
    await expect(page.getByRole('heading', { name: /Test Meera Nair/ })).toBeVisible();
    await expect(page.getByText('the patient has not agreed to it')).toBeVisible();
    await expect(page.getByRole('button', { name: /Quick Dictate/ })).toHaveCount(0);
  });

  test('Repeat Last Rx copies prior approved Rx, marks every dose tap-to-confirm, blocks approve until confirmed', async ({
    page,
  }) => {
    const api = await setupConsultRoutes(page, {
      enabledDocks: ['quick-dictate'],
      structuredRx: EMPTY_RX,
    });

    await page.goto(`/consult/${ENCOUNTER_ID}?docks=quick-dictate`);

    await expect(page.getByRole('heading', { name: 'Test Meera Nair · 52F' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Repeat last' }).click();

    expect(api.getRepeatApiCalled()).toBe(1);

    // Both copied medicines + diagnosis + tests + advice appear
    await expect(page.locator('[data-med-row="0"]')).toContainText('Telma 40');
    await expect(page.locator('[data-med-row="1"]')).toContainText('Amlokind 5');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText(
      'Essential hypertension',
    );
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Serum Creatinine');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Low salt diet');

    // Never auto-approves; Approve stays disabled until every copied dose is confirmed
    const approveBtn = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeDisabled();
    await expect(page.getByText('2 repeated doses to confirm')).toBeVisible();
    expect(api.getApprovedCount()).toBe(0);

    // Confirm first copied dose -> still blocked (1 remaining)
    await page.locator('[data-confirm-repeated-dose="0"]').click();
    await expect(page.locator('[data-confirm-repeated-dose="0"]')).toHaveCount(0);
    await expect(approveBtn).toBeDisabled();
    await expect(page.getByText('1 repeated dose to confirm')).toBeVisible();

    // Confirm second copied dose -> Approve unlocks!
    await page.locator('[data-confirm-repeated-dose="1"]').click();
    await expect(page.locator('[data-confirm-repeated-dose="1"]')).toHaveCount(0);
    await expect(approveBtn).toBeEnabled();

    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);
  });

  test('Repeat Rx from History tab works even when both ambient-scribe and quick-dictate are OFF', async ({
    page,
  }) => {
    const api = await setupConsultRoutes(page, {
      enabledDocks: [],
      structuredRx: EMPTY_RX,
    });

    await page.goto(`/consult/${ENCOUNTER_ID}`);

    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Quick Dictate up to 60 seconds' })).toHaveCount(
      0,
    );

    await page.getByRole('tab', { name: /History/ }).click();
    await page.getByRole('button', { name: 'Repeat Rx' }).click();

    const approveBtn = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(approveBtn).toBeDisabled();
    await expect(page.locator('[data-confirm-repeated-dose="0"]')).toBeVisible();
    await expect(page.locator('[data-confirm-repeated-dose="1"]')).toBeVisible();

    await page.locator('[data-confirm-repeated-dose="0"]').click();
    await page.locator('[data-confirm-repeated-dose="1"]').click();
    await expect(approveBtn).toBeEnabled();

    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);
  });
});
