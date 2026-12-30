import { expect, test } from '@playwright/test';

const LIVE_DB = process.env.E2E_LIVE_DB === '1';

test.describe('Auth & 3-minute clinic onboarding (a1)', () => {
  test('new owner signs up via OTP, completes 3-step setup, and is told when it opens', async ({
    page,
  }) => {
    const externalCdnRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalCdnRequests.push(url);
      }
    });

    const ownerEmail = 'test.owner.a1@example.test';
    const syntheticOtp = '482910';
    const sent: unknown[] = [];
    let signedIn = false;
    let createdClinicName = '';
    let createdCity = '';

    if (!LIVE_DB) {
      await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        const method = route.request().method();

        if (path === '/api/me') {
          if (!signedIn) {
            await route.fulfill({
              status: 401,
              contentType: 'application/json',
              body: JSON.stringify({
                ok: false,
                code: 'UNAUTHENTICATED',
                error: 'Sign in required',
              }),
            });
            return;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              user: {
                id: '00000000-0000-4000-8000-000000000901',
                email: ownerEmail,
                full_name: 'Test Owner',
                is_super_admin: false,
                two_factor_enabled: false,
              },
              memberships: createdClinicName
                ? [
                    {
                      clinic_id: '00000000-0000-4000-8000-0000000009a1',
                      clinic_name: createdClinicName,
                      clinic_slug: 'test-arogya-clinic',
                      city: createdCity,
                      role: 'owner',
                    },
                  ]
                : [],
              activeClinicId: createdClinicName ? '00000000-0000-4000-8000-0000000009a1' : null,
              activeRole: createdClinicName ? 'owner' : null,
              ...(createdClinicName
                ? { clinicAccess: { kind: 'blocked', status: 'active', reason: 'price' } }
                : {}),
            }),
          });
          return;
        }

        if (path === '/api/auth/email-otp/send-verification-otp' && method === 'POST') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true }),
          });
          return;
        }

        if (path === '/api/auth/sign-in/email-otp' && method === 'POST') {
          const payload = route.request().postDataJSON() as { email?: string; otp?: string };
          if (payload.otp !== syntheticOtp) {
            await route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ message: 'Invalid OTP code' }),
            });
            return;
          }
          signedIn = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              token: 'synthetic-session',
              user: { id: '00000000-0000-4000-8000-000000000901', email: ownerEmail },
            }),
          });
          return;
        }

        if (path === '/api/onboarding/complete' && method === 'POST') {
          const payload = route.request().postDataJSON() as {
            clinic_name: string;
            city: string | null;
          };
          sent.push(payload);
          if (sent.length === 1) {
            await route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: JSON.stringify({ ok: false, error: 'Try again.', clinic_id: 'made-once' }),
            });
            return;
          }
          createdClinicName = payload.clinic_name;
          createdCity = payload.city ?? '';
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              clinic: {
                id: '00000000-0000-4000-8000-0000000009a1',
                name: createdClinicName,
                slug: 'test-arogya-clinic',
              },
            }),
          });
          return;
        }

        if (path === '/api/clinic/bootstrap') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              role: 'owner',
              clinic: {
                id: '00000000-0000-4000-8000-0000000009a1',
                name: createdClinicName,
                slug: 'test-arogya-clinic',
                city: createdCity,
                state: null,
                data_region: 'ap-mumbai-1',
              },
              settings: {
                practice_type: 'solo',
                phone: '+919820144120',
                letterhead: {
                  mode: 'preprinted',
                  paper_size: 'A4',
                  top_margin_mm: 40,
                  bottom_margin_mm: 24,
                },
              },
              queueCount: 0,
            }),
          });
          return;
        }

        if (path === '/api/owner/overview') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              role: 'owner',
              clinic: { name: createdClinicName, city: createdCity },
              patients_seen: 0,
              patients_seen_delta_pct: null,
              total_collections_paise: 0,
              upi_pct: 0,
              cash_pct: 0,
              fee_tally_available: false,
              avg_wait_minutes: 0,
              scribe_consults: 0,
              scribe_adoption_pct: 0,
              daily_volume: [],
              top_diagnoses: [],
              digest_enabled: false,
            }),
          });
          return;
        }

        await route.continue();
      });
    }

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    await page.getByLabel('Email', { exact: true }).fill(ownerEmail);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('We emailed you a 6-digit code.')).toBeVisible();

    // Fetch live OTP when running against real Postgres/API
    let otpToEnter = syntheticOtp;
    if (LIVE_DB) {
      const otpRes = await page.request.get(
        `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(ownerEmail)}`,
      );
      expect(otpRes.ok()).toBe(true);
      const otpJson = (await otpRes.json()) as { otp: string };
      otpToEnter = otpJson.otp;
    }

    // Wrong code shows a clean error state
    const codeField = page.getByLabel('6-digit code from the email');
    await codeField.fill('000000');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    // Valid code enters step 1, by keyboard alone
    await codeField.fill(otpToEnter);
    await codeField.press('Enter');

    // Nobody has invited this address: that comes first, and a new clinic is a separate choice
    await expect(
      page.getByText(`No clinic has invited ${ownerEmail} yet.`, { exact: false }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByRole('button', { name: 'Use another address' })).toBeVisible();
    await page.getByRole('button', { name: 'I am setting up a new clinic' }).click();
    await expect(page.getByRole('heading', { name: 'Your clinic' })).toBeVisible();

    // Step 1: nothing is filled in for the person
    await expect(page.getByLabel('Clinic name')).toHaveValue('');
    await page.getByLabel('Clinic name').fill('Test Swasthya Clinic');
    await page.getByLabel('City').fill('Pune');
    await page.getByRole('radio', { name: 'Solo practice' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 2: an incomplete doctor is not saved with guessed details
    await expect(page.getByRole('heading', { name: 'The doctor' })).toBeVisible();
    await page.getByLabel('Full name').fill('Dr. Test Meera');
    await page.getByLabel('Registration number').fill('TEST-77412');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toContainText('Fill in all four');
    await page.getByLabel('Qualifications').fill('MBBS, MD');
    await page.getByLabel('Medical council').fill('Test Medical Council');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 3: letterhead preview
    await expect(page.getByRole('heading', { name: 'Your letterhead' })).toBeVisible();
    await expect(page.getByTestId('rx-header')).toContainText('Test Swasthya Clinic');
    await expect(page.getByTestId('rx-header')).toContainText('Dr. Test Meera');

    await page.getByRole('radio', { name: 'Pre-printed letterhead' }).click();
    await expect(page.getByTestId('rx-header')).toHaveCount(0);

    await page.getByLabel(/Top space/).fill('40');
    const paddingTop = await page
      .getByTestId('rx-paper')
      .evaluate((el) => getComputedStyle(el).paddingTop);
    expect(paddingTop).toBe('40px');

    // Finish. A second try finishes the same clinic, and the owner reads what happens next.
    const save = page.getByRole('button', { name: 'Save my clinic' });
    await save.click();
    if (!LIVE_DB) {
      await expect(page.getByRole('alert')).toContainText('Try again.');
      await save.click();
      await expect.poll(() => sent.length).toBe(2);
      expect(sent[1]).toMatchObject({ clinic_id: 'made-once' });
    }
    await expect(
      page.getByRole('heading', { name: 'Test Swasthya Clinic is not open yet' }),
    ).toBeVisible();
    await expect(page.getByText(/AnAtom sets the price next/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible();

    expect(externalCdnRequests).toEqual([]);
  });
});

test('an owner with the authenticator app on is asked for its code, then lands on the clinic', async ({
  page,
}) => {
  let signedIn = false;
  const json = (status: number, body: unknown) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const sent = route.request().postData() ?? '';
    if (path === '/api/me') {
      const membership = {
        clinic_id: '00000000-0000-4000-8000-0000000009a1',
        clinic_name: 'Test Arogya Clinic',
        clinic_slug: 'test-arogya-clinic',
        city: 'Pune',
        role: 'owner',
      };
      return route.fulfill(
        signedIn
          ? json(200, {
              ok: true,
              user: { id: 'u1', email: 'owner@example.test', full_name: 'Test Owner' },
              memberships: [membership],
              activeClinicId: membership.clinic_id,
              activeRole: 'owner',
            })
          : json(401, { ok: false, code: 'UNAUTHENTICATED', error: 'Sign in required' }),
      );
    }
    if (path === '/api/auth/sign-in/email-otp') {
      return route.fulfill(
        sent.includes('482910')
          ? json(200, { twoFactorRedirect: true, twoFactorMethods: ['totp'] })
          : json(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
      );
    }
    if (path === '/api/auth/two-factor/verify-totp') {
      signedIn = sent.includes('135790');
      return route.fulfill(
        signedIn
          ? json(200, { token: 'synthetic-session', user: { id: 'u1' } })
          : json(401, { code: 'INVALID_CODE', message: 'Invalid code' }),
      );
    }
    if (['/api/auth/email-otp/send-verification-otp', '/api/workspaces/select'].includes(path)) {
      return route.fulfill(json(200, { success: true }));
    }
    return route.continue();
  });

  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('owner@example.test');
  await page.getByRole('button', { name: 'Send code' }).click();
  // Continue stays off until the send is answered.
  await expect(page.getByText('We emailed you a 6-digit code.')).toBeVisible();
  const emailCode = page.getByLabel('6-digit code from the email');
  await emailCode.fill('111111');
  await emailCode.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Use the one in the newest email');

  await emailCode.fill('482910');
  await emailCode.press('Enter');
  await expect(page.getByRole('heading', { name: 'One more code' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  const appCode = page.getByLabel('6-digit code from the authenticator app');
  await appCode.fill('000000');
  await appCode.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Use the one the app shows now');
  await appCode.fill('135790');
  await appCode.press('Enter');
  await expect(page).toHaveURL(/\/overview$/);
});
