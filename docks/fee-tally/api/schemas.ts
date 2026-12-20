import { z } from 'zod';

export const FeeStatusSchema = z.enum(['cash', 'upi', 'due']);
export type FeeStatus = z.infer<typeof FeeStatusSchema>;

export const DateParamSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

export const RecordFeeInputSchema = z.strictObject({
  encounter_id: z.uuid(),
  fee_status: FeeStatusSchema,
  amount_paise: z.number().int().min(0).max(5_000_000),
  upi_reference: z.string().trim().min(1).max(80).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
});
export type RecordFeeInput = z.infer<typeof RecordFeeInputSchema>;

export const DayCloseInputSchema = z.strictObject({
  date: DateParamSchema.optional(),
});
export type DayCloseInput = z.infer<typeof DayCloseInputSchema>;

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
  const rupees = Math.floor(safe / 100);
  const rem = Math.abs(safe % 100);
  const formatted = rupees.toLocaleString('en-IN');
  return rem === 0 ? `₹${formatted}` : `₹${formatted}.${String(rem).padStart(2, '0')}`;
}

/** Deterministic receipt code for a paid visit tally row. */
export function makeReceiptNumber(dateStr: string, encounterId: string): string {
  const compact = dateStr.replaceAll('-', '');
  const suffix = encounterId.replaceAll('-', '').slice(0, 6).toUpperCase();
  return `FT-${compact}-${suffix}`;
}
