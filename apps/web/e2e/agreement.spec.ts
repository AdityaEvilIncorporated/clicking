import type { AgreementTextPart } from '@clinic-os/ui';
import { expect, test, type Page } from './signed-in';

/* T-182: the clinic's owner reads the price and terms, agrees, and then sees the bill. */

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const part = (title: string, words: string): AgreementTextPart => ({
  title,
  blocks: [{ p: words }],
});
const DOC = {
  version: 'test-v1',
  title: 'Agreement between Test Clinic and AnAtom Labs for Soma',
  first: [
    {
      title: 'What you pay',
      blocks: [
        {
          rows: [
            ['Each month', '₹15,000'],
            ['Setup, once', '₹5,000'],
          ],
        },
      ],
    },
    part('Know this before you agree', 'No lawyer has reviewed this agreement.'),
  ],
  terms: [part('1. Who this is between', 'AnAtom Labs and Test Clinic.')],
  statement: 'I have read this agreement. I agree to it for Test Clinic.',
  voice: 'I also allow voice features to use Google outside India.',
};
const AGREED = {
  id: 'agreement-1',
  document: DOC,
  sha256: 'a'.repeat(64),
  email: 'owner@example.test',
  full_name: 'Dr Test Owner',
  clinic_address: 'Test Road 2, Testpur',
  voice_outside_india: false,
  agreed_at: '2027-01-02T08:30:00Z',
  copy_emailed_at: null,
};

async function stand(
  page: Page,
  opts: {
    first: boolean;
    role?: 'owner' | 'receptionist';
    asked?: boolean;
    changedOnce?: boolean;
    unpaid?: boolean;
  },
) {
  const { first, role = 'owner' } = opts;
  const state = { asked: opts.asked ?? true, changed: opts.changedOnce ?? false };
  /** The server's word on the first payment (T-188). */
  const bill = { waiting: opts.unpaid ?? false, started: false };
  const sent: unknown[] = [];
  await page.route('https://pay.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Payment page</h1>' }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const post = route.request().method() === 'POST';
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      const unpaid = !state.asked && bill.waiting;
      const stopped = (first && state.asked) || unpaid;
      if (pathname === '/api/docks') {
        return json({ enabled: stopped ? [] : ['reception-queue'], role, front_desk: true });
      }
      if (pathname === '/api/me') {
        return json({
          ok: true,
          user: { id: 'u1', email: 'owner@example.test', full_name: 'Dr Test Owner' },
          memberships: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic', role }],
          activeClinicId: CLINIC,
          activeRole: role,
          clinicAccess: {
            kind: stopped ? 'blocked' : 'ok',
            status: 'active',
            ...(stopped ? { reason: unpaid ? 'payment' : 'agreement' } : {}),
            ends_at: null,
            ends_on: null,
            days_left: null,
            notice_sent_at: null,
            notice_note: null,
          },
          ...(state.asked && role === 'owner' ? { agreementAsked: true } : {}),
        });
      }
      if (pathname === '/api/agreement' && post) {
        sent.push(JSON.parse(route.request().postData() ?? 'null'));
        if (state.changed) {
          state.changed = false;
          return json(
            { ok: false, code: 'AGREEMENT_CHANGED', error: 'The agreement has changed.' },
            409,
          );
        }
        state.asked = false;
        return json({ ok: true, agreed: AGREED, mail: 'sent', pay_first: bill.waiting }, 201);
      }
      if (pathname === '/api/agreement') {
        return json({
          ok: true,
          open: state.asked
            ? {
                request_id: 'request-1',
                must_agree_first: first,
                document: DOC,
                sha256: 'a'.repeat(64),
                clinic_address: 'Test Road 2\nTestpur',
              }
            : null,
          agreed: state.asked ? null : AGREED,
          me: { full_name: 'Dr Test Owner', email: 'owner@example.test' },
        });
      }
      if (pathname === '/api/owner/pay' && post) {
        bill.started = true;
        return json({ ok: true, url: 'https://pay.example.test/1' });
      }
      if (pathname === '/api/owner/pay') {
        return json({
          ok: true,
          ...bill,
          practice: false,
          due: { amount_paise: 2000000, due_on: '2027-01-05', late: false },
          last_paid: null,
        });
      }
      if (pathname === '/api/consult/queue') {
        return json({ ok: true, in_cabin: [], waiting: [], done: [] });
      }
      if (pathname === '/api/patients') return json({ ok: true, patients: [] });
      if (pathname === '/api/realtime/stream') return route.abort();
      return json({ ok: true });
    },
  );
  return Object.assign(sent, { bill });
}

