import { expect, test } from '@playwright/test';

test('C5 online booking: 3-tap Date → Time Slot → WhatsApp flow and Privacy link on 360px', async ({
  page,
}) => {
  const externalRequests: string[] = [];

  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://localhost:') &&
      !url.startsWith('http://127.0.0.1:') &&
      !url.startsWith('data:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.route('**/api/public/book/arogya-care-clinic/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/info')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          clinic: {
            name: 'Arogya Care Clinic',
            slug: 'arogya-care-clinic',
            city: 'Pune',
            state: 'MH',
          },
          doctors: [
            {
              id: '00000000-0000-4000-8000-000000000d01',
              name: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
            },
          ],
          days: ['2026-12-22', '2026-12-23'],
          slots: [
            {
              doctorId: '00000000-0000-4000-8000-000000000d01',
              doctorName: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
              slotDate: '2026-12-22',
              slotTime: '10:30',
              slotTimeLabel: '10:30 AM',
              durationMins: 30,
            },
            {
              doctorId: '00000000-0000-4000-8000-000000000d01',
              doctorName: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
              slotDate: '2026-12-22',
              slotTime: '12:00',
              slotTimeLabel: '12:00 PM',
              durationMins: 30,
            },
          ],
        }),
      });
      return;
    }
    if (url.endsWith('/submit')) {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          bookingId: '00000000-0000-4000-8000-000000000801',
          clinicName: 'Arogya Care Clinic',
          doctorName: 'Dr. Ananya Sharma',
          slotDate: '2026-12-22',
          slotTime: '12:00',
          slotTimeLabel: '12:00 PM',
          durationMins: 30,
          status: 'booked',
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/p/book/arogya-care-clinic');

  await expect(page.getByRole('banner').getByText('Arogya Care Clinic')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Book an appointment' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
    'href',
    '/p/privacy/arogya-care-clinic',
  );

  await page.getByRole('button', { name: '12:00 PM' }).click();
  await page.getByLabel('3. Your WhatsApp Number').fill('9820144120');
  await page.getByRole('button', { name: 'Book' }).click();

  await expect(page.getByText('Appointment booked')).toBeVisible();
  await expect(page.getByText('12:00 PM')).toBeVisible();

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  expect(externalRequests).toEqual([]);
});

