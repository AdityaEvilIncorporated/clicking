import { expect, test, type Page } from './signed-in';
import { ENCOUNTER_2, ENCOUNTER_ID, makeWorkspace, mockConsultApi } from './consult-harness';
import { fakeServer } from './scribe-harness';

// T-101: the consultation screen in the Soma look. Made-up patients and a fake microphone only.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const approveButton = (page: Page) => page.getByRole('button', { name: 'Approve', exact: true });
const VOICE = ['ambient-scribe', 'quick-dictate'];

async function open(
  page: Page,
  opts: { docks?: string[]; empty?: boolean; checksOff?: string[] } = {},
) {
  const docks = opts.docks ?? [];
  const api = await mockConsultApi(page, {
    enabledDocks: docks,
    ...(opts.empty ? { empty: true } : {}),
    ...(opts.checksOff ? { checksOff: opts.checksOff } : {}),
  });
  await page.goto(`/consult/${ENCOUNTER_ID}?docks=${docks.join(',')}&scribe_vad=off`);
  await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
  return api;
}

/** Holds matching requests until released, then lets the earlier mock answer. */
async function hold(page: Page, url: string) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(url, async (route) => {
    held += 1;
    await gate;
    await route.fallback();
  });
  return { release: () => release(), count: () => held };
}

