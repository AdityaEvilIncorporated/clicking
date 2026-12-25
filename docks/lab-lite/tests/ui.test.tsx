import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import type { LabOrderDetail, LabPermissions } from '../api/schemas';
import { ui } from '../ui';
import { OrderPanel } from '../ui/OrderPanel';

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const STAFF: LabPermissions = {
  order: false,
  edit_tests: false,
  record: true,
  cancel: true,
  share: true,
  see_results: true,
};
const DESK: LabPermissions = { ...STAFF, record: false, cancel: false, see_results: false };
const AT = '2026-12-24T05:00:00.000Z';

const order = (over: Partial<LabOrderDetail> = {}): LabOrderDetail => ({
  id: 'o1',
  order_number: 7,
  patient_id: 'p1',
  patient_name: 'Test Asha',
  patient_age: 40,
  patient_sex: 'female',
  encounter_id: 'e1',
  fulfillment: 'in_clinic',
  status: 'ordered',
  test_names: ['Sample test A'],
  ordered_at: AT,
  result_version: 0,
  shared_version: null,
  collected_at: null,
  reviewed_at: null,
  shared_at: null,
  cancel_reason: null,
  whatsapp_consent: true,
  items: [
    {
      id: 'i1',
      test_name: 'Sample test A',
      sample_type: 'Blood',
      unit: 'units',
      reference_range: '1 to 5',
      price_paise: 0,
    },
  ],
  results: [],
  ...over,
});
const withResult = (value: string, abnormal: boolean, over: Partial<LabOrderDetail> = {}) =>
  order({
    status: 'resulted',
    result_version: 1,
    results: [
      { version: 1, entered_at: AT, values: [{ item_id: 'i1', value, abnormal }], file: null },
    ],
    ...over,
  });
const panel = (o: LabOrderDetail, can = STAFF) =>
  html(<OrderPanel order={o} can={can} onSaved={() => undefined} onRefused={() => undefined} />);

describe('lab-lite ui', () => {
  it('locks the page without the dock and loads it with the dock', async () => {
    const page = (enabled: string[]) =>
      html(
        <DockProvider docks={[ui]} enabled={enabled}>
          <DockRoute path="/lab-lite" />
        </DockProvider>,
      );
    const off = await page([]);
    expect(off).toContain('Lab is not active');
    expect(off).not.toContain('data-dock-page');
    expect(await page(['lab-lite'])).toContain('data-dock-page="lab-lite"');
  });

  it('fills the patient slot only for the patient the page passes', async () => {
    const slot = (enabled: string[], props: Record<string, unknown>) =>
      html(
        <DockProvider docks={[ui]} enabled={enabled}>
          <DockSlot name="patient.profile.tab" props={props} />
        </DockProvider>,
      );
    const patientId = '11111111-1111-4111-8111-111111111111';
    expect(await slot(['lab-lite'], { patientId })).toContain('data-lab-patient-slot');
    expect(await slot(['lab-lite'], {})).not.toContain('data-lab-patient-slot');
    expect(await slot([], { patientId })).not.toContain('data-lab-patient-slot');
  });

  it('shows one step at a time', async () => {
    const ordered = await panel(order());
    expect(ordered).toContain('Mark sample collected');
    expect(ordered).not.toContain('Save result');
    const collected = await panel(order({ status: 'collected' }));
    expect(collected).toContain('Save result');
    expect(collected).toContain('Reference: 1 to 5');
    expect(collected).not.toContain('Mark sample collected');
    const done = await panel(withResult('3', false));
    expect(done).toContain('Tell patient on WhatsApp');
    expect(done).toContain('Correct result');
    expect(done).not.toContain('Cancel order');
  });

  it('never judges a value: only the staff mark changes what is shown', async () => {
    // 3 is inside "1 to 5" and 900 is far outside; the page must differ only in the number.
    const inside = await panel(withResult('3', false));
    const outside = await panel(withResult('900', false));
    expect(outside.replace('900', '3')).toBe(inside);
    expect(outside).not.toContain('abnormal');
    expect(await panel(withResult('3', true))).toContain('Marked abnormal by staff');
  });

  it('gives the front desk status and sharing only', async () => {
    const out = await panel(withResult('3', false, { results: [] }), DESK);
    expect(out).toContain('Tell patient on WhatsApp');
    expect(out).not.toContain('Correct result');
    expect(await panel(order(), DESK)).not.toContain('Mark sample collected');
    expect(await panel(order({ status: 'collected' }), DESK)).not.toContain('Save result');
  });

  it('blocks sharing without consent and says why', async () => {
    const out = await panel(withResult('3', false, { whatsapp_consent: false }));
    expect(out).toContain('The patient has not agreed to WhatsApp messages.');
    expect(out).toMatch(/disabled=""[^>]*>Tell patient on WhatsApp/);
  });

  it('shows in words how far an automatic message got, and still offers sending by hand', async () => {
    const shared = { status: 'shared' as const, result_version: 1, shared_version: 1 };
    const failed = await panel(
      withResult('4', false, { ...shared, delivery: { state: 'failed', reason: 'limit_reached' } }),
    );
    expect(failed).toContain('WhatsApp: Not sent: this month’s message limit is reached');
    expect(failed).toContain('Send by hand');
    expect(await panel(withResult('4', false, shared))).not.toContain('Send by hand');
  });

  it('says when a shared result was corrected afterwards', async () => {
    const out = await panel(
      withResult('4', false, { status: 'shared', result_version: 2, shared_version: 1 }),
    );
    expect(out).toContain('The result was corrected after the patient was told.');
  });

  it('shows outside lab actions without sample collection', async () => {
    const docCan: LabPermissions = { ...STAFF, order: true, edit_tests: true };
    const ordered = await panel(order({ fulfillment: 'outside' }), docCan);
    expect(ordered).toContain('Outside lab');
    expect(ordered).toContain('Mark done (paper seen)');
    expect(ordered).toContain('Attach outside report');
    expect(ordered).not.toContain('Mark sample collected');

    const nurseOrdered = await panel(order({ fulfillment: 'outside' }), STAFF);
    expect(nurseOrdered).not.toContain('Mark done (paper seen)');
    expect(nurseOrdered).toContain('Attach outside report');

    const reviewed = await panel(
      order({ fulfillment: 'outside', status: 'reviewed', reviewed_at: AT }),
      docCan,
    );
    expect(reviewed).toContain('Outside report reviewed on paper');
    expect(reviewed).toContain('Attach report file');
  });
});
