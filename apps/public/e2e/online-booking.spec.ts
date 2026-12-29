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
  await expect(page.getByRole('heading', { name: 'Book Appointment' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
    'href',
    '/p/privacy/arogya-care-clinic',
  );

  await page.getByRole('button', { name: '12:00 PM' }).click();
  await page.getByLabel('3. Your WhatsApp Number').fill('9820144120');
  await page.getByRole('button', { name: 'Confirm Booking' }).click();

  await expect(page.getByText('Appointment Confirmed')).toBeVisible();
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
  await expect(page.getByText('Step 3 of 3 · Confirm')).toBeVisible();

  await page.getByRole('radio', { name: 'Follow-up' }).check();
  await page.getByLabel('3. Your WhatsApp Number').fill('9820144120');
  await page.getByRole('button', { name: 'Confirm Booking' }).click();

  await expect(page.getByText('Appointment Confirmed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add to Calendar (.ics)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Book another appointment' })).toBeVisible();
  expect(submittedBody).toMatchObject({ doctorId: 'doc-2', reason: 'Follow-up' });
});
