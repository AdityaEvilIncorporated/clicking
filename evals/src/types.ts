import { z } from 'zod';
import { RxDraftSchema } from '@clinic-os/schemas';

/*
 * Gold-case format (T-007). One JSON file per case in evals/cases/.
 * Every case is synthetic (D-004): invented consultations, no real patients or audio.
 * `expected` is the RxDraft the scribe should produce from `transcript`:
 *   - unspoken values are null (AGENTS A1.3);
 *   - generic_salt is null on every medicine (salt comes from the drug master, D-007);
 *   - every source_quote is copied verbatim from one transcript turn.
 */

export const SpeakerSchema = z.enum(['doctor', 'patient', 'relative', 'assistant']);
export type Speaker = z.infer<typeof SpeakerSchema>;

export const TurnSchema = z.strictObject({
  speaker: SpeakerSchema,
  text: z.string().trim().min(1),
});
export type Turn = z.infer<typeof TurnSchema>;

export const CaseTagSchema = z.enum([
  'routine',
  'unspoken-dose',
  'prior-meds',
  'brand-mishearing',
  'fdc-duplicate',
  'change-of-mind',
  'relative-suggests',
  'negation',
  'noisy-audio',
  'chit-chat',
  'continue-meds',
  'advice-only',
  'pediatric',
]);
export type CaseTag = z.infer<typeof CaseTagSchema>;

export const SpecialtySchema = z.enum([
  'gp',
  'pediatrics',
  'cardio-diabetes',
  'obgyn',
  'derm',
  'ent',
  'ortho',
  'gastro',
]);

export const GoldCaseSchema = z.strictObject({
  id: z.string().regex(/^c\d{3}$/, 'case id must look like c001'),
  synthetic: z.literal(true),
  title: z.string().trim().min(1),
  specialty: SpecialtySchema,
  tags: z.array(CaseTagSchema).min(1),
  transcript: z.array(TurnSchema).min(1),
  expected: RxDraftSchema,
});
export type GoldCase = z.infer<typeof GoldCaseSchema>;

/** Brands the doctor uses (stands in for the doctor's top-100 formulary given to the model). */
export const FormularySchema = z.strictObject({
  synthetic: z.literal(true),
  brands: z.array(z.string().trim().min(1)).min(1),
});
export type Formulary = z.infer<typeof FormularySchema>;
