import { z } from 'zod';

export const MAX_PG_INT32 = 2_147_483_647;

export const InvoiceStatusSchema = z.enum([
  'due',
  'part_paid',
  'paid',
  'partially_refunded',
  'refunded',
  /** What was due will not be asked for any more. */
  'written_off',
]);
export type InvoiceStatus = z.infer<typeof InvoiceStatusSchema>;

export const PaymentMethodSchema = z.enum(['cash', 'upi', 'card', 'other']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const LineItemCategorySchema = z.enum(['consultation', 'procedure', 'consumable', 'other']);
export type LineItemCategory = z.infer<typeof LineItemCategorySchema>;

export const UuidParamSchema = z.uuid();

export const DateParamSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

export const GstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9A-Z]{15}$/, 'GSTIN must be 15 alphanumeric characters');

export const GstModeSchema = z.enum(['exclusive', 'inclusive']);
export type GstMode = z.infer<typeof GstModeSchema>;

export const GST_SLAB_OPTIONS = [
  { bps: 0, label: '0%' },
  { bps: 500, label: '5%' },
  { bps: 1200, label: '12%' },
  { bps: 1800, label: '18%' },
  { bps: 2800, label: '28%' },
] as const;

export const LineItemInputSchema = z.strictObject({
  category: LineItemCategorySchema.default('consultation'),
  description: z.string().trim().min(1).max(160),
  quantity: z.number().int().min(1).max(1000).default(1),
  unit_price_paise: z.number().int().min(0).max(50_000_000),
  gst_bps: z.number().int().min(0).max(2800).default(0),
});
export type LineItemInput = z.infer<typeof LineItemInputSchema>;

