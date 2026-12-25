import { RxDraftSchema } from '@clinic-os/schemas';
import { z } from 'zod';
import { CHECKED_FIELDS } from './support';
import { SPEAKERS } from './transcript';

/*
 * What the scribe stores in prescriptions.ai_draft_rx (T-021). `rx` is the RxDraft the consult
 * screen starts from; `review[i]` explains rx.medications[i] (same index). No transcript, audio or
 * removed values are kept here: only the draft, scores, ids and field names.
 */

export const SCRIBE_DRAFT_VERSION = 1 as const;

export const ReviewStatusSchema = z.enum(['GREEN', 'AMBER', 'RED']);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

/** Why a row is not GREEN. */
export const ReviewFlagSchema = z.enum([
  /** source_quote overlap with the transcript < 70%: doctor must confirm or delete. */
  'UNGROUNDED',
  /**
   * One-step reading: the quote is the model's own account of the recording and there is no
   * transcript to check it against. The doctor confirms or removes the row.
   */
  'QUOTE_UNCHECKED',
  /** No drug master candidate at all. */
  'NOT_IN_MASTER',
  /** Best master match is AMBER or RED: doctor picks from the candidates. */
  'LOW_MATCH',
  /** A number the doctor did not say was removed (see `removed`). */
  'VALUE_REMOVED',
  /** A required field is still empty (see `needs_doctor_input`). */
  'NEEDS_INPUT',
  /** A blocking safety alert (allergy, max dose) points at this row. */
  'SAFETY_BLOCK',
  /** A warning safety alert (duplicate salt, paediatric weight) points at this row. */
  'SAFETY_WARN',
]);
export type ReviewFlag = z.infer<typeof ReviewFlagSchema>;

export const NeedsInputFieldSchema = z.enum(['drug', ...CHECKED_FIELDS]);
export type NeedsInputField = z.infer<typeof NeedsInputFieldSchema>;

export const CandidateSchema = z.strictObject({
  drug_id: z.string().nullable(),
  brand: z.string().min(1),
  generic_salt: z.string().nullable(),
  score: z.number().min(0).max(1),
  band: ReviewStatusSchema,
});
export type Candidate = z.infer<typeof CandidateSchema>;

export const MedReviewSchema = z.strictObject({
  status: ReviewStatusSchema,
  flags: z.array(ReviewFlagSchema),
  grounding: z.strictObject({
    overlap: z.number().min(0).max(1),
    speaker: z.enum(SPEAKERS),
  }),
  needs_doctor_input: z.array(NeedsInputFieldSchema),
  removed: z.array(z.enum(CHECKED_FIELDS)),
  /** The auto-selected master drug (GREEN only); otherwise null and the doctor picks. */
  match: CandidateSchema.nullable(),
  /** Top 3 master candidates, best first. */
  candidates: z.array(CandidateSchema).max(3),
});
export type MedReview = z.infer<typeof MedReviewSchema>;

export const SafetyAlertSchema = z.strictObject({
  code: z.enum([
    'ALLERGY',
    'MAX_DAILY_DOSE',
    'DUPLICATE_SALT',
    'PEDIATRIC_WEIGHT_MISSING',
    'NOT_CHECKED',
    'SCHEDULE_H1',
    'SCHEDULE_X',
  ]),
  severity: z.enum(['block', 'warn', 'info']),
  /** Indexes into rx.medications. */
  indexes: z.array(z.number().int().min(0)),
  salt: z.string().optional(),
  allergen: z.string().optional(),
  total_mg: z.number().optional(),
  limit_mg: z.number().optional(),
  not_checked: z.array(z.enum(['allergy', 'dose', 'schedule', 'same_medicine'])).optional(),
  names: z.array(z.string()).optional(),
});

export const ScribeDraftSchema = z
  .strictObject({
    version: z.literal(SCRIBE_DRAFT_VERSION),
    rx: RxDraftSchema,
    review: z.array(MedReviewSchema),
    alerts: z.array(SafetyAlertSchema),
    /** Rows the model put in medications but a non-doctor said: moved to prior meds. */
    moved_to_prior_meds: z.number().int().min(0),
    /** True only if the draft could be approved unchanged (never with a RED row or a block alert). */
    approvable_as_is: z.boolean(),
    provider: z.string().min(1),
  })
  .refine((d) => d.review.length === d.rx.medications.length, {
    message: 'one review entry per medication',
    path: ['review'],
  });
export type ScribeDraft = z.infer<typeof ScribeDraftSchema>;
