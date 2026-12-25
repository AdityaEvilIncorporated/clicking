import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

/*
 * T-057: upload a medicine list, see what changes, make it live, go back, and save the
 * pharmacist's signed sheet. The files are the made-up sample; the server is a stand-in here, and
 * apps/api/src/admin/access.db.test.ts covers the real one.
 */
const SAMPLE = fileURLToPath(new URL('../../../tools/drug-import/sample/cdci', import.meta.url));
const sampleFiles = readdirSync(SAMPLE).map((name) => join(SAMPLE, name));
const shots = process.env.SCREENSHOT_DIR;

interface List {
  id: string;
  kind: 'cdci' | 'before';
  release: string;
  status: string;
  brand_count: number;
  left_out_count: number;
  uploaded_at: string;
  activated_at: string | null;
}

async function fakeServer(page: Page) {
  let lists: List[] = [];
  const sent: { rows: unknown[]; signed: Record<string, unknown> | null; actions: string[] } = {
    rows: [],
    signed: null,
    actions: [],
  };
  const at = '2026-12-24T10:00:00Z';
  const changes = (going: List | undefined) =>
    going?.kind === 'before'
      ? [
          { kind: 'added', total: 1, examples: [{ brand_name: 'Dolo 650', before: null, after: 'Dolo 650, paracetamol, 650 mg' }] }, // prettier-ignore
          { kind: 'changed', total: 0, examples: [] },
          { kind: 'removed', total: sent.rows.length, examples: [] },
        ]
      : [
          {
            kind: 'added',
            total: 75,
            examples: Array.from({ length: 50 }, (_, i) => ({
              brand_name: `Tfakebrand ${i + 1}`,
              before: null,
              after: `Tfakebrand ${i + 1}, tfakesalt, 5 mg, oral tablet, Test Labs`,
            })),
          },
          { kind: 'changed', total: 1, examples: [{ brand_name: 'Tfakecol 500', before: 'Tfakecol 500, 500 mg, Old Labs', after: 'Tfakecol 500, 500 mg, Test Labs' }] }, // prettier-ignore
          { kind: 'removed', total: 1, examples: [{ brand_name: 'Dolo 650', before: 'Dolo 650, paracetamol, 650 mg', after: null }] }, // prettier-ignore
        ];

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (body: object, status = 200) =>
      route.fulfill({ status, json: { ok: status === 200, ...body } });
    const base = '/api/admin/system/drugs';

    if (path === '/api/admin/whoami') return json({ userId: 'admin-1', twoFactor: true });
    if (path === '/api/admin/integrations') {
      const provider = (provider_id: string) => ({ provider_id, source: 'default' });
      return json({
        data_mode: 'synthetic',
        real_mode_confirmed_at: null,
        real_mode_eligible: { ok: false, checks: {}, reasons: [] },
        catalog: [],
        configs: [],
        resolved: {
          ai: provider('mock'),
          storage: provider('postgres'),
          realtime: provider('postgres'),
          whatsapp: provider('wa_me'),
          email: provider('dev_display'),
        },
        audit: [],
      });
    }
    // The WhatsApp set-up on the same page (T-133); not part of these tests.
    if (path === '/api/admin/whatsapp') return json({});
    if (path === base) {
      return json({
        stats: {
          total_drugs: 2,
          total_salts: 2,
          total_aliases: 0,
          schedule_counts: { H: 1, H1: 0, X: 0, otc: 1 },
        },
        items: [
          { id: '1', brand_name: 'Tfakebrand 1', generic_salt: 'tfakesalt', strength: '5 mg', dosage_form: 'oral tablet', manufacturer: 'Test Labs', schedule: null, schedule_confirmed: false, source: 'cdci', aliases: [] }, // prettier-ignore
          { id: '2', brand_name: 'Tfakebrand 2', generic_salt: 'tfakesalt b', strength: '5 mg', dosage_form: 'oral tablet', manufacturer: 'Test Labs', schedule: 'H', schedule_confirmed: true, source: 'cdci', aliases: [] }, // prettier-ignore
        ],
        page: 1,
        page_size: 20,
        total: 2,
        total_pages: 1,
      });
    }
    if (path === `${base}/review-sheet`) {
      const open = {
        schedule: null,
        schedule_source: null,
        allergy_groups: null,
        allergy_words: null,
        allergy_source: null,
        dose_reviewed: null,
        max_daily_mg: null,
        dose_source: null,
        pharmacist_name: null,
        signed_on: null,
      };
      return json({
        rows: [
          { salt: 'tfakesalt', brands: 3, examples: ['Tfakebrand 1'], ...open },
          { salt: 'tfakesalt b', brands: 1, examples: ['Tfakebrand 2'], ...open },
        ],
      });
    }
    if (path === `${base}/reviews`) {
      sent.signed = request.postDataJSON() as Record<string, unknown>;
      return json({ signed: 1 });
    }
    if (path === `${base}/lists` && method === 'GET') return json({ lists });
    if (path === `${base}/lists`) {
      const body = request.postDataJSON() as { release: string; brand_count: number; left_out_count: number }; // prettier-ignore
      lists = [
        ...lists,
        { id: 'list-1', kind: 'cdci', status: 'loading', uploaded_at: at, activated_at: null, ...body }, // prettier-ignore
      ];
      return json({ id: 'list-1' });
    }
    const [, id, action = 'discard'] = /lists\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const list = lists.find((l) => l.id === id);
    if (action === 'changes') return json({ changes: changes(list) });
    sent.actions.push(action);
    if (action === 'rows') {
      sent.rows.push(...(request.postDataJSON() as { rows: unknown[] }).rows);
    } else if (action === 'ready') {
      if (list) list.status = 'ready';
    } else if (action === 'activate' && list) {
      const live = lists.find((l) => l.status === 'active');
      if (live) live.status = 'previous';
      else {
        lists.push({ id: 'list-0', kind: 'before', release: 'Before the first list', status: 'previous', brand_count: 80, left_out_count: 0, uploaded_at: at, activated_at: at }); // prettier-ignore
      }
      list.status = 'active';
    } else if (action === 'discard') lists = lists.filter((l) => l.id !== id);
    return json({});
  });
  return sent;
}