/** One part of what the patient pays. A bill can have several, e.g. ₹300 cash and ₹200 UPI. */
export const PaymentInputSchema = z
  .strictObject({
    method: PaymentMethodSchema,
    /** What goes towards the bill, never the cash handed over. */
    amount_paise: z.number().int().positive().max(MAX_PG_INT32),
    /** Cash only: the notes handed over. The change to give back is this minus amount_paise. */
    cash_tendered_paise: z.number().int().positive().max(MAX_PG_INT32).nullable().optional(),
    reference: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .refine((p) => p.cash_tendered_paise == null || p.method === 'cash', {
    message: 'cash_tendered_paise is for cash only',
  })
  .refine((p) => p.cash_tendered_paise == null || p.cash_tendered_paise >= p.amount_paise, {
    message: 'cash received is less than the cash amount',
  });
export type PaymentInput = z.infer<typeof PaymentInputSchema>;

export const CreateInvoiceInputSchema = z.strictObject({
  patient_id: z.uuid(),
  /** Left out: the patient's visit that day, if there is one. null: a bill for something else. */
  encounter_id: z.uuid().nullable().optional(),
  line_items: z.array(LineItemInputSchema).min(1).max(50),
  gst_mode: GstModeSchema.default('exclusive'),
  clinic_gstin: GstinSchema.nullable().optional(),
  note: z.string().trim().max(240).nullable().optional(),
  invoice_date: DateParamSchema.optional(),
  /** Paid at once. Empty leaves the bill due; less than the total leaves it part paid. */
  payments: z.array(PaymentInputSchema).max(8).default([]),
});
export type CreateInvoiceInput = z.input<typeof CreateInvoiceInputSchema>;

export const AddPaymentsInputSchema = z.strictObject({
  payments: z.array(PaymentInputSchema).min(1).max(8),
  /** The amount due that staff saw. If someone else took money meanwhile, nothing is recorded. */
  expected_due_paise: z.number().int().positive().max(MAX_PG_INT32),
});
export type AddPaymentsInput = z.infer<typeof AddPaymentsInputSchema>;

export const DayCloseInputSchema = z.strictObject({
  date: DateParamSchema,
  opening_cash_paise: z.number().int().min(0).max(MAX_PG_INT32),
  counted_cash_paise: z.number().int().min(0).max(MAX_PG_INT32),
  /** Cash received minus refunded and paid out, as staff saw it. If it has changed, the day stays open. */
  seen_net_cash_paise: z.number().int(),
  note: z.string().trim().max(240).nullable().optional(),
});
export type DayCloseInput = z.infer<typeof DayCloseInputSchema>;

export const DayReopenInputSchema = z.strictObject({
  date: DateParamSchema,
  reason: z.string().trim().min(1).max(240),
});
export type DayReopenInput = z.infer<typeof DayReopenInputSchema>;

export const CashOutInputSchema = z.strictObject({
  /** Made by the screen. Sending the same entry twice records it once. */
  id: z.uuid(),
  /** What the cash was for. */
  purpose: z.string().trim().min(1).max(160),
  amount_paise: z.number().int().positive().max(50_000_000),
});
export type CashOutInput = z.infer<typeof CashOutInputSchema>;

export const CancelCashOutInputSchema = z.strictObject({
  reason: z.string().trim().min(1).max(240),
});

export const WriteOffInputSchema = z.strictObject({
  reason: z.string().trim().min(1).max(240),
  /** The amount due that the owner saw. If a payment came in meanwhile, nothing is written off. */
  expected_due_paise: z.number().int().positive().max(MAX_PG_INT32),
});
export type WriteOffInput = z.infer<typeof WriteOffInputSchema>;

/** The typed name or phone. Same limit as the patient directory's search. */
export const PatientSearchInputSchema = z.strictObject({ q: z.string().trim().min(1).max(120) });

export const RefundInvoiceInputSchema = z.strictObject({
  amount_paise: z.number().int().positive().max(50_000_000),
  method: PaymentMethodSchema,
  reason: z.string().trim().min(1).max(240),
  reference: z.string().trim().min(1).max(80).nullable().optional(),
});
export type RefundInvoiceInput = z.infer<typeof RefundInvoiceInputSchema>;

export interface CalculatedLineItem {
  category: LineItemCategory;
  description: string;
  quantity: number;
  unit_price_paise: number;
  gst_bps: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  line_total_paise: number;
  sort_order: number;
}

export interface CalculatedInvoiceTotals {
  line_items: CalculatedLineItem[];
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_paise: number;
}

/**
 * Deterministic integer-paise GST calculation for one line item.
 * Rounds total GST half-up in integer arithmetic (`floor((taxable * bps + 5000) / 10000)`),
 * then splits evenly into CGST + SGST so `cgst + sgst === total_gst` always holds with zero leak.
 */
export function calculateLineItemTotals(item: LineItemInput, sortOrder = 0): CalculatedLineItem {
  const quantity = Math.trunc(item.quantity);
  const unitPricePaise = Math.trunc(item.unit_price_paise);
  const gstBps = Math.trunc(item.gst_bps);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error('quantity must be a positive integer');
  }
  if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0) {
    throw new Error('unit_price_paise must be a non-negative integer');
  }
  if (!Number.isSafeInteger(gstBps) || gstBps < 0 || gstBps > 2800) {
    throw new Error('gst_bps must be an integer between 0 and 2800');
  }

  const taxablePaise = quantity * unitPricePaise;
  if (!Number.isSafeInteger(taxablePaise) || taxablePaise > MAX_PG_INT32) {
    throw new Error('taxable_paise exceeds Postgres int4 range');
  }
  const totalGstPaise = Math.floor((taxablePaise * gstBps + 5000) / 10000);
  const cgstPaise = Math.floor(totalGstPaise / 2);
  const sgstPaise = totalGstPaise - cgstPaise;
  const lineTotalPaise = taxablePaise + cgstPaise + sgstPaise;
  if (!Number.isSafeInteger(lineTotalPaise) || lineTotalPaise > MAX_PG_INT32) {
    throw new Error('line_total_paise exceeds Postgres int4 range');
  }

  return {
    category: item.category,
    description: item.description.trim(),
    quantity,
    unit_price_paise: unitPricePaise,
    gst_bps: gstBps,
    taxable_paise: taxablePaise,
    cgst_paise: cgstPaise,
    sgst_paise: sgstPaise,
    line_total_paise: lineTotalPaise,
    sort_order: sortOrder,
  };
}

/** Deterministic integer-paise rollup across all line items of an invoice. */
export function calculateInvoiceTotals(
  items: readonly LineItemInput[],
  gstMode: GstMode = 'exclusive',
): CalculatedInvoiceTotals {
  const calculated = items.map((item, idx) =>
    gstMode === 'inclusive'
      ? calculateInclusiveLineItem(item, idx)
      : calculateLineItemTotals(item, idx),
  );
  let subtotalPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let totalPaise = 0;

  for (const line of calculated) {
    subtotalPaise += line.taxable_paise;
    cgstPaise += line.cgst_paise;
    sgstPaise += line.sgst_paise;
    totalPaise += line.line_total_paise;
  }

  if (subtotalPaise > MAX_PG_INT32 || totalPaise > MAX_PG_INT32) {
    throw new Error('invoice total exceeds Postgres int4 range');
  }

  return {
    line_items: calculated,
    subtotal_paise: subtotalPaise,
    cgst_paise: cgstPaise,
    sgst_paise: sgstPaise,
    total_paise: totalPaise,
  };
}

/**
 * Reverse-GST calculation for a tax-inclusive gross amount (`quantity * unit_price_paise`).
 * Extracts taxable value + CGST + SGST so `taxable + cgst + sgst === gross` always holds
 * with zero rounding leak.
 */
