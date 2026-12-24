import type { ClinicDeal } from '@clinic-os/db/deals';
import { describe, expect, it } from 'vitest';
import { accountFor, addMonths, paidTotal, type Payment } from './payments';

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

describe('what a clinic owes', () => {
  it('keeps the day of the month, or takes the last day of a shorter month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
  });

  it('covers the oldest charge first; due today is not yet overdue', () => {
    expect(accountFor([deal()], active, 1500, '2026-03-31')).toEqual({
      next_due_on: '2026-03-31',
      next_due_paise: 1000,
      overdue_paise: 500,
      overdue_since: '2026-02-28',
      credit_paise: 0,
    });
  });

  it('moves the next due day forward when paid ahead', () => {
    const a = accountFor([deal()], active, 3200, '2026-02-10');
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
    const a = accountFor([terms], active, 0, '2026-04-20');
    expect(a.overdue_paise).toBe(1700 + 1200);
    expect(a.overdue_since).toBe('2026-01-15');
    expect(a.next_due_on).toBe('2026-07-15');
  });

  it('a later version does not change what was already due', () => {
    const dearer = deal({ version: 2, amount_paise: 3000, effective_from: '2026-03-01T00:00:00Z' });
    const a = accountFor([dearer, deal()], active, 0, '2026-04-01');
    expect(a.overdue_paise).toBe(1000 + 1000 + 3000);
  });

  it('a new start date restarts the schedule from it', () => {
    const corrected = deal({
      version: 2,
      amount_paise: 700,
      starts_on: '2026-04-01',
      effective_from: '2026-04-10T00:00:00Z',
    });
    const a = accountFor([corrected, deal()], active, 0, '2026-04-20');
    expect([a.overdue_paise, a.overdue_since]).toEqual([700, '2026-04-01']);
  });

  it('charges nothing without a deal, in an open trial, or after the clinic stopped', () => {
    const none = { next_due_on: null, overdue_paise: 0 };
    expect(accountFor([], active, 0, '2026-05-01')).toMatchObject(none);
    const trial = { status: 'trialing', ends_at: null };
    expect(accountFor([deal()], trial, 0, '2026-05-01')).toMatchObject(none);
    const stopped = { status: 'cancelled', ends_at: null };
    expect(accountFor([deal()], stopped, 0, '2026-05-01')).toMatchObject(none);
    const ended = { status: 'cancelled', ends_at: '2026-03-15T00:00:00Z' };
    expect(accountFor([deal()], ended, 0, '2026-05-01')).toMatchObject({
      next_due_on: null,
      overdue_paise: 2000,
    });
  });

  it('a free deal never has a due day', () => {
    const free = deal({ amount_paise: 0 });
    expect(accountFor([free], active, 0, '2026-05-01').next_due_on).toBeNull();
  });

  it('counts neither a reversed payment nor its reversal', () => {
    const row = (id: string, amount_paise: number, reverses_id: string | null = null) =>
      ({ id, amount_paise, reverses_id }) as Payment;
    expect(paidTotal([row('a', 100), row('b', 200), row('c', 100, 'a')])).toBe(200);
  });
});
