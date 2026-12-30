// Sending an approved prescription on WhatsApp (T-124). The server is mocked, nothing is sent.
import { expect, test, type Page } from './signed-in';
import { ENCOUNTER_ID, makeWorkspace, mockConsultApi } from './consult-harness';

type Delivery = { state: string; reason: string | null } | null;

const RX_ID = '00000000-0000-4000-8000-0000000000r1';
const WA_URL = 'https://wa.me/919000012345?text=ready';

/** `answer` is what sharing with `send: true` says; `later` is what asking again says. */
async function open(page: Page, answer: Delivery, later: Delivery = answer) {
  const shares: boolean[] = [];
  let asked = false;
  await mockConsultApi(page, { enabledDocks: [] });
  const saved = makeWorkspace({ empty: true });
  await page.route(`**/api/consult/${ENCOUNTER_ID}`, (route) =>
    route.fulfill({ json: { ok: true, workspace: saved } }),
  );
  await page.route(`**/api/rx/${RX_ID}/delivery`, (route) => {
    const delivery = asked ? later : null;
    return route.fulfill({ json: { ok: true, delivery } });
  });
  await page.route(`**/api/rx/${RX_ID}/share`, (route) => {
    const { send } = route.request().postDataJSON() as { send: boolean };
    shares.push(send);
    asked = send && answer?.reason !== 'off';
    return route.fulfill({
      status: 201,
      json: {
        ok: true,
        token: 'made-up',
        sharePath: '/p/rx/made-up',
        shareUrl: 'http://localhost:5175/p/rx/made-up',
        whatsappUrl: WA_URL,
        expiresAt: '2027-01-20T00:00:00.000Z',
        pinHint: 'Last 4 digits of registered phone',
        ...(send ? { delivery: answer } : {}),
      },
    });
  });
  // Counts what would have opened, without leaving for WhatsApp.
  await page.addInitScript(() => {
    const opened: string[] = [];
    Object.assign(window, { opened });
    // With no address yet it is the tab made at the tap; it counts once it is sent somewhere.
    window.open = (url) => {
      if (url) {
        opened.push(String(url));
        return null;
      }
      const location = {
        set href(to: string) {
          opened.push(to);
        },
      };
      return { closed: false, location, close: () => undefined } as unknown as Window;
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/consult/${ENCOUNTER_ID}`);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  return { shares, opened };
}

async function pressByKeyboard(page: Page, name: string) {
  await page.getByRole('button', { name }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rx-share-ready')).toBeVisible({ timeout: 15_000 });
}

test('automatic sending on: shows the state in words and opens no chat', async ({ page }) => {
  const { shares, opened } = await open(
    page,
    { state: 'waiting', reason: null },
    { state: 'delivered', reason: null },
  );
  await pressByKeyboard(page, 'Send on WhatsApp');
  await expect(page.getByTestId('rx-delivery')).toHaveText('WhatsApp message: Delivered.');
  expect(shares).toEqual([true]);
  expect(await opened()).toEqual([]);
  await expect(page.getByRole('link', { name: 'Send by hand' })).toHaveAttribute('href', WA_URL);
});

test('automatic sending off: opens the prepared chat as before', async ({ page }) => {
  const { opened } = await open(page, { state: 'failed', reason: 'off' });
  await pressByKeyboard(page, 'Send on WhatsApp');
  expect(await opened()).toEqual([WA_URL]);
  await expect(page.getByTestId('rx-delivery')).toHaveCount(0);
});

test('a failed message says why and leaves sending by hand to the person', async ({ page }) => {
  const { opened } = await open(page, { state: 'failed', reason: 'no_consent' });
  await pressByKeyboard(page, 'Send on WhatsApp');
  await expect(page.getByTestId('rx-delivery')).toContainText(
    'Not sent: the patient has not agreed to WhatsApp messages',
  );
  expect(await opened()).toEqual([]);
});

test('a message that may have arrived is not sent again by itself', async ({ page }) => {
  const { shares, opened } = await open(page, { state: 'failed', reason: 'unknown' });
  await pressByKeyboard(page, 'Send on WhatsApp');
  await expect(page.getByTestId('rx-delivery')).toContainText('it may have arrived');
  await page.getByRole('button', { name: 'Check again' }).click();
  expect(shares).toEqual([true]);
  expect(await opened()).toEqual([]);
  await expect(page.getByRole('link', { name: 'Send by hand' })).toBeVisible();
});

test('Send by hand never asks Soma to send', async ({ page }) => {
  const { shares, opened } = await open(page, { state: 'sent', reason: null });
  await pressByKeyboard(page, 'Send by hand');
  expect(shares).toEqual([false]);
  expect(await opened()).toEqual([WA_URL]);
});
