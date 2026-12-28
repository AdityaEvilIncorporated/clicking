import { expect, test } from '@playwright/test';

test('Support & enquiries inbox lists submissions and saves status + internal note', async ({
  page,
}) => {
  const items: Array<{
    id: string;
    kind: string;
    status: string;
    clinic_id: string | null;
    user_id: string | null;
    reporter_role: string | null;
    reporter_name: string;
    reporter_email: string | null;
    contact_number: string | null;
    clinic_name: string | null;
    category: string;
    page_path: string | null;
    subject: string;
    message: string;
    admin_note: string | null;
    resolved_by: string | null;
    resolved_at: string | null;
    created_at: string;
    updated_at: string;
  }> = [
    {
      id: '00000000-0000-4000-8000-000000000101',
      kind: 'contact',
      status: 'open',
      clinic_id: null,
      user_id: null,
      reporter_role: null,
      reporter_name: 'Dr. Test Visitor',
      reporter_email: 'visitor@example.test',
      contact_number: '+919000000001',
      clinic_name: 'Sample Care Clinic',
      category: 'demo',
      page_path: null,
      subject: 'Demo request',
      message: 'Please schedule a quick demo.',
      admin_note: null,
      resolved_by: null,
      resolved_at: null,
      created_at: '2026-12-29T04:00:00Z',
      updated_at: '2026-12-29T04:00:00Z',
    },
    {
      id: '00000000-0000-4000-8000-000000000102',
      kind: 'problem',
      status: 'open',
      clinic_id: '00000000-0000-4000-8000-0000000000a1',
      user_id: '00000000-0000-4000-8000-0000000000u1',
      reporter_role: 'receptionist',
      reporter_name: 'Test Desk',
      reporter_email: 'desk@example.test',
      contact_number: null,
      clinic_name: 'Arogya Test Clinic',
      category: 'billing_print',
      page_path: '/reception',
      subject: 'Bill margin issue',
      message: 'Right margin looks narrow on A5.',
      admin_note: null,
      resolved_by: null,
      resolved_at: null,
      created_at: '2026-12-29T05:00:00Z',
      updated_at: '2026-12-29T05:00:00Z',
    },
  ];
  let patchBody: Record<string, unknown> | null = null;

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/admin/whoami') {
      return route.fulfill({ json: { ok: true, userId: 'admin-1', twoFactor: true } });
    }
    if (path === '/api/admin/access') {
      return route.fulfill({ json: { ok: true, user_id: 'admin-1', level: 'super_admin' } });
    }
    if (path === '/api/admin/overview') {
      return route.fulfill({
        json: {
          ok: true,
          kpis: {
            total_clinics: 1,
            active_clinics: 1,
            mrr_paise: 249900,
            pending_requests: 0,
            open_support: items.filter((i) => i.status === 'open' || i.status === 'in_progress')
              .length,
            monthly_cogs_paise: 1000,
            cogs_guardrail_paise: 100000,
            scribe_live_clinics: 1,
            eval_runs_count: 1,
          },
          pending_requests: [],
          quota_alerts: [],
          plans: [],
        },
      });
    }
    if (path === '/api/admin/support' && method === 'GET') {
      return route.fulfill({
        json: {
          ok: true,
          items,
          counts: {
            open_total: items.filter((i) => i.status === 'open' || i.status === 'in_progress')
              .length,
            open_contact: items.filter(
              (i) => i.kind === 'contact' && (i.status === 'open' || i.status === 'in_progress'),
            ).length,
            open_problem: items.filter(
              (i) => i.kind === 'problem' && (i.status === 'open' || i.status === 'in_progress'),
            ).length,
          },
        },
      });
    }
    if (path.startsWith('/api/admin/support/') && method === 'PATCH') {
      patchBody = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      const id = path.split('/').pop();
      const target = items.find((i) => i.id === id);
      if (target) {
        target.status = String(patchBody.status ?? target.status);
        target.admin_note = (patchBody.admin_note as string | null) ?? null;
      }
      return route.fulfill({ json: { ok: true, item: target } });
    }
    return route.fulfill({ status: 404, json: { ok: false } });
  });

  await page.goto('/support');
  await expect(page.getByRole('heading', { name: 'Support & enquiries' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Demo request' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bill margin issue/ })).toBeVisible();

  const panel = page.getByRole('region', { name: 'Support item' });
  await panel.getByLabel('Status').selectOption('resolved');
  await panel.getByLabel('Internal note').fill('Called back and scheduled demo');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  expect(patchBody).toMatchObject({
    status: 'resolved',
    admin_note: 'Called back and scheduled demo',
  });
});
