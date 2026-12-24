import { expect, test, type Page } from '@playwright/test';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ENCOUNTER = '33333333-3333-4333-8333-333333333333';
const ENCOUNTER_B = '55555555-5555-4555-8555-555555555555';
const CLINIC = '44444444-4444-4444-8444-444444444444';
const AT = '2026-12-20T05:00:00.000Z';

const makePatient = (id: string, full_name: string, weight_kg: number) => ({
  id,
  clinic_id: CLINIC,
  phone: '+919000000001',
  full_name,
  age_years: 5,
  sex: 'male',
  weight_kg,
  abha_number: null,
  allergies: [],
  created_at: AT,
  last_visit_at: null,
  family_count: 0,
});
const patients = [makePatient(A, 'Test Asha', 18), makePatient(B, 'Test Bala', 30)];

const makeEntry = (patient_id: string, weight_kg: number | null) => ({
  id: ENCOUNTER,
  clinic_id: CLINIC,
  patient_id,
  encounter_id: null,
  bp_sys: null,
  bp_dia: null,
  temp_f: null,
  weight_kg,
  pulse: null,
  spo2: null,
  height_cm: null,
  recorded_by: null,
  recorded_at: AT,
});

const workspace = {
  encounter: { id: ENCOUNTER, token_number: 1, status: 'in_consult', vitals: {}, created_at: AT },
  patient: patients[0],
  clinic: {
    id: CLINIC,
    name: 'Test Clinic',
    city: null,
    state: null,
    letterhead: { mode: 'blank', paper_size: 'A4', top_margin_mm: 10, bottom_margin_mm: 10 },
    doctor_name: 'Dr. Test',
    doctor_profile: null,
  },
  prescription: {
    id: null,
    version: 1,
    status: 'draft',
    structured_rx: {
      audio_quality: null,
      chief_complaints: [],
      diagnosis: [],
      medications: [],
      investigations: [],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
    },
    ai_draft_rx: null,
    approved_at: null,
    approved_by: null,
  },
  history: [],
  safety_alerts: [],
  missing: [],
  scribe_mode: 'off',
  ambient_consent_granted: false,
};

