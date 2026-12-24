import { CONSENT_NOTICES, CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { expect, test, type Page } from '@playwright/test';

/* T-093: consent on the patient's record and at QR check-in, against a small stand-in for the API. */

const AT = '2026-12-10T05:00:00.000Z';
const ID = '00000000-0000-4000-8000-000000000093';
const NOTICE = CONSENT_NOTICE_VERSION;
const person = {
  id: ID,
  clinic_id: '00000000-0000-4000-8000-000000900000',
  phone: '+919000000093',
  full_name: 'Test Sunita Rao',
  age_years: 58,
  sex: 'female',
  weight_kg: null,
  abha_number: null,
  allergies: [],
  created_at: AT,
  last_visit_at: null,
  family_count: 0,
};
const first = {
  id: 'c1',
  purpose: 'ambient_recording',
  granted: true,
  notice_version: NOTICE,
  language: 'hi',
  recorded_at: AT,
  recorded_by_name: 'Test Reception',
};

async function openRecord(page: Page) {
  const rows: Record<string, unknown>[] = [first];
  const sent: Record<string, unknown>[] = [];
  const state = { failNext: false };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ json: body, status });
      if (path === '/api/docks') return json({ ok: true, enabled: [] });
      if (path === '/api/patients')
        return json({ ok: true, patients: [person], next_cursor: null });
      if (path === `/api/patients/${ID}/consents`) {
        if (req.method() === 'GET') return json({ ok: true, consents: rows });
        if (state.failNext) {
          state.failNext = false;
          return json({ ok: false, error: 'x' }, 500);
        }
        const body = req.postDataJSON() as Record<string, unknown>;
        sent.push(body);
        rows.unshift({
          id: `c${rows.length + 1}`,
          recorded_at: '2026-12-24T05:00:00.000Z',
          recorded_by_name: 'Test Owner',
          ...body,
        });
        return json({ ok: true }, 201);
      }
      if (path === `/api/patients/${ID}`) {
        return json({
          ok: true,
          patient: person,
          familyMembers: [],
          consents: [],
          encounters: [],
          prescriptions: [],
        });
      }
      return json({ ok: true });
    },
  );
  await page.goto('/patients');
  await page.getByRole('tab', { name: 'Consent' }).click();
  return { sent, state };
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS)
    await page.screenshot({ fullPage: true, path: `${process.env.SHOTS}/${name}.png` });
};

test('the record shows each consent, takes it back in one press and asks again', async ({
  page,
}) => {
  const { sent, state } = await openRecord(page);
  const recording = page.getByRole('region', { name: 'Voice recording' });
  const whatsapp = page.getByRole('region', { name: 'WhatsApp' });
  await expect(recording).toContainText('Agreed on 10 Dec 2026');
  await expect(recording).toContainText(`Hindi · notice ${NOTICE} · recorded by Test Reception`);
  await expect(whatsapp).toContainText('No answer yet. This counts as not agreed.');
  await shot(page, 'record-desk');

  // A failed save says so and changes nothing on screen.
  state.failNext = true;
  await recording.getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByText(/^Not saved/)).toBeVisible();
  await expect(recording).toContainText('Agreed on 10 Dec 2026');

  await recording.getByRole('button', { name: 'Withdraw' }).click();
  await expect(recording).toContainText('Said no on 24 Dec 2026');
  await expect(page.getByText(/recording that is running now stops/)).toBeVisible();
  // The withdrawal names the notice they had agreed to.
  expect(sent).toEqual([
    { purpose: 'ambient_recording', granted: false, language: 'hi', notice_version: NOTICE },
  ]);

  // A new answer is only possible with the notice on screen.
  await expect(whatsapp.getByRole('button', { name: 'Agrees' })).toHaveCount(0);
  await whatsapp.getByRole('button', { name: 'Ask now' }).click();
  await expect(whatsapp).toContainText(CONSENT_NOTICES.en.whatsapp_rx);
  await shot(page, 'record-ask-desk');
  await whatsapp.getByRole('button', { name: 'Agrees' }).click();
  await expect(whatsapp).toContainText('Agreed on 24 Dec 2026');
  await expect(page.getByRole('listitem').filter({ hasText: /10 Dec 2026/ })).toHaveCount(1);
  expect(sent).toHaveLength(2);
});

