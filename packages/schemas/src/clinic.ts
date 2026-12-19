import { z } from 'zod';
import { NonEmptyStringSchema, TimestampSchema, UuidSchema } from './common';

export const ClinicSchema = z.strictObject({
  id: UuidSchema,
  name: NonEmptyStringSchema,
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'slug must be kebab-case'),
  city: NonEmptyStringSchema.nullable(),
  state: NonEmptyStringSchema.nullable(),
  timezone: z.literal('Asia/Kolkata'),
  /**
   * All clinic data stays in India (AGENTS A1.4): Mumbai-region providers only (D-018, D-019).
   * No other region is allowed.
   */
  data_region: z.enum(['ap-mumbai-1', 'ap-hyderabad-1']),
  created_at: TimestampSchema,
});
export type Clinic = z.infer<typeof ClinicSchema>;
