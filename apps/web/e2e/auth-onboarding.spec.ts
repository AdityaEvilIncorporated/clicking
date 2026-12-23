import { expect, test } from '@playwright/test';

const LIVE_DB = process.env.E2E_LIVE_DB === '1';

test.describe('Auth & 3-minute clinic onboarding (a1)', () => {
  test('new owner signs up via OTP, completes 3-step setup, and lands on empty reception state', async ({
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

        await route.continue();
      });
    }

    await page.goto('/login');
    await expect(
      page.getByRole('heading', { name: 'Calm, 60-second clinic setup.' }),
    ).toBeVisible();

    // Send OTP
    await page.getByPlaceholder('doctor@clinic.in').fill(ownerEmail);
    await page.getByRole('button', { name: 'Send OTP' }).click();
    await expect(page.getByText('6-digit OTP sent to your email.')).toBeVisible();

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

    // Wrong OTP shows clean error state
    for (let i = 0; i < 6; i += 1) {
      await page.getByLabel(`OTP digit ${i + 1}`).fill('0');
    }
    await page.getByRole('button', { name: 'Continue →' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    // Valid OTP enters Step 1
    for (let i = 0; i < 6; i += 1) {
      await page.getByLabel(`OTP digit ${i + 1}`).fill(otpToEnter[i] ?? '0');
    }
    await page.getByRole('button', { name: 'Continue →' }).click();
    await expect(page.getByRole('heading', { name: 'Tell us about your clinic' })).toBeVisible();

    // Step 1: Clinic details
    await page.getByLabel('Clinic Name').fill('Test Swasthya Clinic');
    await page.getByLabel('City').fill('Pune');
    await page.getByRole('button', { name: /Solo Doctor/ }).click();
    await page.getByRole('button', { name: 'Continue →' }).click();

    // Step 2: Doctor credentials
    await expect(page.getByRole('heading', { name: 'Doctor credentials' })).toBeVisible();
    await page.getByLabel('Full Name').fill('Dr. Test Meera');
    await page.getByLabel('Qualifications').fill('MBBS, MD');
    await page.getByLabel('NMC / State Reg No.').fill('TEST-77412');
    await page.getByRole('button', { name: 'Preview Prescription →' }).click();

    // Step 3: Live letterhead calibrator
    await expect(page.getByRole('heading', { name: 'Your prescription stationery' })).toBeVisible();
    await expect(page.getByTestId('rx-header')).toBeVisible();
    await expect(page.getByTestId('rx-header')).toContainText('Test Swasthya Clinic');
    await expect(page.getByTestId('rx-header')).toContainText('Dr. Test Meera');

    // Toggle Pre-Printed Letterhead hides clinic header
    await page.getByRole('button', { name: 'Pre-Printed Letterhead' }).click();
    await expect(page.getByTestId('rx-header')).toHaveCount(0);

    // Adjust Top Spacing slider
    const topSlider = page.getByLabel(/Top Spacing/);
    await topSlider.fill('40');
    await expect(page.getByText('40 mm')).toBeVisible();
    const paddingTop = await page
      .getByTestId('rx-paper')
      .evaluate((el) => getComputedStyle(el).paddingTop);
    expect(paddingTop).toBe('40px');

    // Finish onboarding → lands on empty reception state
    await page.getByRole('button', { name: 'Open My Clinic →' }).click();
    await expect(page.getByRole('heading', { name: 'Front Desk' })).toBeVisible();
    await expect(page.getByText('Test Swasthya Clinic')).toBeVisible();
    await expect(page.getByText('No patients waiting')).toBeVisible();

    expect(externalCdnRequests).toEqual([]);
  });
});
