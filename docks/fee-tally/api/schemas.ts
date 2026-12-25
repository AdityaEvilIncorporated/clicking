import { z } from 'zod';

export const MAX_PG_INT32 = 2_147_483_647;

export const UuidParamSchema = z.uuid();

export const FeeStatusSchema = z.enum(['cash', 'upi', 'due']);
export type FeeStatus = z.infer<typeof FeeStatusSchema>;

export const DateParamSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

export const RecordFeeInputSchema = z.strictObject({
  encounter_id: z.uuid(),
  fee_status: FeeStatusSchema,
  amount_paise: z.number().int().min(0).max(5_000_000),
  upi_reference: z.string().trim().min(1).max(80).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
  /** The status staff saw. If someone else changed the visit meanwhile, nothing is recorded. */
  seen_status: FeeStatusSchema.optional(),
});
export type RecordFeeInput = z.infer<typeof RecordFeeInputSchema>;

export const DayCloseInputSchema = z.strictObject({
  date: DateParamSchema,
  opening_cash_paise: z.number().int().min(0).max(MAX_PG_INT32),
  counted_cash_paise: z.number().int().min(0).max(MAX_PG_INT32),
  /** Cash received minus paid out, as staff saw it. If it has changed, the day stays open. */
  seen_cash_paise: z.number().int(),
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

/** Parses typed rupees ("500", "1,250.50") into integer paise without floats. Null if invalid. */
export function parseRupeesToPaise(raw: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw.trim().replaceAll(',', ''));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** Current YYYY-MM-DD in IST (Asia/Kolkata). */
export function todayIstDate(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Formats integer paise to INR string without floats, e.g. 50000 -> "₹500". */
export function formatInrFromPaise(paise: number): string {
  const safe = Number.isFinite(paise) ? Math.round(paise) : 0;
  const sign = safe < 0 ? '-' : '';
  const rupees = Math.floor(Math.abs(safe) / 100);
  const rem = Math.abs(safe % 100);
  const formatted = rupees.toLocaleString('en-IN');
  return rem === 0
    ? `${sign}₹${formatted}`
    : `${sign}₹${formatted}.${String(rem).padStart(2, '0')}`;
}

/** Deterministic receipt code for a paid visit tally row. */
export function makeReceiptNumber(dateStr: string, encounterId: string): string {
  const compact = dateStr.replaceAll('-', '');
  const suffix = encounterId.replaceAll('-', '').slice(0, 6).toUpperCase();
  return `FT-${compact}-${suffix}`;
}
