import { expect, test, type Page } from '@playwright/test';

// T-123: records of a feature that is switched off, on the patient page. Made-up data; mocked API.

const AT = '2026-12-10T05:00:00.000Z';
const ID = '00000000-0000-4000-8000-000000000001';
const ORDER = '00000000-0000-4000-8000-000000000002';
const ITEM = '00000000-0000-4000-8000-000000000003';
const BILL = '00000000-0000-4000-8000-000000000004';
const CLINIC = '00000000-0000-4000-8000-0000000000a1';

const patient = {
  id: ID,
  clinic_id: CLINIC,
  phone: '+919000000001',
  full_name: 'Test Person 1',
  age_years: 40,
  sex: 'female',
  weight_kg: null,
  abha_number: null,
  allergies: [],
  created_at: AT,
  last_visit_at: null,
  family_count: 0,
};
const order = {
  id: ORDER,
  order_number: 1,
  patient_id: ID,
  patient_name: patient.full_name,
  patient_age: 40,
  patient_sex: 'female',
  encounter_id: null,
  status: 'resulted',
  test_names: ['Haemoglobin'],
  ordered_at: AT,
};
const bill = {
  id: BILL,
  invoice_number: 'INV-2026-0001',
  invoice_date: '2026-12-10',
  status: 'part_paid',
  total_paise: 50000,
  paid_paise: 20000,
  refunded_paise: 0,
  due_paise: 30000,
};

async function open(page: Page, enabled: string[], bills: 'yes' | 'not my role' = 'yes') {
  const calls: string[] = [];
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/api/d/')) calls.push(`${route.request().method()} ${path}`);
      const json = (body: object) => route.fulfill({ json: { ok: true, ...body } });
      if (path === '/api/docks') return json({ enabled });
      if (path === '/api/patients') return json({ patients: [patient], next_cursor: null });
      if (path === `/api/patients/${ID}`) {
        return json({
          patient,
          familyMembers: [],
          consents: [],
          encounters: [],
          prescriptions: [],
        });
      }
      if (path === `/api/d/vitals-panel/patients/${ID}/entries`) {
        return json({
          entries: [
            {
              id: ITEM,
              clinic_id: CLINIC,
              patient_id: ID,
              encounter_id: null,
              bp_sys: 122,
              bp_dia: 82,
              temp_f: null,
              weight_kg: 61,
              pulse: 76,
              spo2: null,
              height_cm: null,
              recorded_by: null,
              recorded_at: AT,
            },
          ],
          sparklines: {
            weight_kg: [],
            temp_f: [],
            bp_sys: [],
            bp_dia: [],
            pulse: [],
            spo2: [],
            height_cm: [],
          },
        });
      }
      if (path === `/api/d/lab-lite/patients/${ID}/orders`) return json({ orders: [order] });
      if (path === `/api/d/lab-lite/orders/${ORDER}`) {
        return json({
          order: {
            ...order,
            result_version: 1,
            shared_version: null,
            collected_at: AT,
            shared_at: null,
            cancel_reason: null,
            whatsapp_consent: true,
            items: [
              {
                id: ITEM,
                test_name: 'Haemoglobin',
                sample_type: 'Blood',
                unit: 'g/dL',
                reference_range: '12-15',
                price_paise: 0,
              },
            ],
            results: [
              {
                version: 1,
                entered_at: AT,
                values: [{ item_id: ITEM, value: '11.5', abnormal: true }],
                file: null,
              },
            ],
          },
        });
      }
      if (path === `/api/d/billing/patients/${ID}/invoices`) {
        return bills === 'yes'
          ? json({ invoices: [bill] })
          : route.fulfill({ status: 403, json: { ok: false, error: 'role_not_allowed' } });
      }
      if (path === `/api/d/billing/invoices/${BILL}/receipt`) {
        return json({
          receipt: {
            clinic_name: 'Test Clinic',
            clinic_gstin: null,
            upi_vpa: null,
            upi_payee_name: 'Test Clinic',
            upi_uri: null,
            invoice: {
              ...bill,
              clinic_id: CLINIC,
              encounter_id: null,
              patient_id: ID,
              patient_name: patient.full_name,
              patient_phone: patient.phone,
              token_number: null,
              seq_number: 1,
              clinic_gstin: null,
              subtotal_paise: 50000,
              cgst_paise: 0,
              sgst_paise: 0,
              remaining_paid_paise: 20000,
              note: null,
              issued_at: AT,
              paid_at: null,
              line_items: [],
              payments: [],
              refunds: [],
            },
            line_items: [],
            payments: [],
            refunds: [],
          },
        });
      }
      return json({});
    },
  );
  await page.goto('/patients');
  await expect(page.getByRole('tab', { name: 'Visits' })).toBeVisible();
  return calls;
}

const past = (page: Page) => page.getByRole('tab', { name: 'Past records' });
const wider = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('old vitals, lab results and bills can be read, not changed', async ({ page }) => {
  const calls = await open(page, []);
  // Nothing is asked for until someone opens the tab.
  await expect(past(page)).toBeVisible();
  expect(calls).toEqual([]);
  // The names after it are not cut off.
  await expect(page.getByRole('tab', { name: 'More' })).toBeInViewport({ ratio: 1 });

  await past(page).click();
  await expect(page.getByText('BP 122/82, Pulse 76, Weight 61 kg')).toBeVisible();
  await page.getByRole('button', { name: 'Haemoglobin' }).click();
  await expect(page.getByText('11.5')).toBeVisible();
  await page.getByRole('button', { name: 'Open bill INV-2026-0001' }).click();
  const receipt = page.getByRole('dialog');
  await expect(receipt).toContainText('INV-2026-0001');
  await expect(receipt.getByRole('button', { name: /UPI|QR|pay/i })).toHaveCount(0);
  expect(calls.filter((c) => !c.startsWith('GET '))).toEqual([]);
});

test('only features that are off are in Past records', async ({ page }) => {
  await open(page, ['vitals-panel', 'billing']);
  await past(page).click();
  await expect(page.getByRole('heading', { name: 'Lab', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Past vitals' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Past bills' })).toHaveCount(0);
});

test('no Past records tab while all three features are on', async ({ page }) => {
  await open(page, ['vitals-panel', 'billing', 'lab-lite']);
  await expect(page.getByRole('tab', { name: 'Vitals' })).toBeVisible();
  await expect(past(page)).toHaveCount(0);
});

test('someone whose role never sees bills is not shown them here', async ({ page }) => {
  await open(page, [], 'not my role');
  await past(page).click();
  await expect(page.getByText('BP 122/82')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Past bills' })).toHaveCount(0);
});

test('fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, []);
  await page.getByRole('button', { name: 'Test Person 1, 40 F' }).click();
  await past(page).click();
  await expect(page.getByRole('button', { name: 'Open bill INV-2026-0001' })).toBeVisible();
  expect(await wider(page)).toBeLessThanOrEqual(0);
});
