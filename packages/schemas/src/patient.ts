import { z } from 'zod';
import {
  NonEmptyStringSchema,
  PhoneSchema,
  SexSchema,
  TimestampSchema,
  UuidSchema,
} from './common';

export const AllergySchema = z.strictObject({
  /** Drug, salt or class as recorded, e.g. "Penicillin". Matched deterministically, never by an LLM. */
  substance: NonEmptyStringSchema,
  reaction: NonEmptyStringSchema.nullable(),
  severity: z.enum(['mild', 'moderate', 'severe']).nullable(),
});
export type Allergy = z.infer<typeof AllergySchema>;

/** ABHA number: 14 digits, dashes optional (XX-XXXX-XXXX-XXXX). */
export const AbhaNumberSchema = z
  .string()
  .regex(/^\d{2}-?\d{4}-?\d{4}-?\d{4}$/, 'ABHA number must be 14 digits');

/**
 * A patient belongs to one clinic. `phone` is NOT unique: family members share it,
 * so look patients up by phone and pick from the list.
 */
export const PatientSchema = z.strictObject({
  id: UuidSchema,
  clinic_id: UuidSchema,
  patient_number: z.number().int().positive().optional(),
  patient_code: z
    .string()
    .regex(/^[A-Z0-9]{1,6}-[0-9]{4,}$/)
    .optional(),
  phone: PhoneSchema,
  full_name: NonEmptyStringSchema,
  age_years: z.number().int().min(0).max(130).nullable(),
  sex: SexSchema.nullable(),
  weight_kg: z.number().positive().max(400).nullable(),
  abha_number: AbhaNumberSchema.nullable(),
  allergies: z.array(AllergySchema),
  created_at: TimestampSchema,
});
export type Patient = z.infer<typeof PatientSchema>;
