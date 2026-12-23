import {
  DurationSchema,
  FrequencySchema,
  NonEmptyStringSchema,
  RouteSchema,
  RxDraftSchema,
  UuidSchema,
  type Duration,
  type Frequency,
  type Route,
  type RxDraft,
} from '@clinic-os/schemas';
import { z } from 'zod';

/**
 * Medication row stored in a reusable Rx protocol template.
 * Clinical safety (AGENTS A1.3): unspoken or optional fields stay strictly `null` —
 * defaults are NEVER invented (no assumed dose, frequency, duration, or salt).
 */
export const TemplateMedicationSchema = z
  .strictObject({
    brand: NonEmptyStringSchema.max(120).nullable().default(null),
    generic_salt: NonEmptyStringSchema.max(160).nullable().default(null),
    dose: NonEmptyStringSchema.max(60).nullable().default(null),
    frequency: FrequencySchema.nullable().default(null),
    duration: DurationSchema.nullable().default(null),
    route: RouteSchema.nullable().default(null),
    instructions: NonEmptyStringSchema.max(160).nullable().default(null),
  })
  .refine((m) => m.brand !== null || m.generic_salt !== null, {
    message: 'a medication needs a brand or a generic_salt',
    path: ['brand'],
  });
export type TemplateMedication = z.infer<typeof TemplateMedicationSchema>;

export const TemplateFollowUpSchema = z.strictObject({
  after_days: z.number().int().positive().max(365).nullable().default(null),
  condition: NonEmptyStringSchema.max(160).nullable().default(null),
});
export type TemplateFollowUp = z.infer<typeof TemplateFollowUpSchema>;

const StringListSchema = z.array(NonEmptyStringSchema.max(200)).max(20).default([]);

export const TemplateCreateInputSchema = z.strictObject({
  name: NonEmptyStringSchema.max(120),
  tag: NonEmptyStringSchema.max(60).default('General'),
  chief_complaints: StringListSchema,
  diagnosis: StringListSchema,
  advice: StringListSchema,
  medications: z.array(TemplateMedicationSchema).max(30).default([]),
  follow_up: TemplateFollowUpSchema.nullable().default(null),
});
export type TemplateCreateInput = z.infer<typeof TemplateCreateInputSchema>;

export const TemplateUpdateInputSchema = z
  .strictObject({
    name: NonEmptyStringSchema.max(120).optional(),
    tag: NonEmptyStringSchema.max(60).optional(),
    chief_complaints: z.array(NonEmptyStringSchema.max(200)).max(20).optional(),
    diagnosis: z.array(NonEmptyStringSchema.max(200)).max(20).optional(),
    advice: z.array(NonEmptyStringSchema.max(200)).max(20).optional(),
    medications: z.array(TemplateMedicationSchema).max(30).optional(),
    follow_up: TemplateFollowUpSchema.nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'at least one field must be provided for update',
  });
export type TemplateUpdateInput = z.infer<typeof TemplateUpdateInputSchema>;

export const FormularyAddInputSchema = z.strictObject({
  drug_id: UuidSchema,
});
export type FormularyAddInput = z.infer<typeof FormularyAddInputSchema>;

export const IdParamSchema = UuidSchema;

export interface TemplateRecord {
  id: string;
  clinic_id: string;
  created_by: string | null;
  name: string;
  tag: string;
  chief_complaints: string[];
  diagnosis: string[];
  advice: string[];
  medications: TemplateMedication[];
  follow_up: TemplateFollowUp | null;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FormularyItem {
  id: string;
  drug_id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
  use_count: number;
  last_used_at: string | null;
}

export interface DrugSearchResult {
  id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
}

/**
 * Converts a stored template into an `RxDraft` payload ready to apply into `/consult`.
 * Leaves `source_quote`, `confidence`, and every unspecified medication field as `null`.
 */
export function templateToRxDraft(
  template: Pick<
    TemplateRecord,
    'chief_complaints' | 'diagnosis' | 'advice' | 'medications' | 'follow_up'
  >,
): RxDraft {
  const draft: RxDraft = {
    audio_quality: null,
    chief_complaints: template.chief_complaints.map((text) => ({
      text,
      source_quote: null,
      confidence: null,
    })),
    diagnosis: template.diagnosis.map((text) => ({
      text,
      certainty: null,
      source_quote: null,
      confidence: null,
    })),
    investigations: [],
    advice: template.advice.map((text) => ({
      text,
      source_quote: null,
    })),
    medications: template.medications.map((m) => ({
      brand: m.brand ?? null,
      generic_salt: m.generic_salt ?? null,
      dose: m.dose ?? null,
      frequency: (m.frequency ?? null) as Frequency | null,
      duration: (m.duration ?? null) as Duration | null,
      route: (m.route ?? null) as Route | null,
      instructions: m.instructions ?? null,
      source_quote: null,
      confidence: null,
    })),
    prior_meds_mentioned_not_prescribed: [],
    follow_up:
      template.follow_up &&
      (template.follow_up.after_days !== null || template.follow_up.condition !== null)
        ? {
            after_days: template.follow_up.after_days ?? null,
            condition: template.follow_up.condition ?? null,
            source_quote: null,
          }
        : null,
  };
  return RxDraftSchema.parse(draft);
}

/** Formats a duration object concisely (`5d`, `2w`, `1m`, or `Continue`). */
export function formatDurationShort(duration: Duration | null): string | null {
  if (!duration) return null;
  if (duration === 'CONTINUE') return 'Continue';
  const unitChar = duration.unit === 'days' ? 'd' : duration.unit === 'weeks' ? 'w' : 'm';
  return `${duration.value}${unitChar}`;
}

/** Formats a single medication concisely for protocol cards without inventing missing fields. */
export function formatMedicationSummary(med: TemplateMedication): string {
  const label = med.brand ?? med.generic_salt ?? 'Medicine';
  const parts: string[] = [];
  if (med.frequency) parts.push(med.frequency);
  if (med.instructions) parts.push(med.instructions);
  const dur = formatDurationShort(med.duration);
  if (dur) parts.push(dur);
  if (parts.length === 0) return label;
  return `${label} (${parts.join(' · ')})`;
}

/** Builds the concise protocol card summary line matching Stitch A5. */
export function formatTemplateSummary(
  template: Pick<TemplateRecord, 'medications' | 'advice'>,
): string {
  const items = [
    ...template.medications.map(formatMedicationSummary),
    ...template.advice.slice(0, 1),
  ];
  return items.length > 0 ? items.join(', ') : 'No medicines added yet';
}
