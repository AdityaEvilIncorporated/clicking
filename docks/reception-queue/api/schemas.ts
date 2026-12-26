import {
  AllergySchema,
  NOTICE_NOT_REPORTED,
  consentStanding,
  LanguageSchema,
  PhoneSchema,
  SexSchema,
  UuidSchema,
  VitalsSchema,
  type Consent,
} from '@clinic-os/schemas';
import { z } from 'zod';

export const FeeStatusSchema = z.enum(['upi', 'cash', 'due']);
export type FeeStatus = z.infer<typeof FeeStatusSchema>;

/** How the fee is paid at check-in. `split` is part cash, part UPI (T-120), or only part of the fee. */
export const CheckInPaymentSchema = z.enum(['upi', 'cash', 'split', 'due']);
export type CheckInPayment = z.infer<typeof CheckInPaymentSchema>;

/** What came in by each method, in whole paise. Less than the fee is a part payment (T-142). */
export const FeeSplitSchema = z.strictObject({
  cash_paise: z.number().int().min(0).max(5_000_000),
  upi_paise: z.number().int().min(0).max(5_000_000),
});
export type FeeSplit = z.infer<typeof FeeSplitSchema>;

/** Amounts come with a split and only then, and add up to no more than the fee (plus GST if applied). */
const splitFits = (v: {
  fee_status: CheckInPayment;
  fee_amount_paise?: number | undefined;
  fee_split?: FeeSplit | undefined;
  apply_gst?: boolean | undefined;
  gst_bps?: number | undefined;
}): boolean => {
  if (v.fee_status !== 'split') return v.fee_split === undefined;
  if (!v.fee_split) return false;
  const paid = v.fee_split.cash_paise + v.fee_split.upi_paise;
  if (paid <= 0) return false;
  if (v.fee_amount_paise === undefined) return true;
  const maxGst = v.apply_gst
    ? Math.floor((v.fee_amount_paise * (v.gst_bps ?? 2800) + 5000) / 10000)
    : 0;
  return paid <= v.fee_amount_paise + maxGst;
};
const SPLIT_MESSAGE = {
  message: 'A split needs an amount, and not more than the fee',
  path: ['fee_split'],
};

/**
 * What the patient answered at this check-in. null or left out: they were not asked, or did not
 * answer. That writes nothing, so what they said before stands (T-093).
 */
export const ConsentInputSchema = z.strictObject({
  ambient_recording: z.boolean().nullable().default(null),
  whatsapp_rx: z.boolean().nullable().default(null),
  language: LanguageSchema.default('en'),
  /** The notice on the screen. Left out, the answer is saved but never counts as an agreement. */
  notice_version: z.string().trim().min(1).max(40).default(NOTICE_NOT_REPORTED),
});

export const NewPatientInputSchema = z.strictObject({
  phone: z.string().trim().min(8).max(20),
  full_name: z.string().trim().min(1).max(120),
  age_years: z.number().int().min(0).max(130).nullable().default(null),
  sex: SexSchema.nullable().default(null),
  allergies: z.array(AllergySchema).default([]),
});

export const CheckInInputSchema = z
  .strictObject({
    /** Made by the screen for each new check-in. Sending it twice makes one visit and one payment. */
    request_id: UuidSchema.optional(),
    patient_id: UuidSchema.optional(),
    new_patient: NewPatientInputSchema.optional(),
    doctor_id: UuidSchema.nullable().optional(),
    vitals: VitalsSchema.optional(),
    /** A returning patient's whole list, sent only when it was changed. See keepAllergyDetails. */
    allergies: z.array(AllergySchema).optional(),
    /** The names the form showed when the patient was picked. Only these can be removed. */
    allergies_shown: z.array(z.string()).max(100).optional(),
    fee_status: CheckInPaymentSchema.default('due'),
    fee_amount_paise: z.number().int().min(0).max(5_000_000).default(50_000),
    fee_split: FeeSplitSchema.optional(),
    apply_gst: z.boolean().optional(),
    gst_bps: z.number().int().min(0).max(2800).optional(),
    consent: ConsentInputSchema,
  })
  .refine((v) => Boolean(v.patient_id) !== Boolean(v.new_patient), {
    message: 'Provide either patient_id or new_patient',
    path: ['patient_id'],
  })
  .refine(splitFits, SPLIT_MESSAGE);

export const ReorderQueueInputSchema = z.strictObject({
  ordered_encounter_ids: z.array(UuidSchema).min(1).max(200),
});

export const CallNextInputSchema = z.strictObject({
  doctor_id: UuidSchema.optional(),
});

/** The fee of a visit already in the queue. Without an amount, it is the one on record. */
export const UpdateFeeInputSchema = z
  .strictObject({
    fee_status: CheckInPaymentSchema,
    fee_amount_paise: z.number().int().min(0).max(5_000_000).optional(),
    /** What the screen said the patient owes. If that is no longer so, nothing is saved. */
    owed_paise: z.number().int().min(0).optional(),
    fee_split: FeeSplitSchema.optional(),
    apply_gst: z.boolean().optional(),
    gst_bps: z.number().int().min(0).max(2800).optional(),
  })
  .refine(splitFits, SPLIT_MESSAGE);

/** Normalizes 10-digit Indian mobile numbers (e.g. `98201 44120`) to E.164 `+919820144120`. */
export function normalizePatientPhone(raw: string): string | null {
  const compact = raw.replace(/[\s\-()]/g, '');
  const digitsOnly = compact.startsWith('+') ? compact.slice(1) : compact;
  if (!/^\d{8,15}$/.test(digitsOnly)) return null;
  let normalized = compact;
  if (/^[6-9]\d{9}$/.test(compact)) {
    normalized = `+91${compact}`;
  } else if (/^91[6-9]\d{9}$/.test(compact)) {
    normalized = `+${compact}`;
  } else if (/^0[6-9]\d{9}$/.test(compact)) {
    normalized = `+91${compact.slice(1)}`;
  }
  const parsed = PhoneSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

/** Text typed into the front desk search: same limit as the patient directory's search. */
export const PatientSearchTextSchema = z.string().trim().max(120);

/** Formats integer token_number (e.g. 12) as `A-12`. */
export function formatTokenLabel(tokenNumber: number, prefix = 'A'): string {
  return `${prefix}-${String(tokenNumber).padStart(2, '0')}`;
}

/**
 * Deterministic DPDP gate (D-004): a consultation may record audio only when the latest
 * `ambient_recording` consent row for the patient is an agreement to the notice in use.
 */
export function isRecordingConsentGranted(
  latestConsent: Pick<Consent, 'granted' | 'notice_version'> | null | undefined,
): boolean {
  return consentStanding(latestConsent) === 'agreed';
}