export function calculateInclusiveLineItem(item: LineItemInput, sortOrder = 0): CalculatedLineItem {
  const quantity = Math.trunc(item.quantity);
  const unitPricePaise = Math.trunc(item.unit_price_paise);
  const gstBps = Math.trunc(item.gst_bps);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error('quantity must be a positive integer');
  }
  if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0) {
    throw new Error('unit_price_paise must be a non-negative integer');
  }
  if (!Number.isSafeInteger(gstBps) || gstBps < 0 || gstBps > 2800) {
    throw new Error('gst_bps must be an integer between 0 and 2800');
  }
  const grossPaise = quantity * unitPricePaise;
  if (!Number.isSafeInteger(grossPaise) || grossPaise > MAX_PG_INT32) {
    throw new Error('line_total_paise exceeds Postgres int4 range');
  }
  if (gstBps === 0) {
    return {
      category: item.category,
      description: item.description.trim(),
      quantity,
      unit_price_paise: unitPricePaise,
      gst_bps: 0,
      taxable_paise: grossPaise,
      cgst_paise: 0,
      sgst_paise: 0,
      line_total_paise: grossPaise,
      sort_order: sortOrder,
    };
  }
  const unitTaxablePaise = Math.floor(
    (unitPricePaise * 10000 + Math.floor((10000 + gstBps) / 2)) / (10000 + gstBps),
  );
  const taxablePaise = quantity * unitTaxablePaise;
  const totalGstPaise = grossPaise - taxablePaise;
  const cgstPaise = Math.floor(totalGstPaise / 2);
  const sgstPaise = totalGstPaise - cgstPaise;
  return {
    category: item.category,
    description: item.description.trim(),
    quantity,
    // Store pre-tax per-unit rate so DB CHECK (taxable_paise = quantity * unit_price_paise) holds.
    unit_price_paise: unitTaxablePaise,
    gst_bps: gstBps,
    taxable_paise: taxablePaise,
    cgst_paise: cgstPaise,
    sgst_paise: sgstPaise,
    line_total_paise: grossPaise,
    sort_order: sortOrder,
  };
}

/** Calculates a single consultation fee invoice with optional GST in exclusive or inclusive mode. */
export function calculateFeeWithGst(
  feePaise: number,
  gstBps: number,
  mode: GstMode,
): CalculatedInvoiceTotals {
  const safeFee = Math.trunc(feePaise);
  const safeBps = Math.trunc(gstBps);
  if (!Number.isSafeInteger(safeBps) || safeBps < 0 || safeBps > 2800) {
    throw new Error('gst_bps must be an integer between 0 and 2800');
  }
  const item: LineItemInput = {
    category: 'consultation',
    description: 'Consultation',
    quantity: 1,
    unit_price_paise: safeFee,
    gst_bps: safeBps,
  };
  return calculateInvoiceTotals([item], mode);
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
] as const;
const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
] as const;

function under100Words(n: number): string {
  if (n < 20) return ONES[n] ?? '';
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o > 0 ? `${TENS[t] ?? ''} ${ONES[o] ?? ''}` : (TENS[t] ?? '');
}

function under1000Words(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (h > 0) parts.push(`${ONES[h] ?? ''} Hundred`);
  if (rem > 0) parts.push(under100Words(rem));
  return parts.join(' ');
}

function indianIntWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const remCrore = n % 10_000_000;
  const lakh = Math.floor(remCrore / 100_000);
  const remLakh = remCrore % 100_000;
  const thousand = Math.floor(remLakh / 1000);
  const rest = remLakh % 1000;
  if (crore > 0) parts.push(`${indianIntWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${under100Words(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${under100Words(thousand)} Thousand`);
  if (rest > 0) parts.push(under1000Words(rest));
  return parts.join(' ');
}

/** Converts integer paise to Indian currency words, e.g. 59000 -> "Rupees Five Hundred Ninety Only". */
export function rupeesInWords(paise: number): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(paise) ? paise : 0));
  const rupees = Math.floor(safe / 100);
  const remPaise = safe % 100;
  if (remPaise === 0) {
    return `Rupees ${indianIntWords(rupees)} Only`;
  }
  return `Rupees ${indianIntWords(rupees)} and ${under100Words(remPaise)} Paise Only`;
}

export interface MethodTotals {
  received_paise: number;
  refunded_paise: number;
  net_paise: number;
}
export type DayTotals = Record<PaymentMethod | 'all', MethodTotals>;