/** The second patient in the queue, with an empty prescription. */
async function mockSecondPatient(page: Page) {
  const second = makeWorkspace({ empty: true });
  await page.route(`**/api/consult/${ENCOUNTER_2}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        workspace: {
          ...second,
          encounter: { ...second.encounter, id: ENCOUNTER_2, token_number: 5 },
          patient: { ...second.patient, full_name: 'Test Sunita Deshmukh', age_years: 58 },
          history: [],
        },
      },
    }),
  );
}

async function openSecondPatient(page: Page) {
  await page.getByRole('button', { name: /^Queue/ }).click();
  await page.getByRole('button', { name: /Test Sunita/ }).click();
  await expect(page.getByRole('heading', { name: /Test Sunita/ })).toBeVisible();
}

test.describe('voice', () => {
  for (const [code, text] of [
    ['consent_required', 'The patient has not agreed to voice recording'],
    ['scribe_not_live', 'The scribe is not turned on for this clinic'],
    ['role_not_allowed', 'Only a doctor or the clinic owner can record'],
  ] as const) {
    test(`says once, in plain words, why the server refused: ${code}`, async ({ page }) => {
      await page.route('**/api/d/ambient-scribe/**', (route) =>
        route.fulfill({ status: 403, json: { ok: false, error: code } }),
      );
      await open(page, { docks: VOICE, empty: true });
      await page.getByRole('button', { name: 'Start Recording' }).click();
      await page.waitForTimeout(700);
      await page.getByRole('button', { name: 'Pause' }).click();
      await expect(page.getByText(text)).toHaveCount(1);
      await expect(page.locator('main [role=alert]')).toHaveCount(1);
      await expect(page.locator('main [role=status]')).toHaveCount(0);
      await expect(page.getByText(code)).toHaveCount(0);
    });
  }

  test('without consent there is no recording, and the screen says so once', async ({ page }) => {
    await mockConsultApi(page, { enabledDocks: VOICE, empty: true });
    await page.route(`**/api/consult/${ENCOUNTER_ID}`, (route) =>
      route.fulfill({
        json: {
          ok: true,
          workspace: { ...makeWorkspace({ empty: true }), ambient_consent_granted: false },
        },
      }),
    );
    await page.goto(`/consult/${ENCOUNTER_ID}?docks=${VOICE.join(',')}`);
    await expect(page.getByText(/patient has not agreed/)).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Quick Dictate/ })).toHaveCount(0);
  });

  test('Approve waits while recording and while writing, also from the keyboard', async ({
    page,
  }) => {
    fakeServer(page);
    const finish = await hold(page, '**/api/d/ambient-scribe/**/finish');
    const api = await open(page, { docks: [...VOICE, 'templates-formulary'], empty: true });
    await expect(approveButton(page)).toBeEnabled(); // only the recording can block it here

    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(page.getByText('Listening')).toBeVisible();
    await expect(approveButton(page)).toBeDisabled();
    await expect(page.getByText('You can approve after the recording')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Templates' })).toBeHidden();
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(700);

    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect.poll(finish.count).toBe(1);
    await expect(approveButton(page)).toBeDisabled();
    await page.keyboard.press('Control+Enter');
    finish.release();
    await expect(page.getByText(/Draft ready/)).toBeVisible();
    await expect(page.locator('[data-med-row="0"]')).toContainText('Dolo 650');
    expect(api.getApprovedCount()).toBe(0);
  });

  test('what the doctor types after the recording stays', async ({ page }) => {
    fakeServer(page);
    await open(page, { docks: VOICE, empty: true });
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect(page.locator('[data-med-row="0"]')).toBeVisible();
    await page.getByLabel('Advice').fill('Rest for two days');
    await page.locator('[data-med-row="0"]').getByLabel('Days').selectOption('7 days');
    await page.waitForTimeout(500);
    await expect(page.getByLabel('Advice')).toHaveValue('Rest for two days');
    await expect(page.locator('article[data-rx-lang]')).toContainText('7 days');
  });
});

test.describe('safety', () => {
  test('a duplicate medicine needs a reason or has to go', async ({ page }) => {
    await open(page, { empty: true });
    await page.route('**/safety-check', (route) => {
      const { rx } = route.request().postDataJSON() as { rx: { medications: unknown[] } };
      return route.fulfill({
        json: {
          ok: true,
          alerts:
            rx.medications.length > 1
              ? [{ code: 'DUPLICATE_SALT', severity: 'warn', indexes: [0, 1], salt: 'paracetamol' }]
              : [],
          missing: [],
          matchedDrugIds: [],
          approvable: true,
        },
      });
    });
    for (const row of [0, 1]) {
      await page.getByLabel('Add medicine').fill('Dolo');
      await page
        .getByRole('option', { name: /Dolo 650/ })
        .first()
        .click();
      const med = page.locator(`[data-med-row="${row}"]`);
      await med.getByLabel('Dose').selectOption('1 tablet');
      await med.getByLabel('How often').selectOption('1-0-1');
      await med.getByLabel('Days').selectOption('3 days');
    }
    await expect(page.getByText('1 duplicate medicine')).toBeVisible();
    await expect(approveButton(page)).toBeDisabled();

    await page.getByLabel('Reason to keep it').fill('ok');
    await expect(page.getByRole('button', { name: 'Confirm override' })).toBeDisabled();
    await page.getByLabel('Reason to keep it').fill('Different times of day');
    await page.getByRole('button', { name: 'Confirm override' }).click();
    await expect(approveButton(page)).toBeEnabled();

    await page.getByRole('button', { name: 'Clear' }).click();
    await expect(approveButton(page)).toBeDisabled();
    await page.getByRole('button', { name: /^Remove medicine 2/ }).click();
    await expect(page.locator('[data-safety-alert]')).toHaveCount(0);
    await expect(approveButton(page)).toBeEnabled();
  });

  test('paper printed from the browser says draft until approval, and again after an edit', async ({
    page,
  }) => {
    await open(page, { empty: true });
    const paper = page.locator('article[data-rx-lang]');
    const english = paper.getByText('Draft, not approved');
    const hindi = paper.getByText('ड्राफ़्ट, स्वीकृत नहीं');
    await expect(english).toBeHidden(); // on the screen the bar below already says it

    await page.emulateMedia({ media: 'print' });
    await expect(english).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await page.getByLabel('Prescription language').selectOption('hi');
    await page.emulateMedia({ media: 'print' });
    await expect(hindi).toBeVisible();
    await expect(english).toHaveCount(0);

    await page.emulateMedia({ media: 'screen' });
    await approveButton(page).click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(paper).toBeVisible();
    await expect(hindi).toHaveCount(0);

    await page.emulateMedia({ media: 'screen' });
    await page.getByLabel('Advice').fill('Rest for two days');
    await page.emulateMedia({ media: 'print' });
    await expect(hindi).toBeVisible();
  });

  test('a visit reopened after approval prints without the draft mark until it is edited', async ({
    page,
  }) => {
    await mockConsultApi(page, { enabledDocks: [] });
    const saved = makeWorkspace({ empty: true });
    await page.route(`**/api/consult/${ENCOUNTER_ID}`, (route) =>
      route.fulfill({
        json: {
          ok: true,
          workspace: { ...saved, prescription: { ...saved.prescription, status: 'approved' } },
        },
      }),
    );
    await page.goto(`/consult/${ENCOUNTER_ID}`);
    const mark = page.locator('[data-rx-draft-mark]');
    await expect(page.locator('article[data-rx-lang]')).toBeVisible();
    await expect(mark).toHaveCount(0);
    await page.getByLabel('Advice').fill('Rest for two days');
    await page.emulateMedia({ media: 'print' });
    await expect(mark).toBeVisible();
  });

  test('"Type another" dose blocks Approve until it is set', async ({ page }) => {
    await open(page, { empty: true });
    await page.getByLabel('Add medicine').fill('Dolo');
    await page
      .getByRole('option', { name: /Dolo 650/ })
      .first()
      .click();
    const med = page.locator('[data-med-row="0"]');
    await med.getByLabel('Dose').selectOption('1 tablet');
    await med.getByLabel('How often').selectOption('1-0-1');
    await med.getByLabel('Days').selectOption('3 days');
    await expect(approveButton(page)).toBeEnabled();
    await med.getByLabel('Dose', { exact: true }).selectOption({ label: 'Type another' });
    await expect(approveButton(page)).toBeDisabled();
    await med.getByLabel('Type the dose').fill('1.5 tablets');
    await med.getByRole('button', { name: 'Set dose' }).click();
    await expect(approveButton(page)).toBeEnabled();
    await expect(page.locator('article[data-rx-lang]')).toContainText('1.5 tablets');
  });

  for (const [what, url] of [
    ['approval', '**/approve'],
    ['draft', '**/draft'],
  ] as const) {
    test(`a late ${what} reply does not reach the next patient`, async ({ page }) => {
      const late = await hold(page, url); // goes first: later routes win, so re-added below
      await open(page, { empty: true });
      await page.unroute(url);
      const again = await hold(page, url);
      late.release();
      await mockSecondPatient(page);
      if (what === 'approval') await approveButton(page).click();
      else await page.getByRole('button', { name: 'Repeat last' }).click();
      await expect.poll(again.count).toBe(1);

      await openSecondPatient(page);
      again.release();
      await page.waitForTimeout(500);
      await expect(page.getByText(/approved & saved/)).toHaveCount(0);
      await expect(page.locator('[data-med-row]')).toHaveCount(0);
      await expect(approveButton(page)).toBeEnabled();
    });
  }
});

/** Text whose colour is too close to the flat colour behind it (WCAG AA). */
const lowContrast = (page: Page) =>
  page.evaluate(() => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const light = (c: number[]) => {
      const [r = 0, g = 0, b = 0] = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind = (el: Element | null): number[] => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor);
        if (c.length === 3 || (c[3] ?? 0) > 0.99) return c;
      }
      return [255, 255, 255];
    };
    const bad: string[] = [];
    for (const el of document.querySelectorAll('body *')) {
      const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      if (!words || !el.checkVisibility() || el.closest(':disabled, option, script, style')) {
        continue;
      }
      const style = getComputedStyle(el);
      const [a, b] = [light(rgb(style.color)), light(behind(el))].sort((x, y) => y - x);
      const ratio = ((a ?? 0) + 0.05) / ((b ?? 0) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) bad.push(`${ratio.toFixed(2)} ${el.textContent?.trim()}`);
    }
    return bad;
  });

test.describe('sizes and colours', () => {
  for (const [name, width, height] of [
    ['computer', 1366, 768],
    ['tablet', 820, 1180],
    ['phone', 390, 844],
    ['computer at 200% zoom', 683, 384],
  ] as const) {
    test(`fits a ${name}, with readable colours`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { docks: [...VOICE, 'vitals-panel', 'templates-formulary'] });
      await page.getByTitle('Edit vitals').click();
      await page.getByRole('button', { name: 'Templates' }).click();
      await page.getByRole('button', { name: 'Azee', exact: true }).click();
      await page.waitForTimeout(400);
      const wider = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wider).toBeLessThanOrEqual(0);
      expect(await lowContrast(page)).toEqual([]);
      // Every control can be scrolled into view and is not covered by the bar at the bottom.
      await page.getByRole('combobox', { name: 'Follow-up' }).click();
      await expect(page.getByRole('combobox', { name: 'Follow-up' })).toBeFocused();
      await approveButton(page).scrollIntoViewIfNeeded();
      await expect(approveButton(page)).toBeInViewport({ ratio: 1 });
    });
  }
});

test('the whole visit works with the keyboard alone', async ({ page }) => {
  const api = await open(page, { docks: ['quick-dictate', 'templates-formulary'], empty: true });
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      const label = el instanceof HTMLInputElement || el instanceof HTMLSelectElement;
      return (label ? el.labels?.[0]?.textContent : el?.textContent)?.trim() ?? '';
    });
  const tabTo = async (name: string) => {
    for (let i = 0; i < 60; i += 1) {
      if ((await focused()) === name) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`The keyboard never reached "${name}"`);
  };

  await tabTo('Templates');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Templates', { exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Templates' })).toBeFocused();

  await tabTo('Complaints');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Complaints')).not.toHaveValue('');

  await tabTo('Add medicine');
  await page.keyboard.type('Dolo');
  await expect(page.getByRole('option', { name: /Dolo 650/ }).first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-med-row="0"]')).toContainText('Paracetamol 650 mg');

  await page.keyboard.press('Shift+Tab'); // Days
  expect(await focused()).toBe('Days');
  await page.keyboard.type('5');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  expect(await focused()).toBe('How often');
  await page.keyboard.type('1-0-1');
  await page.keyboard.press('Shift+Tab');
  expect(await focused()).toBe('Dose');
  await page.keyboard.type('1 t');
  await expect(approveButton(page)).toBeEnabled();
  await tabTo('Approve');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
  expect(api.getApprovedCount()).toBe(1);
});

test.describe('loading, empty, offline and error', () => {
  test('shows the page shape while the patient loads', async ({ page }) => {
    await mockConsultApi(page, { enabledDocks: [] });
    const load = await hold(page, `**/api/consult/${ENCOUNTER_ID}`);
    await page.goto(`/consult/${ENCOUNTER_ID}`);
    await expect(page.getByRole('status', { name: 'Opening the consultation' })).toBeVisible();
    load.release();
    await expect(page.getByRole('heading', { name: /Test Ramesh/ })).toBeVisible();
  });

  test('says when nobody is in consultation', async ({ page }) => {
    await mockConsultApi(page, { enabledDocks: [] });
    await page.route('**/api/consult/active', (route) =>
      route.fulfill({ json: { ok: true, workspace: null } }),
    );
    await page.goto('/consult');
    await expect(page.getByRole('heading', { name: 'No patient in consultation' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Queue (2)' })).toBeVisible();
    // Who is next is shown, and opened only when asked (T-143).
    await expect(page.getByText(/^Next: token \d+, /)).toBeVisible();
    await page.getByRole('button', { name: /^(Open|Call in)$/ }).click();
    await expect(page).toHaveURL(/\/consult\/[0-9a-f-]+$/);
  });

  test('a failed load can be tried again', async ({ page }) => {
    await mockConsultApi(page, { enabledDocks: [] });
    let fail = true;
    await page.route(`**/api/consult/${ENCOUNTER_ID}`, (route) =>
      fail
        ? route.fulfill({ status: 500, json: { ok: false, error: 'Test failure' } })
        : route.fallback(),
    );
    await page.goto(`/consult/${ENCOUNTER_ID}`);
    await expect(page.getByRole('alert')).toContainText('This consultation did not open.');
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: /Test Ramesh/ })).toBeVisible();
  });

  test('offline and a failed save are said in words, and the typed text stays', async ({
    page,
    context,
  }) => {
    await open(page, { empty: true });
    await page.getByLabel('Advice').fill('Rest');
    await page.route('**/draft', (route) => route.abort('internetdisconnected'));
    await context.setOffline(true);
    await expect(page.getByText('No internet.')).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('alert')).toContainText('The draft was not saved.');
    await expect(page.getByLabel('Advice')).toHaveValue('Rest');
    await page.getByRole('button', { name: 'Dismiss error' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test('Templates are offered only while the clinic has them switched on (T-056)', async ({
  page,
}) => {
  await open(page, { docks: ['quick-dictate'], empty: true });
  await expect(approveButton(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Templates' })).toHaveCount(0);
});

test('a saved template is added to the prescription, and its open dose blocks Approve (T-123)', async ({
  page,
}) => {
  await page.route('**/api/d/templates-formulary/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/templates')) {
      return route.fulfill({
        json: {
          ok: true,
          count: 1,
          templates: [
            {
              id: 't1',
              name: 'My fever set',
              tag: 'General',
              chief_complaints: [],
              diagnosis: [],
              advice: ['Drink plenty of water'],
              medications: [],
              follow_up: null,
              use_count: 1,
            },
          ],
        },
      });
    }
    return route.fulfill({
      json: {
        ok: true,
        template_id: 't1',
        template_name: 'My fever set',
        use_count: 2,
        draft: {
          audio_quality: null,
          chief_complaints: [],
          diagnosis: [],
          medications: [
            {
              brand: 'Testol 500',
              generic_salt: null,
              dose: null,
              frequency: '1-0-1',
              duration: { value: 3, unit: 'days' },
              route: 'oral',
              instructions: null,
              source_quote: null,
              confidence: null,
            },
          ],
          investigations: [],
          advice: [{ text: 'Drink plenty of water', source_quote: null }],
          follow_up: null,
          prior_meds_mentioned_not_prescribed: [],
        },
      },
    });
  });
  await open(page, { docks: ['quick-dictate', 'templates-formulary'], empty: true });
  await page.getByRole('button', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'My fever set' }).click();
  await expect(page.getByLabel('Advice')).toHaveValue(/Drink plenty of water/);
  await expect(page.getByText('Testol 500').first()).toBeVisible();
  await expect(approveButton(page)).toBeDisabled();
});

test('a medicine typed by name is approved without its salt, and said to be not checked (D-057)', async ({
  page,
}, testInfo) => {
  await open(page, { empty: true });
  await page.getByLabel('Add medicine').fill('Test Tonic');
  await page.getByText('Add “Test Tonic” manually').click();
  const meds = page.getByRole('region', { name: 'Medications' });
  await expect(meds.getByText(/Not checked for allergies/)).toBeVisible();
  await expect(meds.getByText(/This patient is allergic to Penicillin/)).toBeVisible();
  await expect(approveButton(page)).toBeDisabled();
  for (const field of ['Dose', 'How often', 'Days']) {
    await meds.getByLabel(field, { exact: true }).selectOption({ index: 1 });
  }
  await expect(meds.getByRole('button', { name: 'Add salt for Test Tonic' })).toBeVisible();
  await expect(approveButton(page)).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('no-salt.png') });
});

test('a check that is off is named above the medicines, and a missing dose prints as not written (T-190)', async ({
  page,
}, testInfo) => {
  await open(page, { empty: true, checksOff: ['allergy', 'missing_dose'] });
  const meds = page.getByRole('region', { name: 'Medications' });
  await expect(meds.getByText('Switched off for this clinic.')).toBeVisible();
  await expect(meds.getByText('Allergies', { exact: true })).toBeVisible();
  await expect(meds.getByText('Missing dose, frequency or days')).toBeVisible();
  await page.getByLabel('Add medicine').fill('Test Tonic');
  const checked = page.waitForResponse('**/safety-check');
  await page.getByText('Add “Test Tonic” manually').click();
  await checked;
  await expect(meds.getByText(/^Not checked for/)).toBeVisible();
  // The server's answer to the check says it again, so the line stays and Approve stays open.
  await expect(meds.getByText('Switched off for this clinic.')).toBeVisible();
  await expect(approveButton(page)).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('checks-off.png') });
  await approveButton(page).click();
  const paper = page.getByLabel('Live prescription preview');
  await expect(paper.getByText('Not written: dose, how often, number of days')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('not-written.png') });
});

test('Enter never adds a medicine that only looks like the typed name', async ({ page }) => {
  await open(page, { empty: true });
  const hit = (brand_name: string, band: string) => ({
    drug_id: brand_name,
    brand_name,
    generic_salt: 'testol',
    strength: null,
    dosage_form: 'tablet',
    schedule: 'H',
    score: 0.5,
    band,
    ingredients: [],
    drug_classes: [],
  });
  const answers: Record<string, ReturnType<typeof hit>[]> = {
    'Curewell Forte': [hit('Cralf-O', 'RED')],
    Dolo: [hit('Dolo 500', 'AMBER'), hit('Dolo 650', 'AMBER')],
    'Dolo 650': [hit('Dolo 650', 'GREEN'), hit('Dolo 500', 'RED')],
  };
  await page.route('**/api/drugs/search**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        matches: answers[new URL(route.request().url()).searchParams.get('q') ?? ''] ?? [],
      },
    }),
  );
  const field = page.getByLabel('Add medicine');
  const rows = page.locator('[data-med-row]');
  for (const [typed, first] of [
    ['Curewell Forte', 'Cralf-O'],
    ['Dolo', 'Dolo 500'],
  ] as const) {
    await field.fill(typed);
    await expect(page.getByRole('option', { name: new RegExp(first) })).toBeVisible();
    await field.press('Enter');
    await expect(page.getByText('Choose one: click it')).toBeVisible();
    await expect(field).toHaveValue(typed);
    await expect(rows).toHaveCount(0);
  }
  // Moved to with the arrow keys, it is the doctor's choice.
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Dolo 650');

  await field.fill('Dolo 650');
  await expect(page.getByRole('option', { name: /Dolo 500/ })).toBeVisible();
  await field.press('Enter');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('Dolo 650');
});

test('Complaints accepts free text without forcing a dropdown, and filters fragments (T-154)', async ({
  page,
}) => {
  await open(page, { empty: true });
  const complaints = page.getByLabel('Complaints');

  // Focusing the box alone does not pop a dropdown over the form.
  await complaints.click();
  await expect(page.getByRole('listbox', { name: 'Common complaints' })).toHaveCount(0);

  // Typing a completely new complaint shows no dropdown and lands on the Rx paper.
  await complaints.fill('Left knee swelling x 4 days');
  await expect(page.getByRole('listbox', { name: 'Common complaints' })).toHaveCount(0);
  await expect(page.locator('article[data-rx-lang="en"]')).toContainText(
    'Left knee swelling x 4 days',
  );

  // Typing a partial match after a comma filters suggestions and replaces only that fragment.
  await complaints.fill('back pain, fev');
  await expect(page.getByRole('option', { name: 'Fever' })).toBeVisible();
  await page.getByRole('option', { name: 'Fever' }).click();
  await expect(complaints).toHaveValue('back pain, Fever');
});

test('Complete consultation closes the finished visit when opened from /consult (T-154)', async ({
  page,
}) => {
  await mockConsultApi(page, { enabledDocks: [], empty: true });
  let approved = false;
  const active = makeWorkspace({ empty: true });
  await page.route('**/api/consult/queue', (route) =>
    route.fulfill({
      json: {
        ok: true,
        items: [
          {
            encounter_id: ENCOUNTER_ID,
            token_number: 4,
            status: approved ? 'completed' : 'in_consult',
            queue_position: approved ? null : 1,
            created_at: '2026-12-19T09:00:00.000Z',
            patient: {
              id: active.patient.id,
              full_name: active.patient.full_name,
              age_years: active.patient.age_years,
              sex: active.patient.sex,
              allergies: [],
            },
          },
        ],
      },
    }),
  );
  await page.route('**/api/consult/active', (route) =>
    route.fulfill({ json: { ok: true, workspace: approved ? null : active } }),
  );
  await page.route(`**/api/consult/${ENCOUNTER_ID}/approve`, (route) => {
    approved = true;
    const body = route.request().postDataJSON() as { rx: typeof active.prescription.structured_rx };
    return route.fulfill({
      json: {
        ok: true,
        prescription: {
          id: 'rx-done',
          version: 1,
          status: 'approved',
          structured_rx: body.rx,
          edit_diff: null,
          approved_at: '2026-12-26T00:00:00.000Z',
          approved_by: 'doc-1',
          approver: {
            name: 'Dr. Test',
            qualifications: ['MBBS'],
            council: 'Test Council',
            registration_number: 'T-1',
          },
        },
        safety_alerts: [],
        handoff: { encounter_id: ENCOUNTER_ID, prescription_id: 'rx-done', version: 1 },
      },
    });
  });

  await page.goto('/consult');
  await page.getByLabel('Advice').fill('Rest');
  await approveButton(page).click();
  await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
  await page.getByRole('button', { name: 'Complete consultation' }).click();
  await expect(page.getByRole('heading', { name: 'No patient in consultation' })).toBeVisible();
});

test('History shows full past prescription details and Open PDF requests /api/rx/:id/pdf (T-154)', async ({
  page,
}) => {
  await mockConsultApi(page, { enabledDocks: [], empty: true });
  const ws = makeWorkspace({ empty: true });
  const pastId = '00000000-0000-4000-8000-0000000000h1';
  let pdfRequested = false;
  await page.route(`**/api/consult/${ENCOUNTER_ID}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        workspace: {
          ...ws,
          history: [
            {
              id: pastId,
              encounter_id: '00000000-0000-4000-8000-0000000000e0',
              version: 1,
              approved_at: '2026-12-10T09:00:00.000Z',
              approver: {
                name: 'Dr. Past',
                qualifications: ['MBBS'],
                council: 'Test Council',
                registration_number: 'P-1',
              },
              structured_rx: {
                chief_complaints: [{ text: 'Sore throat', source_quote: null, confidence: null }],
                diagnosis: [
                  {
                    text: 'Acute Pharyngitis',
                    certainty: 'confirmed',
                    source_quote: null,
                    confidence: null,
                  },
                ],
                medications: [
                  {
                    brand: 'Dolo 650',
                    generic_salt: 'Paracetamol 650 mg',
                    dose: '1 tablet',
                    frequency: '1-0-1',
                    duration: { value: 3, unit: 'days' },
                    route: 'oral',
                    instructions: 'after food',
                    source_quote: null,
                    confidence: null,
                  },
                ],
                investigations: [{ name: 'CBC', source_quote: null }],
                advice: [{ text: 'Warm salt gargles', source_quote: null }],
                prior_meds_mentioned_not_prescribed: [],
                follow_up: { after_days: 5, condition: null, source_quote: null },
                audio_quality: null,
              },
              safety_overrides: [],
            },
          ],
        },
      },
    }),
  );
  await page.route(`**/api/rx/${pastId}/pdf`, (route) => {
    pdfRequested = true;
    return route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from('%PDF-1.4\n%test\n'),
    });
  });

  await page.goto(`/consult/${ENCOUNTER_ID}`);
  await page.getByRole('tab', { name: /History/ }).click();
  await expect(page.getByText('Acute Pharyngitis')).toBeVisible();
  await expect(page.getByText('Dr. Past')).toBeVisible();
  await expect(page.getByText('C/o: Sore throat')).toBeVisible();
  await expect(page.getByText('after food')).toBeVisible();
  await expect(page.getByText('Tests: CBC')).toBeVisible();
  await expect(page.getByText('Advice: Warm salt gargles')).toBeVisible();
  await expect(page.getByText('Follow-up: After 5 days')).toBeVisible();

  await page.getByRole('button', { name: 'Open PDF' }).click();
  await expect.poll(() => pdfRequested).toBe(true);
});
