import { expect, test } from '@playwright/test';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';

test.describe('Owner Overview a9 & Docks / My Plan a10 (T-041)', () => {
  test('renders 7-day overview KPIs + digest toggle and docks store tabs + request drawer', async ({
    page,
  }, testInfo) => {
    const externalCdnRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalCdnRequests.push(url);
      }
    });

    let digestEnabled = false;
    const requestsList: {
      id: string;
      dock_id: string;
      dock_name: string;
      note: string | null;
      status: 'open' | 'approved' | 'declined';
      created_at: string;
      resolved_at: string | null;
    }[] = [
      {
        id: '00000000-0000-4000-8000-0000000000q1',
        dock_id: 'lab-lite',
        dock_name: 'Lab lite',
        note: 'Need CBC barcode print',
        status: 'open',
        created_at: '2026-12-14T10:00:00.000Z',
        resolved_at: null,
      },
    ];

    const docksCatalog = [
      {
        id: 'ambient-scribe',
        name: 'Ambient AI Scribe',
        tier: 'mvp',
        description: 'Hinglish consultation capture with 5-minute audio auto-wipe.',
        status: 'active',
        source: 'plan',
        trial_days_left: null,
        expires_at: null,
        has_open_request: false,
      },
      {
        id: 'mini-pharmacy',
        name: 'Mini Pharmacy',
        tier: 'v2',
        description: 'Live e-Rx dispense queue, FEFO batch pick, and Schedule H1 log.',
        status: 'trial',
        source: 'trial',
        trial_days_left: 7,
        expires_at: '2026-12-28T00:00:00.000Z',
        has_open_request: false,
      },
      {
        id: 'tv-board',
        name: 'Waiting Room TV Board',
        tier: 'v1',
        description: 'Frameless 16:9 token display for your clinic waiting area.',
        status: 'locked',
        source: null,
        trial_days_left: null,
        expires_at: null,
        has_open_request: false,
      },
    ];

    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path === '/api/me') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            user: {
              id: '00000000-0000-4000-8000-0000000001a1',
              email: 'owner.a@example.test',
              full_name: 'Dr. Test Owner',
              is_super_admin: false,
              two_factor_enabled: false,
            },
            memberships: [
              {
                clinic_id: CLINIC_ID,
                clinic_name: 'Test Clinic Alpha',
                clinic_slug: 'test-clinic-alpha',
                city: 'Bengaluru',
                role: 'owner',
              },
            ],
            activeClinicId: CLINIC_ID,
            activeRole: 'owner',
          }),
        });
        return;
      }

      if (path === '/api/owner/overview' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            role: 'owner',
            clinic: {
              id: CLINIC_ID,
              name: 'Test Clinic Alpha',
              city: 'Bengaluru',
              state: 'Karnataka',
            },
            patients_seen: 312,
            patients_seen_delta_pct: 12,
            total_collections_paise: 18420000,
            upi_pct: 76,
            cash_pct: 24,
            fee_tally_available: true,
            avg_wait_minutes: 11,
            scribe_consults: 262,
            scribe_adoption_pct: 84,
            daily_volume: [
              { date: '2026-12-15', day_label: 'Mon', count: 42 },
              { date: '2026-12-16', day_label: 'Tue', count: 51 },
              { date: '2026-12-17', day_label: 'Wed', count: 38 },
              { date: '2026-12-18', day_label: 'Thu', count: 47 },
              { date: '2026-12-19', day_label: 'Fri', count: 54 },
              { date: '2026-12-20', day_label: 'Sat', count: 58 },
              { date: '2026-12-21', day_label: 'Sun', count: 22 },
            ],
            top_diagnoses: [
              { text: 'Acute Viral Fever', count: 94, pct: 30 },
              { text: 'Upper Respiratory Infection', count: 68, pct: 22 },
              { text: 'Hypertension Follow-Up', count: 49, pct: 16 },
              { text: 'Acute Gastritis / GERD', count: 37, pct: 12 },
            ],
            digest_enabled: digestEnabled,
          }),
        });
        return;
      }

      if (path === '/api/owner/digest' && method === 'PATCH') {
        const body = route.request().postDataJSON() as { enabled: boolean };
        digestEnabled = Boolean(body.enabled);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, digest_enabled: digestEnabled }),
        });
        return;
      }

      if (path === '/api/owner/docks-plan' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            role: 'owner',
            period_start: '2026-12-01',
            clinic: {
              id: CLINIC_ID,
              name: 'Test Clinic Alpha',
              city: 'Bengaluru',
              state: 'Karnataka',
            },
            subscription: {
              id: '00000000-0000-4000-8000-0000000000s1',
              status: 'active',
              starts_at: '2026-12-01T00:00:00.000Z',
              ends_at: '2027-01-19T00:00:00.000Z',
              plan: {
                name: 'Growth Clinic',
                billing_period: 'monthly',
                period_price_paise: 249900,
                monthly_price_paise: 249900,
                gst: 'none',
                renews_on: null,
              },
            },
            meters: [
              {
                dock_id: 'ambient-scribe',
                dock_name: 'Ambient scribe',
                meter_key: 'consults',
                used: 240,
                limit: 600,
              },
              {
                dock_id: 'whatsapp-delivery',
                dock_name: 'WhatsApp delivery',
                meter_key: 'messages',
                used: 820,
                limit: 1000,
              },
            ],
            docks: docksCatalog,
            requests: requestsList,
          }),
        });
        return;
      }

      if (path === '/api/owner/autopay') {
        await route.fulfill({
          json: { ok: true, current: null, waiting: null, stopped_by: null, charges: [] },
        });
        return;
      }

      if (path === '/api/owner/dock-requests' && method === 'POST') {
        const body = route.request().postDataJSON() as { dock_id: string; note?: string | null };
        const dock = docksCatalog.find((d) => d.id === body.dock_id);
        if (dock) dock.has_open_request = true;
        const created = {
          id: '00000000-0000-4000-8000-0000000000q2',
          dock_id: body.dock_id,
          dock_name: dock?.name ?? body.dock_id,
          note: body.note ?? null,
          status: 'open' as const,
          created_at: '2026-12-21T10:00:00.000Z',
          resolved_at: null,
        };
        requestsList.unshift(created);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, request: created }),
        });
        return;
      }

      await route.continue();
    });

    // 1. /overview (Stitch a9)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/overview');
    await expect(page.getByRole('heading', { name: 'Last 7 days' })).toBeVisible();
    await expect(page.getByText('312', { exact: true })).toBeVisible();
    await expect(page.getByText('₹1,84,200', { exact: true })).toBeVisible();
    await expect(page.getByText('76%', { exact: true })).toBeVisible();
    await expect(page.getByText('24%', { exact: true })).toBeVisible();
    await expect(page.getByText('11 min', { exact: true })).toBeVisible();
    await expect(page.getByText('84%', { exact: true })).toBeVisible();
    await expect(page.getByText('Acute Viral Fever')).toBeVisible();

    const digest = page.getByRole('switch', { name: 'Nightly summary on WhatsApp at 9' });
    await expect(digest).not.toBeChecked();
    await digest.click();
    await expect(digest).toBeChecked();
    await expect(page.getByText('Nightly summary is on.')).toBeVisible();
    expect(digestEnabled).toBe(true);

    await page.screenshot({ path: testInfo.outputPath('a9-owner-overview.png') });

    // Navigate via Owner Rail to /docks (Stitch a10)
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Features and plan' })
      .click();
    await expect(page.getByText('Growth Clinic, ₹2,499 a month')).toBeVisible();
    await expect(page.getByText('240 of 600 used')).toBeVisible();
    await expect(page.getByText('820 of 1,000 used')).toBeVisible();
    await expect(page.getByText('Trial, 7 days left')).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath('a10-docks-plan.png') });

    // Open slide-over drawer from locked card & submit request
    await page.getByRole('button', { name: 'Ask for Waiting Room TV Board' }).click();
    await expect(
      page.getByRole('heading', { name: 'Ask for Waiting Room TV Board' }),
    ).toBeVisible();
    await page
      .getByPlaceholder('Tell us how your clinic plans to use this...')
      .fill('Need lobby token board for 2 doctors');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByText('Feature request sent')).toBeVisible();
    const requests = page.getByRole('table', { name: 'Your requests' });
    await expect(requests.getByText('Waiting Room TV Board')).toBeVisible();
    await expect(page.getByText(/Need lobby token board for 2 doctors/)).toBeVisible();

    expect(externalCdnRequests).toEqual([]);
  });
});
