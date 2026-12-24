import { describe, expect, it } from 'vitest';
import { cashCheck, checkInNotice, feeLabel, parseRupees, splitCheck } from '../ui/payment';

const reply = { encounter_id: 'e', patient_id: 'p', token_number: 16 };

describe('front desk payment words', () => {
  it('reads rupees and works out change or shortfall', () => {
    expect(parseRupees('1,000')).toBe(1000);
    expect(parseRupees('5.5')).toBeNull();
    expect(cashCheck(500, '')).toEqual({ back: 0, short: 0 });
    expect(cashCheck(500, '1000')).toEqual({ back: 500, short: 0 });
    expect(cashCheck(500, '300')).toEqual({ back: 0, short: 200 });
    expect(cashCheck(500, 'abc')).toBeNull();
  });

  it('says what is missing from a split, and accepts only both parts of the whole fee', () => {
    expect(splitCheck(500, '300', '200')).toEqual({ cash: 300, upi: 200, problem: '' });
    expect(splitCheck(500, '', '').problem).toBe('₹500 missing');
    expect(splitCheck(500, '300', '').problem).toBe('₹200 missing');
    expect(splitCheck(500, '300', '250').problem).toBe('₹50 more than the fee');
    expect(splitCheck(500, '500', '0').problem).toBe('Enter an amount for both cash and UPI');
    expect(splitCheck(500, '300', '199.5').problem).toBe('Enter both amounts in whole rupees');
  });

  it('says a refused split was not saved, and where to look when it was paid another way', () => {
    const chosen = { method: 'split', fee: 500, back: 0 } as const;
    const refused = { ...reply, payment_saved: false };
    expect(
      checkInNotice({ ...refused, fee_status: 'due', payment_error: 'day_closed' }, 'A-16', chosen)
        .text,
    ).toBe('The ₹500 cash and UPI payment was not saved: the day is closed. The fee is still due.');
    expect(
      checkInNotice({ ...refused, fee_status: null, payment_error: 'already_paid' }, 'A-16', chosen)
        .text,
    ).toContain('Check the payment in Billing.');
  });

  it('never words a refused payment as paid', () => {
    const notice = checkInNotice(
      { ...reply, fee_status: 'due', payment_saved: false, payment_error: 'day_closed' },
      'A-16',
      { method: 'cash', fee: 500, back: 500 },
    );
    expect(notice).toEqual({
      tone: 'warn',
      lead: 'Token A-16 given.',
      text: 'The ₹500 cash payment was not saved: the day is closed. The fee is still due.',
    });
  });

  it('gives the change back once the payment is saved', () => {
    const notice = checkInNotice({ ...reply, payment_saved: true }, 'A-16', {
      method: 'cash',
      fee: 500,
      back: 500,
    });
    expect(notice.text).toBe('Give back ₹500.');
  });

  it('shows a card or split payment from Billing as paid', () => {
    expect(feeLabel({ fee_status: null, fee_amount_paise: 50000 })).toEqual({
      text: 'Paid ₹500',
      due: false,
    });
    expect(feeLabel({ fee_status: 'due', fee_amount_paise: 50000 })).toEqual({
      text: '₹500 due',
      due: true,
    });
    expect(feeLabel({ fee_status: null, fee_amount_paise: null }).text).toBe('No fee noted');
  });
});
