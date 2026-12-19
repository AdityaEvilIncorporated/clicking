import { z } from 'zod';
import { NonEmptyStringSchema, TimestampSchema, UuidSchema } from './common';

export const ClinicSchema = z.strictObject({
  id: UuidSchema,
  name: NonEmptyStringSchema,
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'slug must be kebab-case'),
  city: NonEmptyStringSchema.nullable(),
  state: NonEmptyStringSchema.nullable(),
  timezone: z.literal('Asia/Kolkata'),
  /** All clinic data stays in Mumbai (AGENTS A1.4). */
  data_region: z.literal('ap-south-1'),
  created_at: TimestampSchema,
});
export type Clinic = z.infer<typeof ClinicSchema>;