const ALERT_B = { code: 'ALLERGY', severity: 'block', indexes: [0], allergen: 'penicillin' };
const workspaceB = {
  ...workspace,
  encounter: { ...workspace.encounter, id: ENCOUNTER_B, token_number: 2 },
  patient: patients[1],
  prescription: {
    ...workspace.prescription,
    structured_rx: {
      ...workspace.prescription.structured_rx,
      medications: [
        {
          brand: 'Test Amoxicillin 250',
          generic_salt: 'amoxicillin',
          dose: '1 capsule',
          frequency: 'BD',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: null,
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
  safety_alerts: [ALERT_B],
};
const queueItem = (ws: typeof workspace | typeof workspaceB) => ({
  encounter_id: ws.encounter.id,
  token_number: ws.encounter.token_number,
  status: 'waiting',
  queue_position: ws.encounter.token_number,
  created_at: AT,
  patient: ws.patient,
});

/** Mocks the API with synthetic data; returns the vitals writes the page made. */
async function mockApi(
  page: Page,
  opts: {
    failDetailFor?: string;
    holdWrites?: Promise<void>;
    holdSafety?: Promise<void>;
    waiting?: unknown[];
  } = {},
) {
  const calls = {
    entries: [] as Record<string, unknown>[],
    patches: [] as Record<string, unknown>[],
    safetyChecks: 0,
  };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      const last = path.split('/').at(-1) ?? '';

      if (path === '/api/docks') {
        return json({ ok: true, enabled: ['vitals-panel', 'reception-queue'] });
      }
      if (path === '/api/patients') return json({ ok: true, patients });
      if (path.startsWith('/api/patients/')) {
        if (last === opts.failDetailFor) return json({ ok: false, error: 'Chart failed' }, 500);
        return json({
          ok: true,
          patient: patients.find((p) => p.id === last),
          familyMembers: [],
          consents: [],
          encounters: [],
          prescriptions: [],
        });
      }
      if (path === '/api/d/vitals-panel/entries') {
        const body = req.postDataJSON() as { patient_id: string; weight_kg?: number | null };
        calls.entries.push(body);
        await opts.holdWrites;
        return json(
          {
            ok: true,
            entry: makeEntry(body.patient_id, body.weight_kg ?? null),
            synced_patient_weight: true,
            synced_encounter_vitals: true,
          },
          201,
        );
      }
      if (path.startsWith('/api/d/vitals-panel/')) {
        const patient =
          patients.find((p) => path.includes(p.id)) ?? makePatient(A, 'Test Asha', 18);
        const entry = makeEntry(patient.id, patient.weight_kg);
        return json({
          ok: true,
          patient_id: patient.id,
          patient_weight_kg: patient.weight_kg,
          age_years: 5,
          entries: [entry],
          latest: entry,
          sparklines: {
            weight_kg: [patient.weight_kg],
            temp_f: [],
            bp_sys: [],
            pulse: [],
            spo2: [],
          },
        });
      }
      if (path === '/api/d/reception-queue/state') {
        return json({
          ok: true,
          settings: {
            default_fee_inr: 500,
            token_prefix: 'A',
            consent_notice_version: '2026-12-v1',
            require_ambient_consent: true,
          },
          doctors: [{ id: CLINIC, name: 'Dr. Test' }],
          in_cabin: [],
          waiting: opts.waiting ?? [],
          print_tray: [],
          stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
        });
      }
      if (path === '/api/consult/queue')
        return json({ ok: true, items: [queueItem(workspace), queueItem(workspaceB)] });
      if (path.endsWith('/safety-check')) {
        const clean = { ok: true, alerts: [], missing: [], matchedDrugIds: [], approvable: true };
        if (path.includes(ENCOUNTER_B)) return json({ ...clean, alerts: [ALERT_B] });
        calls.safetyChecks += 1; // patient A only
        await opts.holdSafety;
        return json(clean);
      }
      if (path.endsWith('/vitals') && req.method() === 'PATCH') {
        const body = req.postDataJSON() as Record<string, unknown>;
        calls.patches.push(body);
        await opts.holdWrites;
        return json({ ok: true, vitals: body, vitals_unread: [] });
      }
      if (path === `/api/consult/${ENCOUNTER}`) return json({ ok: true, workspace });
      if (path === `/api/consult/${ENCOUNTER_B}`) return json({ ok: true, workspace: workspaceB });
      return json({ ok: true });
    },
  );
  return calls;
}

test('a weight synced in the consult is kept when the vitals popover is saved', async ({
  page,
}) => {
  const calls = await mockApi(page);
  await page.goto(`/consult/${ENCOUNTER}`);
  await page.getByRole('button', { name: /more/i }).first().click();
  const weight = page.locator('[data-vitals-consult-slot]').getByLabel('Weight (kg)');
  await expect(weight).toHaveValue('18');
  const checksBefore = calls.safetyChecks;
  await weight.fill('12');
  await page.getByRole('button', { name: 'Sync Weight' }).click();
  await expect(page.getByText('Weight synced (12 kg)')).toBeVisible();
  await expect.poll(() => calls.safetyChecks).toBeGreaterThan(checksBefore);

  await page.getByTitle('Edit vitals').click();
  await expect(page.getByLabel(/^weight/i).first()).toHaveValue('12');
  await page.getByLabel(/pulse/i).first().fill('88');
  await page
    .getByRole('button', { name: /^(save|update)(?! draft)/i })
    .first()
    .click();
  await expect.poll(() => calls.patches.length).toBe(1);
  // Only what was changed is sent, so an old weight can't be written back (T-134).
  expect(calls.patches[0]).toEqual({ pulse_bpm: 88 });
});

test('vitals stay with the open chart when the next chart fails to load', async ({ page }) => {
  const calls = await mockApi(page, { failDetailFor: B });
  await page.goto(`/patients/${A}`);
  const slot = page.locator('[data-vitals-patient-tab-slot]');
  await expect(slot).toContainText('18 kg');
  await page.locator('tr', { hasText: 'Test Bala' }).click();
  await expect(page.getByText('Chart failed')).toBeVisible();

  await expect(slot).toContainText('18 kg');
  await expect(slot).not.toContainText('30 kg');
  await slot.getByRole('button', { name: 'Add vitals' }).click();
  await slot.getByLabel(/weight/i).fill('19');
  await slot.getByRole('button', { name: 'Save vitals' }).click();
  await expect.poll(() => calls.entries.length).toBe(1);
  expect(calls.entries[0]?.patient_id).toBe(A);
});

const inQueue = (patient_id: string, encounter_id: string, token: number, name: string) => ({
  id: encounter_id,
  encounter_id,
  patient_id,
  doctor_id: null,
  token_number: token,
  token_label: `A-0${token}`,
  queue_position: token,
  status: 'waiting',
  wait_minutes: 4,
  patient_name: name,
  patient_age: 5,
  patient_sex: 'male',
  patient_phone: '+919000000001',
  allergies: [],
  fee_status: 'due',
  fee_amount_paise: 50000,
  consent_ambient: false,
  consent_whatsapp: false,
  consent_language: 'en',
});

test('reception adds vitals from the row of someone waiting, by keyboard', async ({ page }) => {
  const calls = await mockApi(page, {
    waiting: [inQueue(A, ENCOUNTER, 1, 'Test Asha'), inQueue(B, ENCOUNTER_B, 2, 'Test Bala')],
  });
  await page.goto('/reception-queue');
  await expect(page.getByText('Test Bala')).toBeVisible();
  await expect(page.getByText(/triage/i)).toHaveCount(0);
  await expect(page.locator('[data-vitals-reception-slot]')).toHaveCount(0);

  await page.getByRole('button', { name: 'More: Test Bala' }).press('Enter');
  const list = page.getByTestId('waiting-queue-list');
  await list.getByRole('button', { name: 'Add vitals' }).press('Enter');
  await expect(page.locator('form form')).toHaveCount(0);
  const vitals = page.locator('[data-vitals-reception-slot]');
  await vitals.getByLabel('BP').focus();
  await page.keyboard.type('12080');
  await page.keyboard.press('Enter');
  await expect(vitals.getByLabel('BP')).toHaveAccessibleDescription(/120\/80/);
  await expect(vitals.getByLabel('BP')).toHaveValue('12080');
  await vitals.getByLabel('BP').fill('120/80');
  await vitals.getByLabel('Weight kg').fill('31');
  await page.keyboard.press('Enter');
  await expect.poll(() => calls.entries.length).toBe(1);
  expect(calls.entries[0]).toMatchObject({
    patient_id: B,
    encounter_id: ENCOUNTER_B,
    bp_sys: 120,
    bp_dia: 80,
    weight_kg: 31,
  });
  await expect(vitals).toHaveCount(0);
});

test('the vitals fields fit in the chart', async ({ page }) => {
  await mockApi(page);
  for (const width of [1440, 1280, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/patients/${A}`);
    const slot = page.locator('[data-vitals-patient-tab-slot]');
    await slot.getByRole('button', { name: 'Add vitals' }).click();
    const room = await slot.boundingBox();
    for (const field of await slot.getByRole('textbox').all()) {
      const box = await field.boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
        (room?.x ?? 0) + (room?.width ?? 0) + 1,
      );
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  }
});

for (const [via, held] of [
  ['Sync Weight', 'write'],
  ['Sync Weight', 'safety check'],
  ['vitals popover', 'write'],
  ['vitals popover', 'safety check'],
] as const) {
  test(`${via}: a late ${held} response does not touch the next patient`, async ({ page }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = await mockApi(
      page,
      held === 'write' ? { holdWrites: hold } : { holdSafety: hold },
    );
    await page.goto(`/consult/${ENCOUNTER}`);

    // Patient A: start a save whose response is held back.
    if (via === 'Sync Weight') {
      await page.getByRole('button', { name: /more/i }).first().click();
      await page.locator('[data-vitals-consult-slot]').getByLabel('Weight (kg)').fill('12');
      await page.getByRole('button', { name: 'Sync Weight' }).click();
    } else {
      await page.getByTitle('Edit vitals').click();
      await page
        .getByLabel(/weight/i)
        .first()
        .fill('12');
      await page
        .getByRole('button', { name: /^(save|update)(?! draft)/i })
        .first()
        .click();
    }
    const started = () =>
      held === 'write' ? calls.entries.length + calls.patches.length : calls.safetyChecks;
    await expect.poll(started).toBe(1);

    // Patient B opens before it arrives.
    await page.getByRole('button', { name: /^Queue/ }).click();
    await page.getByLabel('Consultation queue').getByText('Test Bala').click();
    await expect(page.getByRole('heading', { name: /Test Bala/ }).first()).toBeVisible();
    const alert = page.getByText(/penicillin/i).first();
    await expect(alert).toBeVisible();

    await page.waitForTimeout(400); // B's own debounced safety check
    const checksAtRelease = calls.safetyChecks;
    const response = page.waitForResponse((r) =>
      held === 'safety check'
        ? r.url().includes(`${ENCOUNTER}/safety-check`)
        : r.request().method() !== 'GET',
    );
    release();
    await (await response).finished();
    await page.waitForTimeout(300); // let a wrong state update render, if there is one

    await expect(alert).toBeVisible();
    expect(calls.safetyChecks).toBe(checksAtRelease);
    await page.getByTitle('Edit vitals').click();
    await expect(page.getByLabel(/weight/i).first()).toHaveValue('30');
  });
}
