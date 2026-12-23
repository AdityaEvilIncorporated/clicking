import { expect, test, type Page } from '@playwright/test';

/*
 * The full lab path in the browser, with a small stand-in for the API (made-up data only). The
 * real API and database rules are covered by docks/lab-lite/tests/lab.db.test.ts.
 */

const PATIENT = '11111111-1111-4111-8111-111111111111';
const TEST_A = '22222222-2222-4222-8222-222222222222';
const ENCOUNTER = '33333333-3333-4333-8333-333333333333';
const CLINIC = '44444444-4444-4444-8444-444444444444';
const ORDER = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const AT = '2026-12-24T05:00:00.000Z';

const patient = {
  id: PATIENT,
  clinic_id: CLINIC,
  phone: '+919000000001',
  full_name: 'Test Asha',
  age_years: 40,
  sex: 'female',
  weight_kg: 60,
  abha_number: null,
  allergies: [],
  created_at: AT,
  last_visit_at: null,
  family_count: 0,
};
const workspace = {
  encounter: { id: ENCOUNTER, token_number: 1, status: 'in_consult', vitals: {}, created_at: AT },
  patient,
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
const can = {
  order: true,
  edit_tests: true,
  record: true,
  cancel: true,
  share: true,
  see_results: true,
};

type Order = Record<string, unknown> & { status: string; result_version: number };

async function mockApi(page: Page) {
  const state = { order: null as Order | null, placed: null as unknown, resultForm: '' };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      const lab = path.replace('/api/d/lab-lite', '');
      const orders = state.order ? [state.order] : [];

      if (path === '/api/docks') return json({ ok: true, enabled: ['lab-lite'] });
      if (path === '/api/patients') return json({ ok: true, patients: [patient] });
      if (path === `/api/patients/${PATIENT}`) {
        return json({
          ok: true,
          patient,
          familyMembers: [],
          consents: [],
          encounters: [],
          prescriptions: [],
        });
      }
      if (path === '/api/consult/queue') return json({ ok: true, items: [] });
      if (path === `/api/consult/${ENCOUNTER}`) return json({ ok: true, workspace });

      if (lab === '/tests') {
        return json({
          ok: true,
          can,
          settings: { sample_types: ['Blood', 'Urine'], own_test_list_only: false },
          tests: [
            {
              id: TEST_A,
              name: 'Sample test A',
              sample_type: 'Blood',
              unit: 'units',
              reference_range: 'Example range',
              price_paise: 10_000,
            },
          ],
        });
      }
      if (lab === '/orders' && req.method() === 'POST') {
        state.placed = req.postDataJSON();
        state.order = {
          id: ORDER,
          order_number: 1,
          patient_id: PATIENT,
          patient_name: patient.full_name,
          patient_age: 40,
          patient_sex: 'female',
          encounter_id: ENCOUNTER,
          status: 'ordered',
          test_names: ['Sample test A'],
          ordered_at: AT,
          result_version: 0,
          shared_version: null,
          collected_at: null,
          shared_at: null,
          cancel_reason: null,
          whatsapp_consent: true,
          items: [
            {
              id: ITEM,
              test_name: 'Sample test A',
              sample_type: 'Blood',
              unit: 'units',
              reference_range: 'Example range',
              price_paise: 10_000,
            },
          ],
          results: [],
        };
        return json({ ok: true, order: state.order }, 201);
      }
      if (lab === '/orders' || lab.startsWith('/patients/') || lab.startsWith('/encounters/')) {
        return json({ ok: true, orders, can });
      }
      if (lab.startsWith(`/orders/${ORDER}`) && state.order) {
        if (lab.endsWith('/collect')) state.order.status = 'collected';
        if (lab.endsWith('/results')) {
          state.resultForm = req.postData() ?? '';
          Object.assign(state.order, {
            status: 'resulted',
            result_version: 1,
            results: [
              {
                version: 1,
                entered_at: AT,
                values: [{ item_id: ITEM, value: '42', abnormal: false }],
                file: null,
              },
            ],
          });
        }
        if (lab.endsWith('/share')) {
          Object.assign(state.order, { status: 'shared', shared_version: 1, shared_at: AT });
          return json({ ok: true, order: state.order, wa_me_url: 'https://wa.me/919000000001' });
        }
        return json({ ok: true, order: state.order, can });
      }
      return json({ ok: true });
    },
  );
  return state;
}

test('a lab order goes from the consultation to telling the patient', async ({ page, context }) => {
  await context.route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp' }));
  const state = await mockApi(page);

  await page.goto(`/consult/${ENCOUNTER}`);
  await page.getByRole('button', { name: /more/i }).first().click();
  const form = page.getByRole('form', { name: 'Order lab tests' });
  await form.getByLabel('Sample test A').check();
  await form.getByRole('button', { name: 'Order tests' }).click();
  await expect(form.getByText('Ordered: Sample test A')).toBeVisible();
  expect(state.placed).toEqual({
    encounter_id: ENCOUNTER,
    test_ids: [TEST_A],
    other_tests: [],
  });

  await page.goto('/lab-lite');
  await page.getByRole('button', { name: 'To collect, 1' }).click();
  await page.getByRole('button', { name: 'Collect sample, order 1' }).click();
  const panel = page.getByRole('region', { name: 'Lab order' });
  await panel.getByRole('button', { name: 'Mark sample collected' }).click();

  await expect(panel.getByRole('button', { name: 'Save result' })).toBeDisabled();
  await panel.getByLabel('Sample test A (units)').fill('42');
  await panel.getByRole('button', { name: 'Save result' }).click();
  await expect(panel.getByText('42 units')).toBeVisible();
  await expect(panel.getByText(/abnormal/i)).toHaveCount(0);
  expect(state.resultForm).toContain('"base_version":0');

  const popup = page.waitForEvent('popup');
  await panel.getByRole('button', { name: 'Tell patient on WhatsApp' }).click();
  await popup;
  await expect(panel.getByText('Shared', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: 'All, 1' }).click();
  await expect(page.getByRole('row', { name: /Test Asha/ })).toContainText('Shared');

  await page.goto(`/patients/${PATIENT}`);
  const tab = page.getByRole('region', { name: 'Lab orders' });
  await expect(tab).toContainText('Sample test A');
  await expect(tab).toContainText('Shared');
});
