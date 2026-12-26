import { expect, test, type Page } from './signed-in';

// T-156: paused/stopped clinic notice, due-notice banner outside /consult (never on /consult).

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const DOCKS = ['reception-queue', 'templates-formulary', 'ambient-scribe'];

async function mockClinic(
  page: Page,
  opts: {
    role: 'owner' | 'doctor';
    clinicAccess: Record<string, unknown>;
  },
) {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/docks') {
        return json({
          enabled: opts.clinicAccess.kind === 'blocked' ? [] : DOCKS,
          role: opts.role,
        });
      }
      if (pathname === '/api/me') {
        return json({
          ok: true,
          user: { id: 'u1', email: 'staff@example.test', full_name: 'Dr. Test' },
          memberships: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic', role: opts.role }],
          activeClinicId: CLINIC,
          activeRole: opts.role,
          clinicAccess: opts.clinicAccess,
        });
      }
      if (pathname === '/api/d/reception-queue/state') {
        return json({
          ok: true,
          front_desk: true,
          consultation: true,
          settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
          doctors: [],
          in_cabin: [],
          waiting: [],
          print_tray: [],
          stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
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
}

test('shows blocked screen when paused and keeps owner export link', async ({ page }) => {
  await mockClinic(page, {
    role: 'owner',
    clinicAccess: {
      kind: 'blocked',
      status: 'paused',
      reason: 'paused',
      ends_at: null,
      ends_on: null,
      days_left: 0,
      notice_sent_at: '2026-12-26T00:00:00.000Z',
      notice_note: 'Paused on request',
    },
  });

  await page.goto('/reception');
  await expect(page.getByRole('heading', { name: 'Clinic access paused' })).toBeVisible();
  await expect(page.getByText('Paused on request')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download all data' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('shows due-notice banner on /reception and hides it on /consult', async ({ page }) => {
  await mockClinic(page, {
    role: 'doctor',
    clinicAccess: {
      kind: 'due_notice',
      status: 'past_due',
      ends_at: '2027-01-02T18:29:59.999Z',
      ends_on: '2027-01-02',
      days_left: 7,
      notice_sent_at: '2026-12-26T00:00:00.000Z',
      notice_note: 'Please clear invoice #7',
    },
  });

  await page.goto('/reception');
  await expect(page.getByText('Payment due:')).toBeVisible();
  await expect(page.getByText(/Access stops in 7 days/)).toBeVisible();

  await page.goto('/consult');
  await expect(page.getByText('Payment due:')).toHaveCount(0);
});
