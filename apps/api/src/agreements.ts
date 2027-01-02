// Builds a clinic's agreement from what is saved now: its deal, its features and AnAtom's details
// (T-182). The clinic's own page and the admin's preview both come from here, so they are the same.
import type { Tx } from '@clinic-os/db/client';
import { istToday, type ClinicDeal } from '@clinic-os/db/deals';
import {
  agreementFingerprint,
  agreementText,
  composeAgreement,
  dayWords,
  type AgreementDocument,
  type AgreementProvider,
} from '@clinic-os/station/agreement';
import type { PlainEmail } from '@clinic-os/station/auth';
import { brand } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';

export interface AgreementRequest {
  id: string;
  price_fixed_months: number;
  medicine_details_signed: boolean;
  must_agree_first: boolean;
  asked_at: string;
}

export interface AgreementFacts {
  clinic: { name: string; address: string | null };
  provider: AgreementProvider | null;
  deal: ClinicDeal | null;
  features: { id: string; name: string }[];
  request: AgreementRequest | null;
  has_owner: boolean;
  /** Added by its owner, and closed until they have agreed (T-184). */
  to_open: boolean;
  /** New, and closed from agreeing until its first payment (T-188). */
  to_pay: boolean;
}

export type WaitingFor = 'price' | 'agreement' | 'payment';

/** null: not this clinic's owner and not a Super Admin. The database decides. */
export async function agreementFacts(tx: Tx, clinicId: string): Promise<AgreementFacts | null> {
  const [row] = await tx.execute<{ facts: AgreementFacts | null }>(
    sql`SELECT app.agreement_facts(${clinicId}::uuid) AS facts`,
  );
  return row?.facts ?? null;
}

/** For the admin: the clinics that are not open yet and what each waits for, longest wait first. */
export async function clinicsWaiting(tx: Tx): Promise<Map<string, WaitingFor>> {
  const rows = await tx.execute<{ clinic_id: string; waiting_for: WaitingFor }>(
    sql`SELECT clinic_id, CASE WHEN paying THEN 'payment' WHEN asked THEN 'agreement' ELSE 'price' END
               AS waiting_for FROM app.clinics_waiting()`,
  );
  return new Map(rows.map((r) => [r.clinic_id, r.waiting_for]));
}

/** Without the discount: composeAgreement shows that on a line of its own. */
const periodPaise = (deal: ClinicDeal) =>
  Object.values(deal.features).reduce((n, f) => n + (f.addon_price_paise ?? 0), deal.amount_paise);

/** What has to be filled in before a clinic can be asked, or null. */
export function missingFor(facts: AgreementFacts): 'details' | 'price' | null {
  if (!facts.provider) return 'details';
  // A new clinic starts with a copy of a template or with nothing at all.
  if (!facts.deal || periodPaise(facts.deal) === 0) return 'price';
  return null;
}

export async function buildAgreement(
  facts: AgreementFacts,
  terms: { price_fixed_months: number; medicine_details_signed: boolean },
): Promise<{ document: AgreementDocument; sha256: string; dealId: string } | null> {
  const { provider, deal } = facts;
  if (!provider || !deal || missingFor(facts)) return null;
  const document = composeAgreement(
    {
      clinic: facts.clinic,
      provider,
      price: {
        period: deal.billing_period,
        paise: periodPaise(deal),
        discount_paise: deal.discount_paise,
        discount_ends_on: deal.discount_ends_on,
        setup_fee_paise: deal.setup_fee_paise,
        gst: deal.gst,
        starts_on: deal.starts_on,
        trial_ends_on: deal.trial_ends_on,
        fixed_months: terms.price_fixed_months,
      },
      features: facts.features,
      medicine_details_signed: terms.medicine_details_signed,
    },
    istToday(),
  );
  return { document, sha256: await agreementFingerprint(document), dealId: deal.id };
}

export interface AgreedCopy {
  document: AgreementDocument;
  sha256: string;
  email: string;
  full_name: string;
  clinic_address: string;
  voice_outside_india: boolean | null;
  agreed_at: string;
}

/** "5 January 2027, 14:05" in India. */
const istTime = (at: string) => {
  const iso = new Date(Date.parse(at) + 330 * 60_000).toISOString();
  return `${dayWords(iso.slice(0, 10))}, ${iso.slice(11, 16)}`;
};

export function agreementMail(copy: AgreedCopy, signInAt: string): PlainEmail {
  const { document: doc } = copy;
  return {
    to: copy.email,
    subject: `Your copy: agreement for ${brand.productLine}`,
    text: [
      `This is your copy of the agreement that you accepted in Soma. You can also read and print it in Soma, under Settings, Features and plan: ${signInAt}`,
      [
        `Agreed by: ${copy.full_name}, ${copy.email}`,
        `Clinic address: ${copy.clinic_address.replace(/\s*\n\s*/g, ', ')}`,
        `Agreed on: ${istTime(copy.agreed_at)} (IST)`,
        ...(copy.voice_outside_india === null
          ? []
          : [
              `Voice features may use Google outside India: ${copy.voice_outside_india ? 'yes' : 'no'}`,
            ]),
        `Fingerprint of the text below (SHA-256): ${copy.sha256}`,
      ].join('\n'),
      'If you did not do this, write to AnAtom at once, at the email address in section 1.',
      agreementText(doc),
    ].join('\n\n\n'),
  };
}
