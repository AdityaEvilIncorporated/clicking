// The bill that a clinic gets for each payment to AnAtom (T-183). The email and the PDF are both
// made from here, so they say the same.
//
// AnAtom is not registered for GST. So this is a plain bill: it is not called a tax invoice, and it
// charges no GST (CGST Act, section 32). Once a GSTIN is saved the law asks for a tax invoice with
// the rate and the tax, which this is not: then it calls itself a payment receipt and says so.
import { brand } from '@clinic-os/schemas';

export interface BillSeller {
  owner_name: string;
  address: string;
  email: string;
  contact_number: string;
  gstin: string | null;
}

/** One bill as the database gives it (control 0043, app.bill_json). */
export interface ClinicBill {
  id: string;
  payment_id: string;
  number: string;
  issued_on: string;
  clinic_name: string;
  clinic_address: string | null;
  seller: BillSeller | null;
  amount_paise: number;
  paid_on: string;
  method: 'upi' | 'bank_transfer' | 'cash' | 'card' | 'autopay' | 'online';
  reference: string | null;
  /** Only autopay charges for fixed days. */
  period_from: string | null;
  period_to: string | null;
  cancelled_on: string | null;
  mail: 'bill' | 'cancelled' | null;
  mail_tries: number;
  mailed_at: string | null;
}

export interface BillText {
  title: string;
  number: string;
  /** Beside the title. */
  status: string;
  cancelled: boolean;
  issued: string;
  from: string[];
  to: string[];
  item: string;
  amount: string;
  total: string;
  paid: [string, string][];
  notes: string[];
}

const METHOD_WORDS: Record<ClinicBill['method'], string> = {
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  card: 'Card',
  online: 'Online, through Razorpay',
  autopay: 'Autopay, through Razorpay',
};

export const billRupees = (paise: number): string =>
  `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 }).format(paise / 100)}`;

const dayFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
/** "2027-01-04" as "4 January 2027". */
export const billDay = (day: string): string => dayFormat.format(new Date(`${day}T00:00:00Z`));

const lines = (text: string | null) =>
  (text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** What a clinic's own page gets: nothing about emails. */
export type OwnerBill = Omit<ClinicBill, 'mail' | 'mail_tries' | 'mailed_at'>;

export function billText(bill: OwnerBill): BillText {
  const { seller } = bill;
  const gstin = seller?.gstin ?? null;
  const amount = billRupees(bill.amount_paise);
  const cancelled = bill.cancelled_on !== null;
  return {
    title: gstin ? 'Payment receipt' : 'Bill',
    number: bill.number,
    status: bill.cancelled_on ? `Cancelled on ${billDay(bill.cancelled_on)}` : 'Paid',
    cancelled,
    issued: billDay(bill.issued_on),
    from: [
      brand.legalName,
      ...(seller
        ? [
            `Proprietor: ${seller.owner_name}`,
            ...lines(seller.address),
            seller.contact_number,
            seller.email,
            ...(gstin ? [`GSTIN ${gstin}`] : []),
          ]
        : []),
    ],
    to: [bill.clinic_name, ...lines(bill.clinic_address)],
    item:
      bill.period_from && bill.period_to
        ? `${brand.productLine}, clinic software, ${billDay(bill.period_from)} to ${billDay(bill.period_to)}`
        : `${brand.productLine}, clinic software`,
    amount,
    total: cancelled ? billRupees(0) : amount,
    paid: [
      ['Paid on', billDay(bill.paid_on)],
      ['Paid by', METHOD_WORDS[bill.method]],
      ...(bill.reference ? ([['Reference', bill.reference]] as [string, string][]) : []),
    ],
    notes: [
      ...(cancelled ? ['This bill was cancelled. The payment on it no longer counts.'] : []),
      gstin
        ? 'This is not a tax invoice.'
        : `GST is not charged. ${brand.legalName} is not registered for GST.`,
      'Made by computer. No signature is needed.',
    ],
  };
}

/** What a downloaded bill is called. */
export const billFileName = (bill: Pick<ClinicBill, 'number'>): string =>
  `${bill.number.replaceAll('/', '-')}.pdf`;
