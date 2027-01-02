import { describe, expect, it } from 'vitest';
import {
  AGREEMENT_VERSION,
  agreementFingerprint,
  agreementText,
  composeAgreement,
  type AgreementInput,
} from './text';

const input = (): AgreementInput => ({
  clinic: { name: 'Test Clinic', address: 'Test Road 2\nTestpur' },
  provider: {
    owner_name: 'Test Provider',
    address: 'Test Street 1, Testpur',
    contact_number: '+91 90000 00000',
    email: 'provider@example.test',
    courts: 'Testpur',
    support_hours: 'Monday to Saturday, 9 am to 7 pm',
    gstin: null,
  },
  price: {
    period: 'monthly',
    paise: 1500000,
    discount_paise: 100000,
    discount_ends_on: '2027-03-31',
    setup_fee_paise: 500100,
    gst: 'none',
    starts_on: '2027-01-05',
    trial_ends_on: null,
    fixed_months: 12,
  },
  features: [
    { id: 'billing', name: 'Billing' },
    { id: 'ambient-scribe', name: 'Scribe' },
  ],
  medicine_details_signed: false,
});
const DAY = '2027-01-02';

describe('the agreement', () => {
  it('shows the price, the setup fee, the discount and the start date', () => {
    const [pay] = composeAgreement(input(), DAY).first;
    expect(pay?.blocks[0]).toEqual({
      rows: [
        ['Each month', '₹15,000'],
        ['Each month, with your discount until 31 March 2027', '₹14,000'],
        ['Setup, once', '₹5,001'],
        ['GST', 'Not charged. AnAtom is not registered for GST'],
        ['Starts on', '5 January 2027'],
        ['This price stays for', '12 months from the start date'],
      ],
    });
    expect(agreementText(composeAgreement(input(), '2027-04-01'))).not.toContain(
      'with your discount',
    );
  });

  it('says that no lawyer reviewed it and which medicine checks are not on', () => {
    const text = agreementText(composeAgreement(input(), DAY));
    expect(text).toContain('No lawyer has reviewed this agreement.');
    expect(text).toContain('Some medicine checks are not on yet');
    const signed = agreementText(
      composeAgreement({ ...input(), medicine_details_signed: true }, DAY),
    );
    expect(signed).toContain('work only for medicines whose details a registered pharmacist');
    expect(signed).not.toContain('Some medicine checks are not on yet');
  });

  it('asks about voice only when the clinic has it, and numbers the sections without a gap', () => {
    const withVoice = composeAgreement(input(), DAY);
    const without = composeAgreement({ ...input(), features: [] }, DAY);
    expect(withVoice.voice).toContain('section 8');
    expect(withVoice.terms[7]?.title).toBe('8. Voice features and Google');
    expect(without.voice).toBeNull();
    expect(agreementText(without)).not.toContain('Voice drafts');
    for (const doc of [withVoice, without]) {
      doc.terms.forEach((part, i) => expect(part.title.startsWith(`${i + 1}. `)).toBe(true));
    }
  });

  it('has a fingerprint that changes with any word', async () => {
    const doc = composeAgreement(input(), DAY);
    const same = await agreementFingerprint(composeAgreement(input(), DAY));
    expect(await agreementFingerprint(doc)).toBe(same);
    const other = input();
    other.price.paise += 100;
    expect(await agreementFingerprint(composeAgreement(other, DAY))).not.toBe(same);
  });

  it('gets a new version when its words change', async () => {
    // Changed on purpose? Raise AGREEMENT_VERSION, then put the new fingerprint here.
    expect([AGREEMENT_VERSION, await agreementFingerprint(composeAgreement(input(), DAY))]).toEqual(
      ['2027-01-v2', '3852b8b8fdecf0de437a1367efb2c6ff400e8b21181754ad81f26292fe4f778d'],
    );
  });
});
