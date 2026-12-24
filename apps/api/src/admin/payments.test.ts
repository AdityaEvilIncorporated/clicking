import type { ClinicDeal } from '@clinic-os/db/deals';
import { describe, expect, it } from 'vitest';
import { accountFor, addMonths, countedPayments, type Payment } from './payments';

const deal = (change: Partial<ClinicDeal> = {}): ClinicDeal => ({
  id: 'd1',
  clinic_id: 'c1',
  version: 1,
  effective_from: '2026-01-01T00:00:00.000Z',
  template_plan_id: null,
  name: 'Test Deal',
  billing_period: 'monthly',
  amount_paise: 1000,
  gst: 'none',
  setup_fee_paise: 0,
  discount_paise: 0,
  discount_ends_on: null,
  features: {},
  trial_ends_on: null,
  starts_on: '2026-01-31',
  renews_on: null,
  created_by: null,
  created_at: '2026-01-01T00:00:00.000Z',
  ...change,
});
const active = { status: 'active', ends_at: null };
const paid = (amount_paise: number, paid_on = '2026-01-31') => [{ amount_paise, paid_on }];

describe('what a clinic owes', () => {
  it('keeps the day of the month, or takes the last day of a shorter month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
  });

  it('covers the oldest charge first; due today is not yet overdue', () => {
    expect(accountFor([deal()], active, paid(1500), '2026-03-31')).toEqual({
      next_due_on: '2026-03-31',
      next_due_paise: 1000,
      overdue_paise: 500,
      overdue_since: '2026-02-28',
      credit_paise: 0,
      schedule_from: null,
      unpaid_before_paise: 0,
    });
  });

  it('moves the next due day forward when paid ahead', () => {
    const a = accountFor([deal()], active, paid(3200), '2026-02-10');
    expect([a.next_due_on, a.next_due_paise, a.overdue_paise]).toEqual(['2026-04-30', 800, 0]);
  });

  it('adds the setup fee once, starts after the trial, and counts add-ons', () => {
    const terms = deal({
      starts_on: '2026-01-01',
      trial_ends_on: '2026-01-14',
      setup_fee_paise: 500,
      billing_period: 'quarterly',
      features: { billing: { addon_price_paise: 200, limits: {} } },
    });
    const a = accountFor([terms], active, [], '2026-04-20');
    expect(a.overdue_paise).toBe(1700 + 1200);
    expect(a.overdue_since).toBe('2026-01-15');
    expect(a.next_due_on).toBe('2026-07-15');
  });

  it('a later version does not change what was already due', () => {
    const dearer = deal({ version: 2, amount_paise: 3000, effective_from: '2026-03-01T00:00:00Z' });
    const a = accountFor([dearer, deal()], active, [], '2026-04-01');
    expect(a.overdue_paise).toBe(1000 + 1000 + 3000);
  });

  it('charges nothing without a deal, in an open trial, or after the clinic stopped', () => {
    const none = { next_due_on: null, overdue_paise: 0 };
    expect(accountFor([], active, [], '2026-05-01')).toMatchObject(none);
    const trial = { status: 'trialing', ends_at: null };
    expect(accountFor([deal()], trial, [], '2026-05-01')).toMatchObject(none);
    const stopped = { status: 'cancelled', ends_at: null };
    expect(accountFor([deal()], stopped, [], '2026-05-01')).toMatchObject(none);
    const ended = { status: 'cancelled', ends_at: '2026-03-15T00:00:00Z' };
    expect(accountFor([deal()], ended, [], '2026-05-01')).toMatchObject({
      next_due_on: null,
      overdue_paise: 2000,
    });
  });

  it('a free deal never has a due day', () => {
    const free = deal({ amount_paise: 0 });
    expect(accountFor([free], active, [], '2026-05-01').next_due_on).toBeNull();
  });

  it('counts neither a reversed payment nor its reversal', () => {
    const row = (id: string, reverses_id: string | null = null) => ({ id, reverses_id }) as Payment;
    expect(countedPayments([row('a'), row('b'), row('c', 'a')]).map((p) => p.id)).toEqual(['b']);
  });
});

describe('a new start date', () => {
  const yearly = { billing_period: 'yearly' as const, amount_paise: 12000 };
  const first = deal({ ...yearly, starts_on: '2025-12-01' });
  const renewal = deal({
    ...yearly,
    version: 2,
    starts_on: '2026-12-01',
    effective_from: '2026-11-20T00:00:00Z',
  });

  it('after a fully paid year, the new year is owed', () => {
    const a = accountFor([renewal, first], active, paid(12000, '2025-12-01'), '2026-12-24');
    expect(a).toMatchObject({
      overdue_paise: 12000,
      overdue_since: '2026-12-01',
      credit_paise: 0,
      unpaid_before_paise: 0,
      schedule_from: '2026-12-01',
    });
  });

  it('keeps an early payment for the new year', () => {
    const money = [...paid(12000, '2025-12-01'), ...paid(12000, '2026-11-25')];
    expect(accountFor([renewal, first], active, money, '2026-12-24')).toMatchObject({
      overdue_paise: 0,
      next_due_on: '2027-12-01',
      credit_paise: 0,
    });
  });

  it('reports an unpaid month on its own, and later money goes to the new schedule', () => {
    const old = deal({ starts_on: '2026-09-01' });
    const next = deal({
      version: 2,
      starts_on: '2026-12-01',
      effective_from: '2026-11-25T00:00:00Z',
    });
    const before = paid(2000, '2026-10-01');
    expect(accountFor([next, old], active, before, '2026-12-24')).toMatchObject({
      unpaid_before_paise: 1000,
      overdue_paise: 1000,
      overdue_since: '2026-12-01',
    });
    const after = [...before, ...paid(1000, '2026-12-02')];
    expect(accountFor([next, old], active, after, '2026-12-24')).toMatchObject({
      unpaid_before_paise: 1000,
      overdue_paise: 0,
      next_due_on: '2027-01-01',
    });
  });

  it('corrects a wrong date before any payment, and charges the setup fee once', () => {
    const terms = { setup_fee_paise: 500 };
    const wrong = deal({ ...terms, starts_on: '2026-09-01' });
    const right = deal({
      ...terms,
      version: 2,
      starts_on: '2026-12-01',
      effective_from: '2026-12-10T00:00:00Z',
    });
    expect(accountFor([right, wrong], active, [], '2026-12-24')).toMatchObject({
      overdue_paise: 1000,
      unpaid_before_paise: 3500,
    });
  });

  it('a date typed wrong and then put back is not charged twice', () => {
    const good = { starts_on: '2026-11-01' };
    const typo = deal({
      version: 2,
      starts_on: '2027-11-01',
      effective_from: '2026-12-01T00:00:00Z',
    });
    const back = deal({ ...good, version: 3, effective_from: '2026-12-02T00:00:00Z' });
    const a = accountFor([back, typo, deal(good)], active, paid(2000, '2026-11-01'), '2026-12-24');
    expect(a).toMatchObject({ overdue_paise: 0, unpaid_before_paise: 0, credit_paise: 0 });
  });

  it('keeps the old charges due until the new date arrives', () => {
    const old = deal({ starts_on: '2026-11-01' });
    const next = deal({
      version: 2,
      starts_on: '2027-02-01',
      effective_from: '2026-12-10T00:00:00Z',
    });
    expect(accountFor([next, old], active, [], '2026-12-24')).toMatchObject({
      overdue_paise: 2000,
      next_due_on: '2027-01-01',
      unpaid_before_paise: 0,
    });
  });
});