test('embed booking widget supports ?doctor preselect, Follow-up visit type, and .ics download', async ({
  page,
}) => {
  let submittedBody: Record<string, unknown> | null = null;
  await page.route('**/api/public/book/arogya-care-clinic/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/info')) {
      return route.fulfill({
        status: 200,
        json: {
          ok: true,
          clinic: {
            name: 'Arogya Care Clinic',
            slug: 'arogya-care-clinic',
            city: 'Pune',
            state: 'MH',
          },
          doctors: [
            { id: 'doc-1', name: 'Dr. One', specialty: 'GP' },
            { id: 'doc-2', name: 'Dr. Two', specialty: 'ENT' },
          ],
          days: ['2026-12-22'],
          slots: [
            {
              doctorId: 'doc-1',
              doctorName: 'Dr. One',
              specialty: 'GP',
              slotDate: '2026-12-22',
              slotTime: '10:00',
              slotTimeLabel: '10:00 AM',
              durationMins: 15,
            },
            {
              doctorId: 'doc-2',
              doctorName: 'Dr. Two',
              specialty: 'ENT',
              slotDate: '2026-12-22',
              slotTime: '11:30',
              slotTimeLabel: '11:30 AM',
              durationMins: 20,
            },
          ],
        },
      });
    }
    if (url.endsWith('/submit')) {
      submittedBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          ok: true,
          bookingId: 'bk-embed-1',
          clinicName: 'Arogya Care Clinic',
          doctorName: 'Dr. Two',
          slotDate: '2026-12-22',
          slotTime: '11:30',
          slotTimeLabel: '11:30 AM',
          durationMins: 20,
          status: 'booked',
        },
      });
    }
    return route.continue();
  });

  await page.goto('/p/embed/book/arogya-care-clinic?doctor=doc-2');
  // Compact header omits standalone Privacy nav link.
  await expect(page.getByRole('link', { name: 'Privacy' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Dr. Two' })).toBeChecked();
  await expect(page.getByRole('button', { name: /11:30 AM/ })).toBeVisible();

  await page.getByRole('radio', { name: 'Follow-up' }).check();
  await page.getByLabel('3. Your WhatsApp Number').fill('9820144120');
  await page.getByRole('button', { name: 'Book' }).click();

  await expect(page.getByText('Appointment booked')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add to Calendar (.ics)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Book another appointment' })).toBeVisible();
  expect(submittedBody).toMatchObject({ doctorId: 'doc-2', reason: 'Follow-up' });
});

test('a patient chooses the clinic, sees that clinic’s times and books there (T-181)', async ({
  page,
}) => {
  const DOCTOR = '00000000-0000-4000-8000-000000000d01';
  const clinics = [
    { name: 'Test West', slug: 'test-west', city: 'Pune', address: '1 Test Road' },
    { name: 'Test East', slug: 'test-east', city: 'Pune', address: '9 Sample Street, Pune' },
  ].map((c) => ({ ...c, doctorIds: [DOCTOR] }));
  const times: Record<string, [string, string]> = {
    'test-west': ['10:00', '10:00 AM'],
    'test-east': ['17:00', '05:00 PM'],
  };
  let eastDown = true;
  const booked: string[] = [];
  await page.route('**/api/public/book/**', async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const slug = parts.at(-2) ?? '';
    const [slotTime = '', slotTimeLabel = ''] = times[slug] ?? [];
    const clinic = clinics.find((c) => c.slug === slug);
    if (parts.at(-1) === 'submit') {
      booked.push(slug);
      return route.fulfill({
        status: 201,
        json: {
          ...{ ok: true, bookingId: 'b1', clinicName: clinic?.name, doctorName: 'Dr. Test' },
          ...{ slotDate: '2026-12-23', slotTime, slotTimeLabel, durationMins: 15 },
          status: 'booked',
        },
      });
    }
    if (slug === 'test-east' && eastDown) return route.fulfill({ status: 503, json: {} });
    const slot = { doctorId: DOCTOR, doctorName: 'Dr. Test', specialty: null, durationMins: 15 };
    return route.fulfill({
      json: {
        ok: true,
        clinic: { ...clinic, state: null },
        clinics,
        doctors: [
          ...(slug === 'test-east' ? [{ id: 'other', name: 'Dr. Other', specialty: null }] : []),
          { id: DOCTOR, name: 'Dr. Test', specialty: null },
        ],
        days: ['2026-12-23'],
        slots: [{ ...slot, slotDate: '2026-12-23', slotTime, slotTimeLabel }],
      },
    });
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/p/book/test-west');
  const choice = page.getByRole('radiogroup', { name: 'Clinic' });
  await expect(choice.getByRole('radio')).toHaveText(['Test West', 'Test East']);
  await expect(page.getByText('1 Test Road, Pune')).toBeVisible();
  await expect(page.getByRole('button', { name: '10:00 AM' })).toBeVisible();
  await page.getByLabel('3. Your WhatsApp Number').fill('9000000181');

  // The other clinic can't be opened just now: this one stays, with what was typed.
  await choice.getByRole('radio', { name: 'Test East' }).click();
  await expect(page.getByText('Could not open that clinic. Please try again.')).toBeVisible();
  await expect(choice.getByRole('radio', { name: 'Test West' })).toBeChecked();
  await expect(page.getByRole('button', { name: '10:00 AM' })).toBeVisible();

  eastDown = false;
  await choice.getByRole('radio', { name: 'Test East' }).click();
  await expect(page.getByRole('button', { name: '05:00 PM' })).toBeVisible();
  await expect(page.getByRole('button', { name: '10:00 AM' })).toHaveCount(0);
  // West has only this doctor; at East, with two, they stay the chosen one.
  await expect(page.getByRole('radio', { name: 'Dr. Test' })).toBeChecked();
  await expect(page.getByText('9 Sample Street, Pune')).toBeVisible();
  await expect(page.getByRole('banner').getByText('Test East')).toBeVisible();
  await expect(page.getByLabel('3. Your WhatsApp Number')).toHaveValue('9000000181');
  await page.getByRole('button', { name: 'Book', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Test East' })).toBeVisible();
  await expect(page.getByText('9 Sample Street, Pune')).toBeVisible();
  expect(booked).toEqual(['test-east']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});
