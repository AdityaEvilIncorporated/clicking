import { z } from 'zod';
import { ConfidenceSchema, NonEmptyStringSchema } from './common';

/*
 * Prescription draft contracts (docs/04-llm-pipeline.md, adjusted to MASTER-PLAN §2).
 *
 * Clinical-safety rule (AGENTS A1.3): the scribe is extractive only. Any value the
 * doctor did not say aloud is `null`, never guessed and never an empty string.
 * RxDraftSchema accepts nulls; ApprovableRxSchema rejects a null generic_salt, dose,
 * frequency or duration, so `Approve, Print & Send` stays disabled until the doctor fills
 * them. generic_salt is required because the deterministic allergy and duplicate-salt
 * checks (T-008) cannot run on a medicine whose salt is unknown.
 */

/** Short codes used on Indian prescriptions. */
export const FrequencyCodeSchema = z.enum([
  'OD',
  'BD',
  'TDS',
  'QID',
  'HS',
  'SOS',
  'STAT',
  'Q4H',
  'Q6H',
  'Q8H',
  'Q12H',
  'ALT_DAY',
  'WEEKLY',
  'MONTHLY',
]);

/** A frequency code, or a daily pattern such as `1-0-1` or `1-1-1-1` (halves allowed: `0.5-0-0.5`). */
export const FrequencySchema = z.union([
  FrequencyCodeSchema,
  z
    .string()
    .regex(
      /^\d+(\.5)?(-\d+(\.5)?){2,3}$/,
      'frequency must be a code (OD, BD, …) or a pattern like 1-0-1',
    ),
]);
export type Frequency = z.infer<typeof FrequencySchema>;

export const FixedDurationSchema = z.strictObject({
  value: z.number().int().positive().max(365),
  unit: z.enum(['days', 'weeks', 'months']),
});
/** A fixed course, or `CONTINUE` for long-term medicines the doctor said to continue until review. */
export const DurationSchema = z.union([FixedDurationSchema, z.literal('CONTINUE')]);
export type Duration = z.infer<typeof DurationSchema>;

export const RouteSchema = z.enum([
  'oral',
  'topical',
  'inhalation',
  'nasal',
  'ophthalmic',
  'otic',
  'sublingual',
  'rectal',
  'vaginal',
  'intramuscular',
  'intravenous',
  'subcutaneous',
]);
export type Route = z.infer<typeof RouteSchema>;

/** Fields the doctor must supply before approval when the scribe left them null. */
export const RX_REQUIRED_FOR_APPROVAL = ['generic_salt', 'dose', 'frequency', 'duration'] as const;
export type RxRequiredField = (typeof RX_REQUIRED_FOR_APPROVAL)[number];

const rxDrugShape = {
  /** Brand as spoken or chosen, e.g. "Dolo 650". */
  brand: NonEmptyStringSchema.nullable(),
  /** Generic salt(s), e.g. "Paracetamol 650 mg". Filled from the drug master, not by the LLM. */
  generic_salt: NonEmptyStringSchema.nullable(),
  /** Amount per administration, e.g. "1 tablet", "5 ml". */
  dose: NonEmptyStringSchema.nullable(),
  frequency: FrequencySchema.nullable(),
  duration: DurationSchema.nullable(),
  route: RouteSchema.nullable(),
  /** e.g. "after food". */
  instructions: NonEmptyStringSchema.nullable(),
  /** Verbatim words from the consultation that support this row. Null for rows the doctor typed. */
  source_quote: NonEmptyStringSchema.nullable(),
  confidence: ConfidenceSchema.nullable(),
};

const hasName = (d: { brand: string | null; generic_salt: string | null }): boolean =>
  d.brand !== null || d.generic_salt !== null;
const nameIssue = { message: 'a medicine needs a brand or a generic_salt', path: ['brand'] };

/** One medicine row in a draft. Every field may be null where it was not spoken. */
export const RxDraftDrugSchema = z.strictObject(rxDrugShape).refine(hasName, nameIssue);
export type RxDraftDrug = z.infer<typeof RxDraftDrugSchema>;

/** One medicine row ready for approval: generic_salt, dose, frequency and duration are present. */
export const ApprovableRxDrugSchema = z
  .strictObject({
    ...rxDrugShape,
    generic_salt: NonEmptyStringSchema,
    dose: NonEmptyStringSchema,
    frequency: FrequencySchema,
    duration: DurationSchema,
  })
  .refine(hasName, nameIssue);
export type ApprovableRxDrug = z.infer<typeof ApprovableRxDrugSchema>;

const quotedText = z.strictObject({
  text: NonEmptyStringSchema,
  source_quote: NonEmptyStringSchema.nullable(),
  confidence: ConfidenceSchema.nullable(),
});

export const ComplaintSchema = quotedText;
export const DiagnosisSchema = z.strictObject({
  text: NonEmptyStringSchema,
  /** Only what the doctor said; the AI never proposes a diagnosis. */
  certainty: z.enum(['provisional', 'confirmed']).nullable(),
  source_quote: NonEmptyStringSchema.nullable(),
  confidence: ConfidenceSchema.nullable(),
});
export const InvestigationSchema = z.strictObject({
  name: NonEmptyStringSchema,
  source_quote: NonEmptyStringSchema.nullable(),
});
export const AdviceSchema = z.strictObject({
  text: NonEmptyStringSchema,
  source_quote: NonEmptyStringSchema.nullable(),
});
/** Medicines a patient or relative mentioned. Never copied into `medications`. */
export const PriorMedSchema = z.strictObject({
  name: NonEmptyStringSchema,
  source_quote: NonEmptyStringSchema.nullable(),
});
export const FollowUpSchema = z.strictObject({
  after_days: z.number().int().positive().max(365).nullable(),
  condition: NonEmptyStringSchema.nullable(),
  source_quote: NonEmptyStringSchema.nullable(),
});

const rxShape = {
  chief_complaints: z.array(ComplaintSchema),
  diagnosis: z.array(DiagnosisSchema),
  investigations: z.array(InvestigationSchema),
  advice: z.array(AdviceSchema),
  prior_meds_mentioned_not_prescribed: z.array(PriorMedSchema),
  follow_up: FollowUpSchema.nullable(),
};

/** What the scribe (or a doctor mid-edit) produces. Nulls allowed; extra keys rejected. */
export const RxDraftSchema = z.strictObject({
  ...rxShape,
  audio_quality: z.enum(['ok', 'noisy', 'incomplete']).nullable(),
  medications: z.array(RxDraftDrugSchema),
});
export type RxDraft = z.infer<typeof RxDraftSchema>;

/** A prescription the doctor may approve: every medicine has generic_salt, dose, frequency and duration. */
export const ApprovableRxSchema = z.strictObject({
  ...rxShape,
  audio_quality: z.enum(['ok', 'noisy', 'incomplete']).nullable(),
  medications: z.array(ApprovableRxDrugSchema),
});
export type ApprovableRx = z.infer<typeof ApprovableRxSchema>;

export interface MissingRxField {
  /** Index into `medications`. */
  index: number;
  field: RxRequiredField;
}

/**
 * Deterministic list of the cells that block approval (for the soft-red `Select dose ▾` cells).
 * Empty means the draft's medicines are complete; ApprovableRxSchema is still the gate.
 */
export function missingForApproval(draft: RxDraft): MissingRxField[] {
  const missing: MissingRxField[] = [];
  draft.medications.forEach((drug, index) => {
    for (const field of RX_REQUIRED_FOR_APPROVAL) {
      if (drug[field] === null) missing.push({ index, field });
    }
  });
  return missing;
}