test('the record works on a phone, by keyboard, in Hindi', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sent } = await openRecord(page);
  await page.getByRole('radio', { name: 'English' }).focus();
  await page.keyboard.press('ArrowRight');
  const whatsapp = page.getByRole('region', { name: 'WhatsApp' });
  await expect(whatsapp).toContainText('अभी कोई जवाब नहीं');
  await whatsapp.getByRole('button', { name: 'अभी पूछें' }).focus();
  await page.keyboard.press('Enter');
  await expect(whatsapp).toContainText(CONSENT_NOTICES.hi.whatsapp_rx);
  await shot(page, 'record-phone-hi');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await whatsapp.getByRole('button', { name: 'मना करते हैं' }).focus();
  await page.keyboard.press('Enter');
  await expect(whatsapp).toContainText('24 दिस॰ 2026 को मना किया');
  expect(sent).toEqual([
    { purpose: 'whatsapp_rx', granted: false, language: 'hi', notice_version: NOTICE },
  ]);
});

test('QR check-in shows the answer on file and saves nothing the patient did not say', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const sent: Record<string, unknown>[] = [];
  const known = {
    id: 'p1',
    fullName: 'Test Existing',
    ageYears: 41,
    sex: 'female',
    maskedPhone: '••••••0101',
    samePhone: true,
    consents: { ambient_recording: { ...first, language: 'en' }, whatsapp_rx: null },
  };
  await page.route('**/api/d/qr-checkin/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/d/qr-checkin', '');
    if (path === '/submissions') {
      return route.fulfill({
        json: {
          ok: true,
          submissions: [
            {
              id: ID,
              status: 'unverified',
              fullName: 'Test Walk-in',
              ageYears: 40,
              sex: 'female',
              maskedPhone: '••••••0101',
              symptomChip: null,
              requestedWhatsapp: true,
              requestedAmbient: false,
              language: 'en',
              checkinNumber: 'Q-7',
              queueToken: null,
              patientId: null,
              patientName: null,
              encounterId: null,
              checkedInAt: AT,
            },
          ],
        },
      });
    }
    if (path.endsWith('/candidates')) return route.fulfill({ json: { candidates: [known] } });
    if (path.endsWith('/confirm')) {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ status: 201, json: { ok: true, queueToken: 'A-12' } });
    }
    return route.fulfill({ json: { ok: true, checkinBaseUrl: null, settings: {} } });
  });
  await page.goto('/qr-checkin?docks=qr-checkin');
  await page.getByRole('button', { name: 'Confirm' }).click();
  const recording = page.getByRole('radiogroup', { name: /Google/ });
  const whatsapp = page.getByRole('radiogroup', { name: /on WhatsApp/ });

  // Someone new: only what they ticked is asked, and nothing is chosen for them.
  await page.getByRole('radio', { name: /New patient/ }).check();
  await expect(whatsapp.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(recording).toHaveCount(0);
  await whatsapp.getByRole('radio', { name: 'Agrees' }).click();

  // Another person: the answer just given does not carry over.
  await page.getByRole('radio', { name: /Test Existing/ }).check();
  await expect(whatsapp.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByText('Agreed on 10 Dec 2026')).toBeVisible();
  // Not ticked on the phone: it can be taken back here, not given.
  await expect(recording.getByRole('radio')).toHaveText(['Says no']);
  await shot(page, 'qr-phone');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Add to queue' }).click();
  await expect(page.getByText(/Q-7 is now token A-12/)).toBeVisible();
  expect(sent).toEqual([
    { patientId: 'p1', consents: { whatsapp_rx: null, ambient_recording: null } },
  ]);
});
