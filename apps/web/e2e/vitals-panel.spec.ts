import { expect, test, type Page } from '@playwright/test';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ENCOUNTER = '33333333-3333-4333-8333-333333333333';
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

/** Mocks the API with synthetic data; returns the vitals writes the page made. */
async function mockApi(page: Page, opts: { failDetailFor?: string } = {}) {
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
          waiting: [],
          print_tray: [],
          stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
        });
      }
      if (path === '/api/consult/queue') return json({ ok: true, items: [] });
      if (path.endsWith('/safety-check')) {
        calls.safetyChecks += 1;
        return json({ ok: true, alerts: [], missing: [], matchedDrugIds: [], approvable: true });
      }
      if (path.endsWith('/vitals') && req.method() === 'PATCH') {
        const body = req.postDataJSON() as Record<string, unknown>;
        calls.patches.push(body);
        return json({ ok: true, vitals: body });
      }
      if (path === `/api/consult/${ENCOUNTER}`) return json({ ok: true, workspace });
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
  const weight = page.getByLabel('Pediatric weight sync kg');
  await expect(weight).toHaveValue('18');
  const checksBefore = calls.safetyChecks;
  await weight.fill('12');
  await page.getByRole('button', { name: 'Sync Weight' }).click();
  await expect(page.getByText('Weight synced (12 kg)')).toBeVisible();
  await expect.poll(() => calls.safetyChecks).toBeGreaterThan(checksBefore);

  await page.getByTitle('Edit vitals').click();
  await page
    .getByRole('button', { name: /^(save|update)(?! draft)/i })
    .first()
    .click();
  await expect.poll(() => calls.patches.length).toBe(1);
  expect(calls.patches[0]?.weight_kg).toBe(12);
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
  await slot.getByRole('button', { name: 'Add Vitals' }).click();
  await slot.getByLabel(/weight/i).fill('19');
  await slot.getByRole('button', { name: 'Save Vitals' }).click();
  await expect.poll(() => calls.entries.length).toBe(1);
  expect(calls.entries[0]?.patient_id).toBe(A);
});

test('front desk can record vitals after choosing a patient', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto('/reception-queue?docks=reception-queue,vitals-panel');
  const slot = page.locator('[data-vitals-reception-slot]');
  await expect(slot).toBeVisible();
  await expect(page.locator('form form')).toHaveCount(0);
  // No patient is chosen for the user.
  await expect(slot.getByRole('button', { name: 'Save Triage Vitals' })).toHaveCount(0);

  await slot.getByLabel('Triage patient').selectOption(B);
  await slot.getByLabel(/weight/i).fill('31');
  await slot.getByRole('button', { name: 'Save Triage Vitals' }).click();
  await expect.poll(() => calls.entries.length).toBe(1);
  expect(calls.entries[0]).toMatchObject({ patient_id: B, weight_kg: 31 });
});
