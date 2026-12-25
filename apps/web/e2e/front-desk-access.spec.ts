import { expect, test, type Page } from './signed-in';

/*
 * T-129: what a receptionist and a doctor see, with /api mocked. The same story on the real API and
 * databases is two-accounts.spec.ts; who may do what is decided and tested on the server
 * (apps/api/src/front-desk.db.test.ts).
 */
const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const DOCTOR = '00000000-0000-4000-8000-00000000d001';
const waiting = {
  encounter_id: '00000000-0000-4000-8000-000000000e01',
  patient_id: '00000000-0000-4000-9000-000000000e01',
  doctor_id: null,
  token_number: 7,
  status: 'waiting',
  queue_position: 1,
  vitals: {},
  created_at: '2026-12-24T05:00:00.000Z',
  patient_name: 'Test Patient',
  patient_age_years: 41,
  patient_sex: 'female',
  patient_phone: '+919000000000',
  allergies: [],
  fee_status: 'due',
  fee_amount_paise: 50000,
  consent_ambient: true,
  consent_whatsapp: false,
  consent_language: 'en',
};

/** Until the code is entered every call answers 401, as on the real server. */
async function mockApi(page: Page, role: 'receptionist' | 'doctor', signedIn = false) {
  const now = { signedIn };
  const refused = { status: 403, json: { error: 'front_desk_only', code: 'front_desk_only' } };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/email-otp/send-verification-otp')
        return route.fulfill({ json: { success: true } });
      if (path === '/api/auth/sign-in/email-otp') {
        now.signedIn = true;
        return route.fulfill({ json: { token: 'made-up', user: { email: 'staff@example.test' } } });
      }
      if (!now.signedIn) return route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } });
      if (path === '/api/me')
        return route.fulfill({
          json: {
            ok: true,
            user: { id: 'u1', email: 'staff@example.test', full_name: 'Test Staff' },
            memberships: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic', role }],
            activeClinicId: CLINIC,
            activeRole: role,
          },
        });
      if (path === '/api/workspaces/select') return route.fulfill({ json: { ok: true } });
      if (path === '/api/docks')
        return route.fulfill({
          json: {
            enabled: [
              ...['reception-queue', 'billing', 'appointments', 'qr-checkin', 'fee-tally'],
              ...['ambient-scribe', 'quick-dictate', 'templates-formulary'],
            ],
            role,
          },
        });
      if (path === '/api/clinic/bootstrap')
        return route.fulfill({
          json: { ok: true, role, clinic: { id: CLINIC, name: 'Test Clinic' }, queueCount: 1 },
        });
      if (path === '/api/d/reception-queue/state')
        return route.fulfill({
          json: {
            ok: true,
            front_desk: role !== 'doctor',
            consultation: role !== 'receptionist',
            settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
            doctors: [
              { id: DOCTOR, name: 'Dr. Test Asha' },
              { id: '00000000-0000-4000-8000-00000000d002', name: 'Dr. Test Ravi' },
            ],
            in_cabin: [],
            waiting: [waiting],
            print_tray: [],
            stats: { total_waiting: 1, in_cabin_count: 0, avg_wait_minutes: 0 },
          },
        });
      if (path.endsWith('/call-next')) {
        const { doctor_id } = route.request().postDataJSON() as { doctor_id?: string };
        return doctor_id
          ? route.fulfill({ json: { ok: true } })
          : route.fulfill({ status: 409, json: { error: 'choose_doctor' } });
      }
      if (path === '/api/patients')
        return route.fulfill({ json: { ok: true, patients: [], front_desk: role !== 'doctor' } });
      if (/^\/api\/(d\/(billing|appointments|qr-checkin|fee-tally)|consult)\//.test(path))
        return route.fulfill(refused);
      return route.fulfill({ status: 404, json: { ok: false } });
    },
  );
}

test('reception signs in and has the whole front desk at once, and no consultation', async ({
  page,
}) => {
  await mockApi(page, 'receptionist');
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('staff@example.test');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code from the email').fill('482910');
  await page.getByRole('button', { name: 'Continue' }).click();

  // No reload in between: the features load after the sign-in.
  await expect(page).toHaveURL(/\/reception-queue$/);
  await expect(page.getByRole('heading', { name: 'New token' })).toBeVisible();
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link')).toHaveText([
    'Front desk',
    'Patients',
    'Appointments',
    'Billing',
    'Settings',
  ]);

  await expect(page.getByRole('navigation')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /scribe|dictation|templates/i })).toHaveCount(0);

  // Several doctors and none chosen for this patient: calling them in asks which one.
  await page.getByRole('button', { name: 'Call next' }).click();
  const called = page.waitForRequest((r) => r.url().endsWith('/call-next'));
  await page
    .getByRole('dialog', { name: 'Which doctor sees them?' })
    .getByRole('button', { name: 'Dr. Test Asha' })
    .click();
  expect((await called).postDataJSON()).toEqual({ doctor_id: DOCTOR });

  // Cancelling asks first, naming the token and the patient.
  await page.getByRole('button', { name: 'More: Test Patient' }).click();
  await page.getByRole('button', { name: 'Cancel token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel token A-07?' });
  await expect(dialog).toContainText('Test Patient leaves the queue.');
  await dialog.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByTestId('waiting-queue-list')).toContainText('Test Patient');

  await page.goto('/patients');
  await expect(page.getByRole('button', { name: 'New patient' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Consultation' })).toHaveCount(0);

  await page.goto('/overview');
  await expect(page.getByText("This page is for the clinic's owner.")).toBeVisible();
  await page.goto('/consult');
  await expect(page.getByText('This page is for the doctor.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to the front desk' }).click();
  await expect(page).toHaveURL(/\/reception-queue$/);
});

test('a doctor calls patients in and is offered no front desk work', async ({ page }) => {
  await mockApi(page, 'doctor', true);
  await page.goto('/reception');
  await page.getByRole('button', { name: 'Open the queue' }).click();
  await expect(page.getByTestId('waiting-queue-list')).toContainText('Test Patient');
  await expect(page.getByRole('button', { name: 'Call next' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'New token' })).toHaveCount(0);
  await expect(page.getByText('₹')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Billing' })).toHaveCount(0);

  for (const [path, words] of [
    ['/billing', 'The front desk takes payments and makes the bills.'],
    ['/fee-tally', 'The front desk takes payments and closes the day.'],
    ['/appointments', 'The front desk books and changes appointments.'],
    ['/qr-checkin', 'The front desk confirms patients who check in by QR.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to the consultation' })).toBeVisible();
  }

  await page.goto('/patients');
  await expect(page.getByRole('heading', { name: 'Patients' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Consultation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New patient' })).toHaveCount(0);
});

test('T-148: signing in after visiting another role URL lands on the role home, not NotYourPage', async ({
  page,
}) => {
  await mockApi(page, 'receptionist');
  await page.goto('/consult');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill('staff@example.test');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code from the email').fill('482910');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/reception-queue$/);
  await expect(page.getByRole('heading', { name: 'New token' })).toBeVisible();
  await expect(page.getByText('This page is for the doctor.')).toHaveCount(0);
});

test('T-148: a doctor signing in from /billing or ?next=/billing lands on /consult', async ({
  page,
}) => {
  await mockApi(page, 'doctor');
  await page.goto('/login?next=/billing');
  await page.getByLabel('Email', { exact: true }).fill('staff@example.test');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code from the email').fill('482910');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page).toHaveURL(/\/consult$/);
  await expect(page.getByText('The front desk takes payments and makes the bills.')).toHaveCount(0);
});
