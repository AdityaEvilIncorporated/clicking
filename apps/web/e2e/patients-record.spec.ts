import { expect, test } from './signed-in';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const PATIENT_ID = '00000000-0000-4000-8000-0000000000p1';
const ENC_1 = '00000000-0000-4000-8000-0000000000e1';
const ENC_2 = '00000000-0000-4000-8000-0000000000e2';
const DOC_1 = '00000000-0000-4000-8000-0000000000d1';
const DOC_2 = '00000000-0000-4000-8000-0000000000d2';
const WHATSAPP_URL = 'https://wa.me/919000044120?text=ready';

test('Patient ID display, full-width record, history search, doctor filter, and edit details', async ({
  page,
}) => {
  let patient = {
    id: PATIENT_ID,
    clinic_id: CLINIC_ID,
    patient_number: 42,
    patient_code: 'SHC-0042',
    phone: '+919000044120',
    full_name: 'Asha Record Test',
    age_years: 39,
    sex: 'female',
    weight_kg: 62,
    abha_number: null,
    allergies: [],
    created_at: '2026-12-19T08:00:00.000Z',
    last_visit_at: '2026-12-20T09:00:00.000Z',
    family_count: 1,
  };
  let savedPatch: Record<string, unknown> | null = null;

  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();
      if (path === '/api/me') return route.fallback();
      if (path === '/api/docks') return route.fulfill({ json: { ok: true, enabled: [] } });
      if (path === '/api/patients' && method === 'GET') {
        return route.fulfill({
          json: { ok: true, front_desk: true, patients: [patient], next_cursor: null },
        });
      }
      if (path === `/api/patients/${PATIENT_ID}` && method === 'GET') {
        return route.fulfill({
          json: {
            ok: true,
            patient,
            familyMembers: [],
            consents: [],
            encounters: [
              {
                id: ENC_1,
                doctor_id: DOC_1,
                doctor_name: 'Dr. One',
                doctor_cabin: 'Cabin 1',
                token_number: 4,
                status: 'completed',
                vitals: { bp_systolic: 124, bp_diastolic: 80 },
                created_at: '2026-12-20T09:00:00.000Z',
              },
              {
                id: ENC_2,
                doctor_id: DOC_2,
                doctor_name: 'Dr. Two',
                doctor_cabin: 'Cabin 2',
                token_number: 9,
                status: 'waiting',
                vitals: {},
                created_at: '2026-12-21T09:00:00.000Z',
              },
            ],
            prescriptions: [
              {
                id: '00000000-0000-4000-8000-0000000000r1',
                encounter_id: ENC_1,
                version: 1,
                status: 'approved',
                approved_by: DOC_1,
                approved_by_name: 'Dr. One',
                approved_at: '2026-12-20T09:15:00.000Z',
                created_at: '2026-12-20T09:05:00.000Z',
                structured_rx: {
                  audio_quality: null,
                  chief_complaints: [{ text: 'Cough', source_quote: null, confidence: null }],
                  diagnosis: [
                    {
                      text: 'Seasonal Bronchitis',
                      certainty: 'confirmed',
                      source_quote: null,
                      confidence: null,
                    },
                  ],
                  medications: [],
                  investigations: [],
                  advice: [],
                  follow_up: null,
                  prior_meds_mentioned_not_prescribed: [],
                },
              },
            ],
          },
        });
      }
      if (path === `/api/patients/${PATIENT_ID}` && method === 'PATCH') {
        savedPatch = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
        patient = { ...patient, ...savedPatch };
        return route.fulfill({ json: { ok: true, patient } });
      }
      if (path.endsWith('/share') && method === 'POST') {
        return route.fulfill({ status: 201, json: { ok: true, whatsappUrl: WHATSAPP_URL } });
      }
      return route.fulfill({ json: { ok: true } });
    },
  );
  await page.context().route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp' }));

  await page.goto('/patients');
  await expect(page.getByText('ID: SHC-0042')).toBeVisible();
  await expect(page.getByText('Doctor: Dr. One (Cabin 1)')).toBeVisible();
  await expect(page.getByText('Doctor: Dr. Two (Cabin 2)')).toBeVisible();

  // One tap to the patient's chat, and one to send an old prescription's link.
  await expect(page.getByRole('link', { name: 'Message on WhatsApp' })).toHaveAttribute(
    'href',
    'https://wa.me/919000044120',
  );
  const chat = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'WhatsApp', exact: true }).click();
  await (await chat).waitForURL(WHATSAPP_URL);
  await (await chat).close();

  // Open full-width record and back to directory.
  await page.getByRole('button', { name: 'Full record' }).click();
  await expect(page.getByRole('button', { name: 'All patients' })).toBeVisible();

  // Search inside patient history.
  await page.getByLabel('Search history').fill('Bronchitis');
  await expect(page.getByText('Seasonal Bronchitis')).toBeVisible();
  await expect(page.getByText('Visit #9')).toBeHidden();
  await page.getByLabel('Search history').fill('');

  // Filter history by doctor.
  await page.getByLabel('Doctor').selectOption(DOC_2);
  await expect(page.getByText('Visit #9')).toBeVisible();
  await expect(page.getByText('Seasonal Bronchitis')).toBeHidden();

  // Edit patient details dialog.
  await page.getByRole('button', { name: 'Edit details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit patient details' });
  await dialog.getByLabel('Weight (kg)').fill('64');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Patient details saved')).toBeVisible();
  expect(savedPatch).toMatchObject({ weight_kg: 64 });
});
