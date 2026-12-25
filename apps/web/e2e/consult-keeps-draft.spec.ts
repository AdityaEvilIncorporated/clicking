import { ENCOUNTER_2, ENCOUNTER_ID, makeWorkspace, mockConsultApi } from './consult-harness';
import { expect, test, type Page, type Route } from './signed-in';

/*
 * T-142: an unfinished prescription is still there after a reload, another patient or another page.
 * The server here remembers drafts per visit, as the real one does.
 */

interface Rx {
  medications: { brand: string | null }[];
}
interface Saved {
  rx: Rx;
  doses_to_confirm: number[];
}

async function open(page: Page) {
  await mockConsultApi(page, { enabledDocks: [], empty: true });
  const drafts = new Map<string, Rx>();
  const toConfirm = new Map<string, number[]>();
  const server = { drafts, toConfirm, saves: [] as string[], approvals: 0, down: false };
  const idOf = (route: Route) => new URL(route.request().url()).pathname.split('/')[3] ?? '';
  for (const id of [ENCOUNTER_ID, ENCOUNTER_2]) {
    await page.route(`**/api/consult/${id}`, (route) => {
      const { workspace } = { workspace: makeWorkspace({ empty: true }) };
      const other = id === ENCOUNTER_2;
      const rx = drafts.get(id);
      return route.fulfill({
        json: {
          ok: true,
          workspace: {
            ...workspace,
            encounter: { ...workspace.encounter, id },
            patient: {
              ...workspace.patient,
              ...(other ? { full_name: 'Test Sunita Deshmukh' } : {}),
            },
            prescription: {
              ...workspace.prescription,
              ...(rx ? { structured_rx: rx } : {}),
              doses_to_confirm: toConfirm.get(id) ?? [],
            },
          },
        },
      });
    });
    await page.route(`**/api/consult/${id}/draft`, async (route) => {
      if (server.down) return route.abort('internetdisconnected');
      const { rx, doses_to_confirm } = route.request().postDataJSON() as Saved;
      drafts.set(idOf(route), rx);
      toConfirm.set(idOf(route), doses_to_confirm);
      server.saves.push(idOf(route));
      await route.fulfill({
        json: {
          ok: true,
          prescription: { id: 'r1', version: 1, status: 'draft', structured_rx: rx },
          safety_alerts: [],
          missing: [],
        },
      });
    });
  }
  await page.route('**/api/consult/*/approve', (route) => {
    server.approvals += 1;
    return route.abort('internetdisconnected');
  });
  await page.goto(`/consult/${ENCOUNTER_ID}`);
  await expect(page.getByRole('heading', { name: /Test Ramesh Verma/ })).toBeVisible();
  return server;
}

async function addDolo(page: Page) {
  await page.getByLabel('Add medicine').fill('Dolo');
  await page
    .getByRole('option', { name: /Dolo 650/ })
    .first()
    .click();
}
const medicine = (page: Page) => page.locator('[data-missing-field="dose"]');

async function nothingStored(page: Page) {
  const kept = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(kept).not.toMatch(/Dolo|Ramesh/);
}

test('a reload keeps the medicine, which starts without a time of day', async ({ page }) => {
  const server = await open(page);
  await addDolo(page);
  await expect(page.getByLabel('When')).toHaveValue('');
  await expect(page.getByRole('contentinfo').getByText('Saved', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/consult-saved.png' });
  await page.reload();
  await expect(medicine(page)).toBeVisible();
  expect(server.approvals).toBe(0);
  await nothingStored(page);
});

test('a reload right after the last edit sends it with the closing page', async ({ page }) => {
  // Playwright can't answer a request that outlives its page, so the page's own call is noted.
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      if (init?.keepalive) {
        sessionStorage.setItem('test-last-request', `${init.method} ${String(input)} ${init.body}`);
      }
      return real(input, init);
    };
  });
  await open(page);
  await addDolo(page);
  await expect(medicine(page)).toBeVisible();
  await page.reload();
  const sent = await page.evaluate(() => sessionStorage.getItem('test-last-request'));
  expect(sent).toContain(`PUT /api/consult/${ENCOUNTER_ID}/draft`);
  expect(sent).toContain('Dolo 650');
});