/** Adds up a day's payments and refunds, each on the method it was paid in or paid out by. */
export function calculateDayTotals(
  payments: readonly { method: PaymentMethod; amount_paise: number }[],
  refunds: readonly { method: PaymentMethod; amount_paise: number }[],
): DayTotals {
  const zero = (): MethodTotals => ({ received_paise: 0, refunded_paise: 0, net_paise: 0 });
  const totals: DayTotals = {
    cash: zero(),
    upi: zero(),
    card: zero(),
    other: zero(),
    all: zero(),
  };
  const add = (method: PaymentMethod, key: 'received_paise' | 'refunded_paise', paise: number) => {
    for (const t of [totals[method], totals.all]) {
      t[key] += paise;
      t.net_paise = t.received_paise - t.refunded_paise;
    }
  };
  for (const p of payments) add(p.method, 'received_paise', p.amount_paise);
  for (const r of refunds) add(r.method, 'refunded_paise', r.amount_paise);
  return totals;
}

interface BillMoney {
  status: InvoiceStatus;
  total_paise: number;
  paid_paise: number;
}

/** What is still to collect on a bill. A fully refunded or written-off bill is finished. */
export function amountDuePaise(bill: BillMoney): number {
  return bill.status === 'refunded' || bill.status === 'written_off'
    ? 0
    : Math.max(0, bill.total_paise - bill.paid_paise);
}

/** What was written off a bill. */
export function writtenOffPaise(bill: BillMoney): number {
  return bill.status === 'written_off' ? bill.total_paise - bill.paid_paise : 0;
}

/** Current YYYY-MM-DD in IST (Asia/Kolkata). */
export function todayIstDate(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Formats sequential invoice number, e.g. ("INV", "2026-12-21", 1) -> "INV-20261221-0001". */
export function formatInvoiceNumber(prefix: string, dateStr: string, seqNumber: number): string {
  const cleanPrefix =
    prefix
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '')
      .slice(0, 12) || 'INV';
  const compactDate = dateStr.replaceAll('-', '');
  const seq = String(Math.max(1, Math.trunc(seqNumber))).padStart(4, '0');
  return `${cleanPrefix}-${compactDate}-${seq}`;
}

/** Formats integer paise to INR string without floats, e.g. 50000 -> "₹500", 11850 -> "₹118.50". */
export function formatInrFromPaise(paise: number): string {
  const safe = Number.isFinite(paise) ? Math.trunc(paise) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formatted = rupees.toLocaleString('en-IN');
  const body = rem === 0 ? `₹${formatted}` : `₹${formatted}.${String(rem).padStart(2, '0')}`;
  return negative ? `-${body}` : body;
}

/** Converts integer INR paise into exact decimal rupees string (e.g. 50050 -> "500.50") without float drift. */
export function paiseToDecimalRupees(paise: number): string {
  const safe = Math.max(0, Math.trunc(paise));
  const rupees = Math.floor(safe / 100);
  const rem = safe % 100;
  return `${rupees}.${String(rem).padStart(2, '0')}`;
}

/** Parses a user-entered rupee string (e.g. "500.50") into integer paise without floating-point errors. */
export function parseRupeesToPaise(raw: string): number | null {
  const cleaned = raw.trim().replaceAll(',', '');
  if (!cleaned) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const whole = Number(match[1]);
  const fracStr = (match[2] ?? '').padEnd(2, '0');
  const frac = fracStr ? Number(fracStr) : 0;
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  const total = whole * 100 + frac;
  return Number.isSafeInteger(total) ? total : null;
}

/** Formats GST basis points to percentage label, e.g. 1800 -> "18%", 250 -> "2.5%". */
export function formatGstPercent(gstBps: number): string {
  const bps = Math.max(0, Math.trunc(gstBps));
  const whole = Math.floor(bps / 100);
  const rem = bps % 100;
  if (rem === 0) return `${whole}%`;
  const frac = String(rem).padStart(2, '0').replace(/0+$/, '');
  return `${whole}.${frac}%`;
}

/** Builds a static NPCI UPI payment URI (`upi://pay?...`) using exact integer-derived INR amount. */
export function buildUpiUri(params: {
  vpa: string;
  payeeName: string;
  amountPaise: number;
  transactionNote: string;
  transactionRef?: string;
}): string | null {
  const vpa = params.vpa.trim();
  if (!vpa || !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(vpa)) return null;
  const amount = Math.max(0, Math.trunc(params.amountPaise));
  if (amount <= 0) return null;

  const query = new URLSearchParams({
    pa: vpa,
    // Without a name the payer's app shows the UPI ID and the bank's own name for it.
    ...(params.payeeName.trim() ? { pn: params.payeeName.trim().slice(0, 60) } : {}),
    am: paiseToDecimalRupees(amount),
    cu: 'INR',
    tn: params.transactionNote.trim().slice(0, 60),
  });
  if (params.transactionRef?.trim()) {
    query.set('tr', params.transactionRef.trim().slice(0, 35));
  }
  return `upi://pay?${query.toString()}`;
}

/** Formula-safe CSV cell escaper for daily ledger export. */
export function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replaceAll('"', '""')}"`;
}
