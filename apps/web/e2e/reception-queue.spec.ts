import { expect, test } from '@playwright/test';

const isPageChunk = (url: string) => url.includes('ReceptionQueuePage');

test.describe('Reception Front Desk (a3 / reception-queue)', () => {
  test('route is locked and chunk not downloaded when dock is off', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => requested.push(r.url()));
    await page.goto('/reception-queue');
    await expect(
      page.getByRole('heading', { name: 'Reception Queue is not active' }),
    ).toBeVisible();
    expect(requested.filter(isPageChunk)).toEqual([]);
  });

  test('check-in -> live queue -> call next -> print tray works end-to-end with zero external fonts', async ({
    page,
  }) => {
    const externalFonts: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalFonts.push(url);
      }
    });

    const doctorId = '00000000-0000-4000-8000-00000000d001';
    const patientA = {
      id: '00000000-0000-4000-8000-00000000p001',
      phone: '+919820144120',
      full_name: 'Test Ramesh Kulkarni',
      age_years: 62,
      sex: 'male',
      allergies: [],
      ambient_consent_granted: true,
      whatsapp_consent_granted: true,
      consent_language: 'en',
    };
    const patientB = {
      id: '00000000-0000-4000-8000-00000000p002',
      phone: '+919820144120',
      full_name: 'Test Sunita Kulkarni',
      age_years: 58,
      sex: 'female',
      allergies: [],
      ambient_consent_granted: true,
      whatsapp_consent_granted: true,
      consent_language: 'en',
    };

    const inCabin: Record<string, unknown>[] = [];
    const waiting: Record<string, unknown>[] = [];
    let printTray = [
      {
        prescription_id: '00000000-0000-4000-8000-00000000r001',
        encounter_id: '00000000-0000-4000-8000-00000000e099',
        patient_id: '00000000-0000-4000-8000-00000000p099',
        patient_name: 'Test Meena Devi',
        patient_age_years: 63,
        patient_sex: 'female',
        patient_phone: '+919000000099',
        approved_at: new Date().toISOString(),
        medication_count: 3,
        tray_status: 'ready',
        printed_at: null,
        whatsapp_sent_at: null,
        whatsapp_consent_granted: true,
        structured_rx: { medications: [] },
      },
    ];
    let nextToken = 14;

    await page.route('**/api/d/reception-queue/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace('/api/d/reception-queue', '');
      const method = route.request().method();

      if (path === '/stream') {
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: connected\ndata: {"type":"connected","version":0}\n\n',
        });
        return;
      }

      if (path === '/state' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            settings: {
              default_fee_inr: 500,
              token_prefix: 'A',
              consent_notice_version: '2026-12-v1',
              require_ambient_consent: true,
            },
            doctors: [{ id: doctorId, name: 'Dr. Sharma' }],
            in_cabin: inCabin,
            waiting,
            print_tray: printTray,
            stats: {
              total_waiting: waiting.length,
              in_cabin_count: inCabin.length,
              avg_wait_minutes: 4,
            },
          }),
        });
        return;
      }

      if (path === '/patients/search' && method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const matches = q.includes('98201') ? [patientA, patientB] : [];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ patients: matches }),
        });
        return;
      }

      if (path === '/check-in' && method === 'POST') {
        const payload = route.request().postDataJSON() as {
          patient_id?: string;
          fee_status: string;
          consent: { ambient_recording: boolean };
        };
        const p = payload.patient_id === patientB.id ? patientB : patientA;
        const encId = `00000000-0000-4000-8000-00000000e0${nextToken}`;
        const token = nextToken;
        nextToken += 1;
        waiting.push({
          encounter_id: encId,
          patient_id: p.id,
          doctor_id: doctorId,
          token_number: token,
          status: 'waiting',
          queue_position: waiting.length,
          vitals: {},
          created_at: new Date().toISOString(),
          patient_name: p.full_name,
          patient_age_years: p.age_years,
          patient_sex: p.sex,
          patient_phone: p.phone,
          allergies: [],
          fee_status: payload.fee_status,
          fee_amount_paise: 50000,
          consent_ambient: payload.consent.ambient_recording,
          consent_whatsapp: true,
          consent_language: 'en',
        });
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            encounter_id: encId,
            patient_id: p.id,
            token_number: token,
          }),
        });
        return;
      }

      if (path.endsWith('/call-next') && method === 'POST') {
        const encId = path.split('/')[2];
        const idx = waiting.findIndex((wRow) => wRow.encounter_id === encId);
        if (idx >= 0) {
          const [picked] = waiting.splice(idx, 1);
          inCabin.splice(0, inCabin.length, {
            ...picked,
            status: 'in_consult',
            queue_position: null,
          });
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      if (path.endsWith('/printed') && method === 'POST') {
        const rxId = path.split('/')[2];
        printTray = printTray.filter((item) => item.prescription_id !== rxId);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      await route.continue();
    });

    const chunkReq = page.waitForRequest((r) => isPageChunk(r.url()));
    await page.goto('/reception-queue?docks=reception-queue');
    await chunkReq;

    await expect(page.locator('[data-dock-page="reception-queue"]')).toBeVisible();
    await expect(page.getByText('No patients waiting')).toBeVisible();

    // Keyboard shortcut N focuses search input; phone lookup reveals family chips.
    await page.keyboard.press('n');
    await page.getByLabel('Phone or Name').fill('9820144120');
    await expect(page.getByRole('button', { name: 'Test 62M' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Test 58F' })).toBeVisible();

    // Pick returning family member + toggle Cash + Issue Token.
    await page.getByRole('button', { name: 'Test 58F' }).click();
    await page.getByRole('button', { name: 'Cash' }).click();
    await page.getByRole('button', { name: /Issue Token/ }).click();

    await expect(page.getByTestId('waiting-queue-list')).toContainText(
      'Test Sunita Kulkarni · 58F',
    );
    await expect(page.getByTestId('waiting-queue-list')).toContainText('A-14');

    // Call Next moves patient into In Cabin highlight card.
    await page.getByRole('button', { name: 'Call Next' }).click();
    await expect(page.getByTestId('in-cabin-card')).toContainText('Test Sunita Kulkarni · 58F');
    await expect(page.getByTestId('in-cabin-card')).toContainText('In Cabin');

    // Ready to Print tray Print action clears printed item.
    await expect(page.getByText('Test Meena Devi · 63F')).toBeVisible();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.getByText('Test Meena Devi · 63F')).toHaveCount(0);

    expect(externalFonts).toEqual([]);
  });
});