// Screenshots are for people, so they are taken at twice the size.
if (shots) test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } });

async function openMedicines(page: Page) {
  await page.goto('/system');
  await page.getByRole('tab', { name: 'Medicines' }).click();
}

const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};

test('T-057: a list takes effect only when made live, and there is a way back', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await openMedicines(page);
  const lists = page.getByTestId('medicine-lists');
  await expect(lists).toContainText('No full medicine list yet.');
  // The credit line belongs to the real list, so without one there is none (T-140).
  await expect(lists.getByTestId('medicine-list-credit')).toHaveCount(0);
  await shot(page, '1-upload');

  // One file is not the whole list.
  await lists.getByLabel('Text files of the list').setInputFiles(sampleFiles.slice(0, 1));
  await expect(lists.getByRole('alert')).toContainText('Missing:');

  await lists.getByLabel('Text files of the list').setInputFiles(sampleFiles);
  await expect(lists.getByRole('definition').first()).not.toHaveText('0');
  const [left] = await Promise.all([
    page.waitForEvent('download'),
    lists.getByRole('button', { name: 'Save the lines left out' }).click(),
  ]);
  expect(readFileSync(await left.path(), 'utf8')).toContain('"file","line","name","why"');
  await lists.getByLabel('Release date of the list').fill('2026-12-15');
  await shot(page, '2-files-read');
  await lists.getByRole('button', { name: 'Upload' }).click();

  await expect(lists).toContainText('List of 15 Dec 2026, not live yet');
  expect(sent.rows.length).toBeGreaterThan(5);
  expect(sent.actions).toEqual(['rows', 'ready']);
  await expect(lists.getByRole('table')).toContainText('Tfakebrand 20,');
  await expect(lists.getByRole('table')).not.toContainText('Tfakebrand 21,');
  await shot(page, '3-what-will-change');
  await lists.getByRole('radio', { name: 'No longer listed: 1' }).click();
  await expect(lists).toContainText('They stay in saved prescriptions');
  await expect(lists.getByRole('table')).toContainText('Dolo 650');

  await lists.getByRole('button', { name: 'Make this list live' }).click();
  await expect(lists).toContainText('Live now: List of 15 Dec 2026.');
  await expect(lists.getByTestId('medicine-list-credit')).toContainText(
    'release of 15 December 2026, © C-DAC, Pune',
  );
  await shot(page, '4-live');

  await lists.getByRole('button', { name: 'Go back to the one before' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('stay as they are');
  await expect(dialog.getByRole('table')).toContainText('Dolo 650');
  await shot(page, '5-go-back');
  await dialog.getByRole('button', { name: 'Go back' }).click();
  await expect(lists).toContainText('Live now: The medicines from before the first list.');
  await expect(lists.getByTestId('medicine-list-credit')).toHaveCount(0);
});

test('T-057: only rows the pharmacist signed are saved, and an open schedule is never "OTC"', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await openMedicines(page);
  const table = page.getByRole('table', { name: 'Medicines' });
  await expect(table.getByRole('row', { name: /Tfakebrand 1/ })).toContainText('Not confirmed');

  const review = page.getByTestId('pharmacist-review');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    review.getByRole('button', { name: 'Save the sheet to fill in' }).click(),
  ]);
  const sheet = readFileSync(await download.path(), 'utf8');
  const upload = async (row: string) =>
    review.getByLabel('The filled-in sheet (CSV)').setInputFiles({
      name: 'sheet.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(sheet.replace(/^tfakesalt,.*$/m, row)),
    });

  await upload('tfakesalt,Tfakebrand 1,H,,none,,Test source,,,,,,yes,');
  await expect(review.getByRole('alert')).toContainText('schedule has no source');
  await expect(review.getByRole('button', { name: 'Save the signed rows' })).toBeHidden();

  await upload('tfakesalt,Tfakebrand 1,H,Test source,none,,Test source,10,Test source,,,,yes,');
  await expect(review).toContainText('Signed rows: 1. Not signed, so not used: 1.');
  await review.getByLabel('Pharmacist’s name').fill('Test Pharmacist');
  await review.getByLabel('Registration number').fill('TEST-0001');
  await review.getByLabel('Signed on').fill('2026-12-20');
  await shot(page, '6-review');
  await review.getByRole('button', { name: 'Save the signed rows' }).click();
  await expect(review.getByRole('alert')).toContainText('Confirm that the pharmacist signed');
  expect(sent.signed).toBeNull();
  await review.getByLabel('This registered pharmacist checked and signed these rows.').check();
  await review.getByRole('button', { name: 'Save the signed rows' }).click();
  await expect(review).toContainText('Substances saved: 1.');
  expect(sent.signed).toMatchObject({
    pharmacist_reg_no: 'TEST-0001',
    signed_on: '2026-12-20',
    rows: [{ salt: 'tfakesalt', schedule: 'H', allergy_groups: [], max_daily_mg: 10 }],
  });
});
