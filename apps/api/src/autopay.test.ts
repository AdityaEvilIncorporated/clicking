import type { ClinicDeal } from '@clinic-os/db/deals';
import { describe, expect, it } from 'vitest';
import { chargesToPlan, compare, type AutopayItem } from './autopay-job';

/* T-113: which periods are charged, and for how much. No database. */

const deal = (change: Partial<ClinicDeal> = {}) =>
  ({
    version: 1,
    effective_from: '2026-12-01T00:00:00+05:30',
    billing_period: 'monthly',
    amount_paise: 500000,
    gst: 'none',
    setup_fee_paise: 0,
    discount_paise: 0,
    discount_ends_on: null,
    features: {},
    trial_ends_on: null,
    starts_on: '2027-01-01',
    renews_on: null,
    ...change,
  }) as unknown as ClinicDeal;

const item = (
  terms: Partial<AutopayItem['autopay']> = {},
  rest: Partial<AutopayItem> = {},
): AutopayItem => ({
  autopay: {
    status: 'active',
    amount_paise: 500000,
    max_paise: 800000,
    billing_period: 'monthly',
    first_charge_on: '2027-01-01',
    ends_on: null,
    ...terms,
  } as AutopayItem['autopay'],
  charges: [],
  periods: [],
  deals: [deal()],
  subscription: { status: 'active', ends_at: null } as AutopayItem['subscription'],
  payments: [],
  ...rest,
});
const paidFor = (from: string, to: string) => ({ from, to, open_paise: 0 });

describe('chargesToPlan', () => {
  it('books a period three days ahead, and not before', () => {
    expect(chargesToPlan(item(), '2026-12-28')).toEqual([]);
    expect(chargesToPlan(item(), '2026-12-29')).toEqual([
      { from: '2027-01-01', to: '2027-02-01', chargeOn: '2027-01-01', amountPaise: 500000 },
    ]);
  });

  it('keeps the day of the month, also after a short month', () => {
    const it31 = item(
      { first_charge_on: '2027-01-31' },
      {
        deals: [deal({ starts_on: '2027-01-31' })],
        periods: [paidFor('2027-01-31', '2027-02-28'), paidFor('2027-02-28', '2027-03-31')],
        payments: [{ paid_on: '2027-01-31', amount_paise: 1000000 }],
      },
    );
    expect(chargesToPlan(it31, '2027-03-30')).toMatchObject([
      { from: '2027-03-31', to: '2027-04-30', chargeOn: '2027-04-01' },
    ]);
  });

  it.each([
    ['quarterly', '2027-04-01'],
    ['half_yearly', '2027-07-01'],
    ['yearly', '2028-01-01'],
  ] as const)('%s runs to %s', (billing_period, to) => {
    expect(chargesToPlan(item({ billing_period }), '2026-12-30')[0]).toMatchObject({ to });
  });

  it('never asks for more than the terms or more than is owed', () => {
    expect(chargesToPlan(item({ amount_paise: 300000 }), '2026-12-29')[0]?.amountPaise).toBe(
      300000,
    );
    const half = item({}, { payments: [{ paid_on: '2026-12-20', amount_paise: 200000 }] });
    expect(chargesToPlan(half, '2026-12-29')[0]?.amountPaise).toBe(300000);
    const full = item({}, { payments: [{ paid_on: '2026-12-20', amount_paise: 500000 }] });
    expect(chargesToPlan(full, '2026-12-29')[0]?.amountPaise).toBe(0);
  });

  it('charges a period once, whatever became of its charge, and also under other terms', () => {
    const periods = [paidFor('2026-12-15', '2027-01-15')];
    expect(chargesToPlan(item({}, { periods }), '2026-12-30')).toEqual([]);
  });

  it('does not charge while paused, ended, or after the end date', () => {
    expect(chargesToPlan(item({ status: 'paused' }), '2026-12-30')).toEqual([]);
    expect(chargesToPlan(item({ status: 'ended' }), '2026-12-30')).toEqual([]);
    expect(chargesToPlan(item({ ends_on: '2027-01-02' }), '2027-01-30')).toEqual([]);
  });

  it('leaves out a period that is over before it could be announced', () => {
    expect(chargesToPlan(item(), '2027-01-30').map((c) => c.from)).toEqual(['2027-02-01']);
  });
});

describe('compare', () => {
  const ours = (change: object = {}) =>
    ({ id: 'a', status: 'paid', amount_paise: 100, ...change }) as AutopayItem['charges'][number];
  const theirs = (change: object = {}) => ({
    chargeId: 'a',
    status: 'paid' as const,
    amountPaise: 100,
    reference: null,
    paidOn: null,
    reason: null,
    ...change,
  });
  const kinds = (...args: Parameters<typeof compare>) => compare(...args).map((d) => d.kind);

  it('finds nothing when both agree', () => {
    expect(compare([ours()], [theirs()], 'active')).toEqual([]);
  });

  it('names each way they can differ', () => {
    expect(kinds([ours()], [], 'active')).toEqual(['paid_only_here']);
    expect(kinds([ours()], [theirs({ status: 'failed' })], 'active')).toEqual(['paid_only_here']);
    expect(kinds([ours({ status: 'failed' })], [theirs()], 'active')).toEqual(['paid_only_there']);
    expect(kinds([ours()], [theirs({ amountPaise: 99 })], 'active')).toEqual(['amount_differs']);
    expect(kinds([], [theirs()], 'active')).toEqual(['unknown_charge']);
    expect(kinds([], [], 'missing')).toEqual(['approval_missing']);
  });
});
