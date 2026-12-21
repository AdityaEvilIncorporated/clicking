import { expect, test } from '@playwright/test';

const isPageChunk = (url: string) => url.includes('FeeTallyPage');

test.describe('Fee Tally & Day Close (a6 / fee-tally)', () => {
  test('fee-tally route is locked and chunk not downloaded when dock is off', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => requested.push(r.url()));
    await page.goto('/fee-tally');
    await expect(page.getByRole('heading', { name: 'Fee Tally is not active' })).toBeVisible();
    expect(requested.filter(isPageChunk)).toEqual([]);
  });

  test('check-in with fee -> /fee-tally unpaid settlement -> day close total with zero external fonts', async ({
    page,
  }) => {
    const externalFonts: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalFonts.push(url);
      }
    });

    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const encPaid = '00000000-0000-4000-8000-00000000e101';
    const encDue = '00000000-0000-4000-8000-00000000e102';

    const state = {
      entries: [] as Array<{
        entry_id: string;
        encounter_id: string;
        patient_id: string;
        patient_name: string;
        patient_phone: string;
        token_number: number;
        fee_status: 'cash' | 'upi';
        amount_paise: number;
        upi_reference: string | null;
        receipt_number: string | null;
        note: string | null;
        recorded_at: string;
        closed_at: string | null;
      }>,
      unpaid: [
        {
          encounter_id: encDue,
          patient_id: '00000000-0000-4000-8000-00000000p102',
          patient_name: 'Test Sunita Kulkarni',
          patient_phone: '+919820144120',
          token_number: 15,
          encounter_status: 'waiting',
          expected_amount_paise: 50_000,
          note: null,
          created_at: new Date().toISOString(),
        },
      ],
      closedAt: null as string | null,
    };

    // Mock reception-queue endpoints so check-in -> fee-tally flow runs cleanly in one browser flow.
    await page.route('**/api/d/reception-queue/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace('/api/d/reception-queue', '');
      if (path === '/stream') {
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: connected\ndata: {"type":"connected","version":0}\n\n',
        });
      }
      if (path === '/state') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            settings: {
              default_fee_inr: 500,
              token_prefix: 'A',
              consent_notice_version: '2026-12-v1',
              require_ambient_consent: true,
            },
            doctors: [
              { id: '00000000-0000-4000-8000-00000000d001', full_name: 'Dr Ananya Rao' },
            ],
            in_cabin: [],
            waiting: [],
            print_tray: [],
            stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
          }),
        });
      }
      if (path === '/patients/search') {
        const q = url.searchParams.get('q') ?? '';
        const patients = q.includes('98201')
          ? [
              {
                id: '00000000-0000-4000-8000-00000000p101',
                phone: '+919820144120',
                full_name: 'Test Ramesh Kulkarni',
                age_years: 62,
                sex: 'male',
                allergies: [],
                ambient_consent_granted: true,
                whatsapp_consent_granted: true,
                consent_language: 'en',
              },
            ]
          : [];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ patients }),
        });
      }
      if (path === '/check-in' && route.request().method() === 'POST') {
        const payload = JSON.parse(route.request().postData() ?? '{}') as {
          new_patient?: { full_name?: string; phone?: string };
          fee_status?: 'cash' | 'upi' | 'due';
          fee_amount_paise?: number;
        };
        if (payload.fee_status === 'upi' || payload.fee_status === 'cash') {
          state.entries.unshift({
            entry_id: '00000000-0000-4000-8000-00000000f101',
            encounter_id: encPaid,
            patient_id: '00000000-0000-4000-8000-00000000p101',
            patient_name: payload.new_patient?.full_name ?? 'Test Ramesh Kulkarni',
            patient_phone: payload.new_patient?.phone ?? '+919820144120',
            token_number: 14,
            fee_status: payload.fee_status,
            amount_paise: payload.fee_amount_paise ?? 50_000,
            upi_reference: null,
            receipt_number: `FT-${today.replaceAll('-', '')}-E101`,
            note: null,
            recorded_at: new Date().toISOString(),
            closed_at: null,
          });
        }
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            encounter_id: encPaid,
            patient_id: '00000000-0000-4000-8000-00000000p101',
            token_number: 14,
            queue_position: 1,
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.route('**/api/d/fee-tally/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace('/api/d/fee-tally', '');
      const method = route.request().method();

      if (path === '/summary' && method === 'GET') {
        const cashEntries = state.entries.filter((e) => e.fee_status === 'cash');
        const upiEntries = state.entries.filter((e) => e.fee_status === 'upi');
        const cashPaise = cashEntries.reduce((s, e) => s + e.amount_paise, 0);
        const upiPaise = upiEntries.reduce((s, e) => s + e.amount_paise, 0);
        const pendingPaise = state.unpaid.reduce((s, u) => s + u.expected_amount_paise, 0);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            date: today,
            default_fee_paise: 50_000,
            totals: {
              total_paise: cashPaise + upiPaise,
              cash_paise: cashPaise,
              upi_paise: upiPaise,
              pending_paise: pendingPaise,
              paid_count: state.entries.length,
              cash_count: cashEntries.length,
              upi_count: upiEntries.length,
              unpaid_count: state.unpaid.length,
            },
            entries: state.entries,
            unpaid: state.unpaid,
            day_closed: Boolean(state.closedAt),
            closed_at: state.closedAt,
          }),
        });
      }

      if (path === '/entries' && method === 'POST') {
        const payload = JSON.parse(route.request().postData() ?? '{}') as {
          encounter_id: string;
          fee_status: 'cash' | 'upi';
          amount_paise: number;
          upi_reference?: string;
        };
        const dueIdx = state.unpaid.findIndex((u) => u.encounter_id === payload.encounter_id);
        const visit = dueIdx >= 0 ? state.unpaid.splice(dueIdx, 1)[0] : null;
        if (visit) {
          state.entries.unshift({
            entry_id: '00000000-0000-4000-8000-00000000f102',
            encounter_id: visit.encounter_id,
            patient_id: visit.patient_id,
            patient_name: visit.patient_name,
            patient_phone: visit.patient_phone,
            token_number: visit.token_number,
            fee_status: payload.fee_status,
            amount_paise: payload.amount_paise,
            upi_reference: payload.upi_reference ?? null,
            receipt_number: `FT-${today.replaceAll('-', '')}-E102`,
            note: null,
            recorded_at: new Date().toISOString(),
            closed_at: null,
          });
        }
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
      }

      if (path === '/day-close' && method === 'POST') {
        state.closedAt = new Date().toISOString();
        state.entries = state.entries.map((e) => ({ ...e, closed_at: state.closedAt }));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, date: today, closed_at: state.closedAt }),
        });
      }

      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    // 1. Walk-in check-in on reception-queue with UPI fee ₹500.
    await page.goto('/reception-queue?docks=reception-queue,fee-tally');
    await expect(page.locator('[data-dock-page="reception-queue"]')).toBeVisible();
    await page.getByLabel('Phone or Name').fill('9820144120');
    await page.getByRole('button', { name: 'Test 62M' }).click();
    await page.getByRole('button', { name: 'UPI' }).click();
    const checkInDone = page.waitForResponse(
      (r) => r.url().includes('/api/d/reception-queue/check-in') && r.status() === 201,
    );
    await page.getByRole('button', { name: /Issue Token/i }).click();
    await checkInDone;

    // 2. Navigate to /fee-tally day close and verify UPI ₹500 + Unpaid ₹500.
    await page.goto('/fee-tally?docks=reception-queue,fee-tally');
    await expect(page.getByRole('heading', { name: 'Billing & Day Close' })).toBeVisible();
    await expect(page.getByTestId('upi-total')).toHaveText('₹500');
    await expect(page.getByTestId('pending-total')).toHaveText('₹500');
    await expect(page.getByText('Test Sunita Kulkarni')).toBeVisible();

    // 3. Collect Cash ₹700 for the unpaid visit and close the day.
    const unpaidRow = page.getByTestId(`unpaid-row-${encDue}`);
    await unpaidRow.getByLabel('Fee amount for Test Sunita Kulkarni').fill('700');
    await unpaidRow.getByRole('button', { name: 'Cash' }).click();

    await expect(page.getByTestId('cash-total')).toHaveText('₹700');
    await expect(page.getByTestId('upi-total')).toHaveText('₹500');
    await expect(page.getByTestId('total-collected')).toHaveText('₹1,200');
    await expect(page.getByTestId('pending-total')).toHaveText('₹0');

    await page.getByRole('button', { name: 'Close Day' }).click();
    await expect(page.getByRole('button', { name: 'Day Closed' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Print Summary' })).toBeVisible();

    expect(externalFonts).toEqual([]);
  });
});
