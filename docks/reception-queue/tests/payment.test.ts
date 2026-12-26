import { describe, expect, it } from 'vitest';
import {
  canTakeFee,
  cashCheck,
  cashCheckPaise,
  checkInNotice,
  computeReceptionBill,
  feeLabel,
  parseRupees,
  paymentNotice,
  rupeesFromPaise,
  rupeesInWords,
  splitCheck,
  splitCheckPaise,
} from '../ui/payment';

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

  it('takes both parts of a fee, or only a part of it and says what stays due', () => {
    expect(splitCheck(500, '300', '200')).toEqual({ cash: 300, upi: 200, due: 0, problem: '' });
    expect(splitCheck(500, '300', '')).toEqual({ cash: 300, upi: 0, due: 200, problem: '' });
    expect(splitCheck(500, '', '').problem).toBe('Enter what was paid in cash, by UPI, or both');
    expect(splitCheck(500, '300', '250').problem).toBe('₹50 more than the fee');
    expect(splitCheck(500, '300', '199.5').problem).toBe('Enter the amounts in whole rupees');
  });

  it('says so when an unpaid fee could not be put in Billing', () => {
    const notice = checkInNotice(
      { ...reply, fee_status: 'due', payment_saved: null, payment_error: 'day_closed' },
      'A-16',
      { method: 'due', fee: 500, back: 0 },
    );
    expect(notice.tone).toBe('warn');
    expect(notice.text).toBe(
      'The ₹500 to pay later is not in Billing: the day is closed. Make the bill in Billing.',
    );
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

  it('says what happened to a payment taken from the queue', () => {
    const cash = { method: 'cash', fee: 500, back: 0 } as const;
    expect(paymentNotice({ payment_saved: true }, 'A-16', cash).lead).toBe(
      'Payment for token A-16 saved.',
    );
    expect(paymentNotice({ payment_saved: null }, 'A-16', { ...cash, method: 'due' }).lead).toBe(
      'Token A-16 pays later.',
    );
    expect(
      paymentNotice(
        { payment_saved: false, payment_error: 'day_closed', fee_status: 'due' },
        'A-16',
        cash,
      ),
    ).toEqual({
      tone: 'warn',
      lead: 'Token A-16.',
      text: 'The ₹500 cash payment was not saved: the day is closed. The fee is still due.',
    });
  });

  it('offers a payment only while something is owed or nothing is written down', () => {
    expect(canTakeFee({ fee_status: null, fee_amount_paise: null })).toBe(true);
    expect(canTakeFee({ fee_status: 'due', fee_amount_paise: null })).toBe(true);
    expect(canTakeFee({ fee_status: 'due', fee_amount_paise: 20000 })).toBe(true);
    expect(canTakeFee({ fee_status: 'due', fee_amount_paise: 0 })).toBe(false);
    expect(canTakeFee({ fee_status: 'cash', fee_amount_paise: 50000 })).toBe(false);
    expect(canTakeFee({ fee_status: null, fee_amount_paise: 50000 })).toBe(false);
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
    expect(feeLabel({ fee_status: null, fee_amount_paise: null }).text).toBe('Fee due');
  });

  it('calculates exclusive and inclusive GST identically to Billing without float drift', () => {
    expect(computeReceptionBill(500, false, 1800, 'exclusive')).toEqual({
      basePaise: 50000,
      taxablePaise: 50000,
      cgstPaise: 0,
      sgstPaise: 0,
      gstPaise: 0,
      totalPaise: 50000,
      gstBps: 0,
      gstMode: 'exclusive',
    });

    expect(computeReceptionBill(500, true, 1800, 'exclusive')).toEqual({
      basePaise: 50000,
      taxablePaise: 50000,
      cgstPaise: 4500,
      sgstPaise: 4500,
      gstPaise: 9000,
      totalPaise: 59000,
      gstBps: 1800,
      gstMode: 'exclusive',
    });

    expect(computeReceptionBill(500, true, 1800, 'inclusive')).toEqual({
      basePaise: 50000,
      taxablePaise: 42373,
      cgstPaise: 3813,
      sgstPaise: 3814,
      gstPaise: 7627,
      totalPaise: 50000,
      gstBps: 1800,
      gstMode: 'inclusive',
    });
  });

  it('handles paise-accurate cash change, split checks, and Indian words', () => {
    expect(cashCheckPaise(26250, '300')).toEqual({ backPaise: 3750, shortPaise: 0 });
    expect(cashCheckPaise(26250, '200')).toEqual({ backPaise: 0, shortPaise: 6250 });
    expect(splitCheckPaise(59000, '300', '290')).toEqual({
      cashPaise: 30000,
      upiPaise: 29000,
      duePaise: 0,
      problem: '',
    });
    expect(splitCheckPaise(59000, '300', '300').problem).toBe('₹10 more than the total');
    expect(rupeesFromPaise(26250)).toBe('₹262.50');
    expect(rupeesInWords(59000)).toBe('Rupees Five Hundred Ninety Only');
    expect(rupeesInWords(26250)).toBe('Rupees Two Hundred Sixty Two and Fifty Paise Only');
  });

  it('attaches invoiceId to the check-in notice and displays the GST grand total', () => {
    const notice = checkInNotice({ ...reply, payment_saved: true, invoice_id: 'inv-1' }, 'A-16', {
      method: 'cash',
      fee: 500,
      back: 410,
      backPaise: 41000,
      totalPaise: 59000,
    });
    expect(notice).toEqual({
      tone: 'info',
      lead: 'Token A-16 given.',
      text: 'Give back ₹410.',
      invoiceId: 'inv-1',
    });
  });
});
