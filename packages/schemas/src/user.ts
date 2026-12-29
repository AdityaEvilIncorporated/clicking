import { z } from 'zod';
import { NonEmptyStringSchema, TimestampSchema, UuidSchema } from './common';

export const UserSchema = z.strictObject({
  id: UuidSchema,
  email: z.email(),
  full_name: NonEmptyStringSchema,
  is_super_admin: z.boolean(),
  created_at: TimestampSchema,
});
export type User = z.infer<typeof UserSchema>;

export const RoleSchema = z.enum(['owner', 'doctor', 'receptionist', 'nurse', 'lab']);
export type Role = z.infer<typeof RoleSchema>;

/** Mandatory NMC/IMC fields printed on every prescription. */
export const DoctorProfileSchema = z.strictObject({
  registration_number: NonEmptyStringSchema,
  council: NonEmptyStringSchema,
  qualifications: z.array(NonEmptyStringSchema).min(1),
  specialty: NonEmptyStringSchema.nullable(),
  cabin: NonEmptyStringSchema.max(40).nullable().optional(),
  signature_url: z.url().nullable(),
});
export type DoctorProfile = z.infer<typeof DoctorProfileSchema>;

/** Per-clinic prefix for human-readable Patient IDs (e.g. P -> P-0001, SHC -> SHC-0001). */
export const PatientIdPrefixSchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{1,6}$/, 'Use 1 to 6 letters or numbers, such as P or SHC'));

export const MembershipSchema = z
  .strictObject({
    id: UuidSchema,
    clinic_id: UuidSchema,
    user_id: UuidSchema,
    role: RoleSchema,
    doctor_profile: DoctorProfileSchema.nullable(),
    active: z.boolean(),
    created_at: TimestampSchema,
  })
  .refine((m) => m.role !== 'doctor' || m.doctor_profile !== null, {
    message: 'a doctor membership needs a doctor_profile',
    path: ['doctor_profile'],
  })
  .refine((m) => m.role === 'doctor' || m.doctor_profile === null, {
    message: 'only doctor memberships carry a doctor_profile',
    path: ['doctor_profile'],
  });
export type Membership = z.infer<typeof MembershipSchema>;