test('a clinic with nothing to pay first opens after its owner agrees', async ({ page }) => {
  const sent = await stand(page, { first: true });
  await page.goto('/patients');
  await expect(page.getByRole('heading', { name: DOC.title })).toBeVisible();
  await expect(page.getByText('₹15,000')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not now' })).toHaveCount(0);

  // Both boxes start empty, and agreeing needs the first one.
  const agree = page.getByLabel(DOC.statement);
  const voice = page.getByLabel(DOC.voice);
  await expect(agree).not.toBeChecked();
  await expect(voice).not.toBeChecked();
  await page.getByRole('button', { name: 'I agree' }).click();
  await expect(page.getByText('Tick this box to agree.')).toBeVisible();
  expect(sent).toHaveLength(0);

  await agree.check();
  await page.getByRole('button', { name: 'I agree' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you. You have agreed.' })).toBeVisible();
  await expect(page.getByText('A copy is on its way to owner@example.test.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay ₹20,000' })).toBeVisible();
  expect([...sent]).toEqual([
    {
      request_id: 'request-1',
      sha256: 'a'.repeat(64),
      full_name: 'Dr Test Owner',
      clinic_address: 'Test Road 2, Testpur',
      agree: true,
      voice_outside_india: false,
    },
  ]);

  await page.getByRole('button', { name: 'Continue to Soma' }).click();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(page.getByText('Your agreement with AnAtom is ready.')).toHaveCount(0);
});

test('a new clinic stays closed until the payment is in, also after coming back without paying', async ({
  page,
}) => {
  await page.clock.install();
  const { bill } = await stand(page, { first: true, unpaid: true });
  await page.goto('/patients');
  await page.getByLabel(DOC.statement).check();
  await page.getByRole('button', { name: 'I agree' }).click();
  await expect(page.getByText('Soma opens when it is in.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to Soma' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue to payment' }).click();

  const closed = page.getByRole('heading', { name: 'Pay to open Test Clinic' });
  await expect(closed).toBeVisible();
  await expect(page.getByText('Your payment has not come in yet.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pay ₹20,000' }).click();
  await expect(page.getByRole('heading', { name: 'Payment page' })).toBeVisible();

  // Back from the payment page without paying, loaded again, and by typing other pages.
  for (const path of ['/docks', '/patients', '/consult', '/settings', '/my-clinics']) {
    await page.goto(path);
    await expect(closed).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
  }
  await expect(page.getByText('Your payment has not come in yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  // The server has the payment: it opens by itself.
  bill.waiting = false;
  await page.clock.runFor(11_000);
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(closed).toHaveCount(0);
});

test('staff of a clinic that has not paid wait, without seeing the bill', async ({ page }) => {
  await stand(page, { first: true, role: 'receptionist', asked: false, unpaid: true });
  await page.goto('/reception');
  await expect(page.getByText('AnAtom has to receive the clinic’s first payment.')).toBeVisible();
  await expect(page.getByText('₹')).toHaveCount(0);
});

test('staff of a new clinic wait, without seeing the price', async ({ page }) => {
  await stand(page, { first: true, role: 'receptionist' });
  await page.goto('/reception');
  await expect(page.getByRole('heading', { name: 'Your clinic opens soon' })).toBeVisible();
  await expect(page.getByText('₹')).toHaveCount(0);
});

test('a clinic that works already can read later, and is never stopped', async ({ page }) => {
  await stand(page, { first: false });
  await page.goto('/patients');
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText('Your agreement with AnAtom is ready.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Your agreement with AnAtom is ready.')).toBeVisible();
  await page.getByRole('button', { name: 'Read and agree' }).click();
  await expect(page.getByRole('heading', { name: DOC.title })).toBeVisible();
});

test('the consultation never shows the agreement', async ({ page }) => {
  await stand(page, { first: false });
  await page.goto('/consult');
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(page.getByText(/agreement/i)).toHaveCount(0);
});

test('words that changed meanwhile are read again before agreeing', async ({ page }) => {
  await stand(page, { first: true, changedOnce: true });
  await page.goto('/patients');
  await page.getByLabel(DOC.statement).check();
  await page.getByRole('button', { name: 'I agree' }).click();
  await expect(page.getByText('The agreement has changed.')).toBeVisible();
  await expect(page.getByRole('heading', { name: DOC.title })).toBeVisible();
});

test('the owner opens the agreed copy again, and fits on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await stand(page, { first: false, asked: false });
  await page.goto('/agreement');
  await expect(page.getByRole('heading', { name: 'Your agreement with AnAtom' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(wide).toBe(false);
});
