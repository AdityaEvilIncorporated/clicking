import { expect, test, type Page } from './signed-in';

// T-135: every clinic page sits in one frame with one menu, made for the person's role.

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const ALL = [
  ...['reception-queue', 'billing', 'fee-tally', 'appointments', 'followup-reminders'],
  ...['lab-lite', 'templates-formulary', 'ambient-scribe', 'quick-dictate', 'vitals-panel'],
];
type Role = 'owner' | 'doctor' | 'receptionist' | 'lab';

const due = (n: number, name: string, due_date: string, consent_granted: boolean) => ({
  id: `00000000-0000-4000-8000-00000000f00${n}`,
  patient_id: `00000000-0000-4000-8000-00000000b00${n}`,
  patient_name: name,
  phone_masked: '•••• 0001',
  due_date,
  language: 'en',
  status: 'pending',
  consent_granted,
});

async function open(page: Page, role: Role, path: string) {
  const sent: string[] = [];
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/docks') return json({ enabled: ALL, role });
      if (pathname === '/api/me')
        return json({
          ok: true,
          user: { id: 'u1', email: 'staff@example.test', full_name: 'Test Staff' },
          memberships: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic', role }],
          activeClinicId: CLINIC,
          activeRole: role,
        });
      if (pathname === '/api/patients')
        return json({ ok: true, patients: [], front_desk: role !== 'doctor' });
      if (pathname === '/api/d/reception-queue/state')
        return json({
          ok: true,
          front_desk: role !== 'doctor',
          consultation: role !== 'receptionist',
          settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
          doctors: [],
          in_cabin: [],
          waiting: [],
          print_tray: [],
          stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
        });
      if (pathname === '/api/d/followup-reminders/queue')
        return json({
          ok: true,
          today: '2026-12-24',
          items: [
            due(1, 'Test Kavita', '2026-12-24', true),
            due(2, 'Test Suresh', '2026-12-22', false),
          ],
          counts: { due: 2, upcoming: 0, sent: 0, done: 0 },
        });
      if (/followup-reminders\/.*(dispatch|send)/.test(pathname)) {
        sent.push(route.request().postData() ?? '');
        return json({ ok: true, channel: 'wa_me', wa_me_url: null });
      }
      return json({ ok: false }, 404);
    },
  );
  await page.goto(path);
  return sent;
}

const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });

const MENUS: Record<Role, string[]> = {
  receptionist: [
    ...['Front desk', 'Patients', 'Appointments', 'Follow-ups', 'Billing', 'Lab', 'Settings'],
  ],
  doctor: [
    ...['Front desk', 'Patients', 'My hours', 'Follow-ups', 'Consultation', 'Templates', 'Lab'],
    'Settings',
  ],
  owner: [
    ...['Front desk', 'Patients', 'Appointments', 'Follow-ups', 'Billing', 'Consultation'],
    ...['Templates', 'Lab', 'Overview', 'Settings'],
  ],
  lab: ['Lab', 'Settings'],
};

for (const role of ['receptionist', 'doctor', 'owner', 'lab'] as const) {
  test(`one menu for the ${role}, the same on every page, without a reload`, async ({ page }) => {
    await open(page, role, '/patients');
    await expect(menu(page).getByRole('link')).toHaveText(MENUS[role]);
    await page.evaluate(() => {
      Object.assign(window, { kept: document.querySelector('nav') });
    });
    for (const label of MENUS[role]) {
      await menu(page).getByRole('link', { name: label, exact: true }).press('Enter');
      await expect(menu(page).locator('[aria-current=page]')).toHaveText(label);
      await expect(page.getByRole('navigation', { name: /main|docks/i })).toHaveCount(1);
      await expect(menu(page).getByRole('link')).toHaveText(MENUS[role]);
      await expect(page.getByText('Clinic OS')).toHaveCount(0);
      // The same menu on the same page load: nothing was loaded again or drawn anew.
      expect(
        await page.evaluate(
          () => (window as { kept?: Element }).kept === document.querySelector('nav'),
        ),
      ).toBe(true);
    }
  });
}

test('on a phone the chosen entry is in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'owner', '/overview');
  await expect(menu(page).getByRole('link', { name: 'Overview' })).toBeInViewport({ ratio: 1 });
});

test('the follow-ups that are due are a tab of the front desk', async ({ page }) => {
  const sent = await open(page, 'receptionist', '/reception-queue');
  await page.getByRole('tab', { name: '0 waiting' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: '2 follow-ups' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByText('Due today', { exact: true })).toBeVisible();
  await expect(page.getByText('2 days late')).toBeVisible();
  await page.getByRole('button', { name: 'Send reminder' }).last().click();
  // Without consent it may only be opened in WhatsApp and sent by hand.
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toContain('"mode":"wa_me"');
});

test('nothing moves when the device asks for less movement', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'owner', '/reception-queue');
  for (const label of ['Patients', 'Front desk']) {
    await menu(page).getByRole('link', { name: label }).click();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  }
});

test('a lab technician is blocked from non-lab pages and offered a link back to the lab (T-155)', async ({
  page,
}) => {
  await open(page, 'lab', '/consult');
  await expect(page.getByText('This page is for the doctor.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to the lab' })).toBeVisible();
  await open(page, 'lab', '/patients');
  await expect(page.getByText('This page is for the clinic team.')).toBeVisible();
  await open(page, 'lab', '/reception');
  await expect(page.getByText('This page is for the front desk.')).toBeVisible();
});