test('another patient and back: the medicine stays with its own patient', async ({ page }) => {
  const server = await open(page);
  await addDolo(page);
  await expect(medicine(page)).toBeVisible();
  await page.getByRole('button', { name: /^Queue/ }).click();
  await page.getByText(/Test Sunita Deshmukh/).click();
  await expect(page.getByRole('heading', { name: /Test Sunita/ })).toBeVisible();
  await expect(medicine(page)).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('heading', { name: /Test Ramesh/ })).toBeVisible();
  await expect(medicine(page)).toBeVisible();
  expect(new Set(server.saves)).toEqual(new Set([ENCOUNTER_ID]));
  await nothingStored(page);
});

test('another page and back keeps it', async ({ page }) => {
  await open(page);
  await addDolo(page);
  await expect(medicine(page)).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page).toHaveURL(/patients/);
  await page.goBack();
  await expect(medicine(page)).toBeVisible();
});

test('what could not be saved waits, says so, asks before closing, and is saved later', async ({
  page,
}) => {
  const server = await open(page);
  server.down = true;
  await addDolo(page);
  await expect(page.getByText('Not saved yet. Keep this page open.')).toBeVisible();
  await page.screenshot({ path: 'test-results/consult-not-saved.png' });

  // Leaving asks first, and staying keeps everything.
  const asked = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await expect(medicine(page)).toBeVisible();

  // Another patient: this one's draft waits in the page and says so.
  await page.getByRole('button', { name: /^Queue/ }).click();
  await page.getByText(/Test Sunita Deshmukh/).click();
  await expect(page.getByText("Another patient's prescription is not saved yet.")).toBeVisible();
  await page.goBack();
  await expect(medicine(page)).toBeVisible();

  server.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('contentinfo').getByText('Saved', { exact: true })).toBeVisible();
  expect(server.drafts.get(ENCOUNTER_ID)?.medications).toHaveLength(1);
  expect(server.drafts.has(ENCOUNTER_2)).toBe(false);
});

test('a failed Approve keeps everything on the page and works on the second press', async ({
  page,
}) => {
  await open(page);
  await addDolo(page);
  await page.locator('[data-missing-field="dose"]').selectOption('1 tablet');
  await page.locator('[data-missing-field="frequency"]').selectOption('1-1-1');
  await page.locator('[data-missing-field="duration"]').selectOption('5 days');
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await approve.click();
  await expect(page.getByRole('alert')).toContainText('was not approved');
  await expect(page.getByRole('article').first()).toContainText('Dolo 650');
  await expect(approve).toBeEnabled();
  const second = page.waitForRequest('**/approve');
  await approve.click();
  await second;
});

test('a copied dose stays marked after a reload until the doctor confirms it (T-144)', async ({
  page,
}) => {
  const server = await open(page);
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  const mark = page.locator('[data-repeated-dose-row]');
  const saved = page.getByRole('contentinfo').getByText('Saved', { exact: true });
  await page.getByRole('button', { name: 'Repeat last' }).click();
  await expect(mark).toHaveCount(1);
  await expect(saved).toBeVisible();

  await page.reload();
  await expect(mark).toHaveCount(1);
  await expect(page.getByText('1 repeated dose to confirm')).toBeVisible();
  await page.screenshot({ path: 'test-results/consult-copied-dose.png' });

  await page.getByRole('button', { name: /^Confirm dose for Dolo/ }).click();
  await expect(mark).toHaveCount(0);
  await expect.poll(() => server.toConfirm.get(ENCOUNTER_ID)).toEqual([]);
  await page.reload();
  await expect(page.locator('[data-med-row]')).toBeVisible();
  await expect(mark).toHaveCount(0);

  // Marked on another computer meanwhile: Approve is refused and the mark shows here.
  await page.route('**/api/consult/*/approve', (route) =>
    route.fulfill({
      status: 409,
      json: {
        ok: false,
        code: 'COPIED_DOSE_UNCONFIRMED',
        error: 'Confirm each dose copied from the last visit, or change it, before approval',
        unconfirmed_indexes: [0],
      },
    }),
  );
  await approve.click();
  await expect(page.getByRole('alert')).toContainText('Confirm each dose copied');
  await expect(mark).toHaveCount(1);
  expect(server.approvals).toBe(0);
  await nothingStored(page);
});
