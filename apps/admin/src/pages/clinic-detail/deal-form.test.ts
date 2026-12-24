import { describe, expect, it } from 'vitest';
import type { AdminDealVersion } from '../../lib/admin-api';
import {
  applyTemplate,
  dealPriceText,
  formFromDeal,
  rupeesToPaise,
  toDealInput,
} from './deal-form';

const FEATURES = [
  { id: 'ambient-scribe', name: 'Voice', meters: [{ key: 'consults', label: 'Consultations' }] },
  { id: 'billing', name: 'Billing', meters: [] },
];
const DEAL: AdminDealVersion = {
  id: 'deal-1',
  version: 3,
  effective_from: '2026-12-01T00:00:00Z',
  template_plan_id: null,
  name: 'Test deal',
  billing_period: 'quarterly',
  amount_paise: 600050,
  monthly_price_paise: 200017,
  gst: 'included',
  setup_fee_paise: 0,
  discount_paise: 10000,
  discount_ends_on: '2027-01-31',
  features: {
    'ambient-scribe': { addon_price_paise: 0, limits: { consults: 600, old_key: null } },
  },
  trial_ends_on: null,
  starts_on: '2026-12-01',
  renews_on: '2027-03-01',
  notes: 'Test note',
  state: 'current',
};

describe('deal form', () => {
  it('turns rupees into whole paise', () => {
    expect(['1499', '1,499.5', '0.07', '19.99'].map(rupeesToPaise)).toEqual([
      149900, 149950, 7, 1999,
    ]);
    expect(['', '-1', '1.234', 'abc'].map(rupeesToPaise)).toEqual([null, null, null, null]);
  });

  it('a saved deal goes through the form unchanged', () => {
    const result = toDealInput(formFromDeal(DEAL, FEATURES), 3);
    const { id, version, effective_from, monthly_price_paise, state, ...terms } = DEAL;
    void [id, version, effective_from, monthly_price_paise, state];
    expect(result).toEqual({ input: { ...terms, based_on_version: 3, effective_on: null } });
  });

  it('shows the exact price, and GST only when the deal has it', () => {
    expect(dealPriceText(DEAL)).toBe('₹6,000.50 a quarter, GST included');
    expect(dealPriceText({ ...DEAL, amount_paise: 249900, gst: 'none' })).toBe('₹2,499 a quarter');
  });

  it('a new deal starts with no GST', () => {
    expect(formFromDeal(undefined, FEATURES).gst).toBe('none');
  });

  it('a template replaces price and features, not dates or notes', () => {
    const template = {
      id: 'plan-1',
      name: 'Solo',
      monthly_price_paise: 100000,
      features: { billing: { addon_price_paise: null, limits: {} } },
    };
    const form = applyTemplate(formFromDeal(DEAL, FEATURES), template, FEATURES);
    expect(form).toMatchObject({ amount: '1000', billingPeriod: 'monthly', notes: 'Test note' });
    expect(form.features['ambient-scribe']?.on).toBe(false);
    expect(form.features.billing?.on).toBe(true);
  });

  it('says what is wrong', () => {
    const form = formFromDeal(DEAL, FEATURES);
    const problem = (change: Partial<typeof form>) => toDealInput({ ...form, ...change }, 3);
    expect(problem({ amount: '' })).toHaveProperty('problem');
    expect(problem({ discount: '9000' })).toHaveProperty('problem');
    expect(problem({ discountEndsOn: '' })).toHaveProperty('problem');
    expect(problem({ renewsOn: '2026-01-01' })).toHaveProperty('problem');
    expect(problem({ effectiveOn: '2020-01-01' })).toHaveProperty('problem');
  });
});
