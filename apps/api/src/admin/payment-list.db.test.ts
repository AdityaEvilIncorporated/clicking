import { withUser } from '@clinic-os/db/client';
import { istToday } from '@clinic-os/db/deals';
import { buildWorld, makeClinic, openStack, type World } from '@clinic-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../autopay-job';
import { paymentList } from './payment-list';

/* T-189: every payment in one list, and only money in the ledger counts as paid. */

const s = openStack();
const db = s.orm('controlApp');
const today = istToday();
let w: World;
beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

describe('every payment', () => {
  it('says for each one whether the money is there', async () => {
    const c = await makeClinic(s, 'List', 870);
    await s.control`DELETE FROM clinic_deals WHERE clinic_id = ${c.clinicId} AND version > 1`;
    await s.control`UPDATE clinic_deals SET amount_paise = 500000, billing_period = 'monthly',
        starts_on = ${addDays(today, -1)}, created_at = now() - interval '3 days', effective_from = now() - interval '3 days',
        renews_on = NULL, trial_ends_on = NULL, setup_fee_paise = 0, discount_paise = 0,
        discount_ends_on = NULL
      WHERE clinic_id = ${c.clinicId}`;
    const mine = async () => {
      const list = await withUser(db, { userId: w.superAdminId }, (tx) => paymentList(tx));
      return { ...list, payments: list.payments.filter((p) => p.clinic_id === c.clinicId) };
    };
    const before = await mine();
    const known = new Set(before.payments.map((p) => p.id));
    const added = async () => (await mine()).payments.filter((p) => !known.has(p.id));
    const late = async () => (await mine()).payments.find((p) => p.status === 'late');

    // They opened the payment page twice: gave up once, and the second is still open.
    await s.control`UPDATE clinic_online_payments SET status = 'closed'
      WHERE clinic_id = ${c.clinicId} AND status = 'open'`;
    const attempt = async (status: string) =>
      (
        await s.control<{ id: string }[]>`
          INSERT INTO clinic_online_payments (clinic_id, provider, live, amount_paise, status)
          VALUES (${c.clinicId}, 'test', true, 500000, ${status}) RETURNING id`
      )[0]?.id ?? '';
    const gaveUp = await attempt('closed');
    const open = await attempt('open');
    expect(await added()).toMatchObject([{ id: gaveUp, status: 'not_finished' }]);
    const owed = await late();
    expect(owed).toMatchObject({ started_on: today, closed: false });
    const month = (await mine()).totals.received_this_month_paise;

    // The company confirms it: the same payment is now paid, once, and no longer owed.
    await s.control`SELECT app.online_payment_result(${open}, 'paid', ${owed?.amount_paise ?? 0}, ${today}, 'pay_1')`;
    expect((await added()).filter((p) => p.status === 'paid')).toMatchObject([
      { amount_paise: owed?.amount_paise, method: 'online', reference: 'pay_1', on: today },
    ]);
    expect(await late()).toBeUndefined();
    expect((await mine()).totals.received_this_month_paise).toBe(month + (owed?.amount_paise ?? 0));
  });

  it('shows nothing of the ledger to a clinic', async () => {
    const list = await withUser(db, { userId: w.a.ownerId }, (tx) => paymentList(tx));
    expect(list.payments.filter((p) => p.status === 'paid')).toEqual([]);
    expect(list.payments.filter((p) => p.clinic_id !== w.a.clinicId)).toEqual([]);
  });
});
