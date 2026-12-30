import { afterEach, describe, expect, it, vi } from 'vitest';
import { billWhatsAppUrl, whatsAppTab, whatsAppUrl } from './whatsapp';

afterEach(() => vi.unstubAllGlobals());

describe('whatsAppUrl', () => {
  it('opens the patient’s chat with the message typed', () => {
    expect(whatsAppUrl('+919000012345', 'Bill 7 & paid')).toBe(
      'https://wa.me/919000012345?text=Bill%207%20%26%20paid',
    );
    expect(whatsAppUrl('+919000012345')).toBe('https://wa.me/919000012345');
  });

  it('gives nothing without a number, also for an erased patient', () => {
    expect(whatsAppUrl('')).toBeNull();
    expect(whatsAppUrl('+910000000000')).toBeNull();
  });
});

describe('whatsAppTab', () => {
  const fakeTab = () => ({
    closed: false,
    opener: {} as unknown,
    location: { href: '' },
    close: vi.fn(),
  });

  it('opens the tab at once and sends it to WhatsApp later', () => {
    const tab = fakeTab();
    const open = vi.fn(() => tab);
    vi.stubGlobal('window', { open });
    const waiting = whatsAppTab();
    expect(open).toHaveBeenCalledWith('', '_blank');
    waiting.open('https://wa.me/919000012345');
    waiting.close();
    expect(tab.location.href).toBe('https://wa.me/919000012345');
    expect(tab.opener).toBeNull();
    expect(tab.close).not.toHaveBeenCalled();
  });

  it('closes a tab that was never used', () => {
    const tab = fakeTab();
    vi.stubGlobal('window', { open: () => tab });
    whatsAppTab().close();
    expect(tab.close).toHaveBeenCalled();
  });

  it('still tries to open when the browser gave no tab', () => {
    const open = vi.fn(() => null);
    vi.stubGlobal('window', { open });
    whatsAppTab().open('https://wa.me/919000012345');
    expect(open).toHaveBeenLastCalledWith(
      'https://wa.me/919000012345',
      '_blank',
      'noopener,noreferrer',
    );
  });
});

describe('billWhatsAppUrl', () => {
  const bill = {
    patient_phone: '+919000012345',
    invoice_number: 'INV-7',
    total_paise: 120_050,
    due_paise: 0,
    status: 'paid',
  };
  const text = (url: string | null) => decodeURIComponent(url?.split('?text=')[1] ?? '');

  it('says what was billed and whether money is still due', () => {
    expect(text(billWhatsAppUrl('Asha Clinic', bill))).toBe(
      'Bill INV-7 from Asha Clinic: ₹1,200.50. Paid in full.',
    );
    expect(
      text(billWhatsAppUrl('Asha Clinic', { ...bill, due_paise: 50_000, status: 'part_paid' })),
    ).toBe('Bill INV-7 from Asha Clinic: ₹1,200.50. Still due: ₹500.');
    expect(text(billWhatsAppUrl('', { ...bill, status: 'refunded' }))).toBe(
      'Bill INV-7 from your clinic: ₹1,200.50.',
    );
  });
});
