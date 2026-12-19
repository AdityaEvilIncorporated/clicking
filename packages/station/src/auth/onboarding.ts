import { randomBytes } from 'node:crypto';
import { sql as dsql, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  clinicMemberships,
  clinicSettings,
  clinics,
  users,
  withUser,
  type Db,
} from '@clinic-os/db';
import { DoctorProfileSchema } from '@clinic-os/schemas';

export const LetterheadConfigSchema = z.strictObject({
  mode: z.enum(['blank', 'preprinted']).default('blank'),
  paper_size: z.enum(['A4', 'A5']).default('A4'),
  top_margin_mm: z.number().int().min(12).max(64).default(28),
  bottom_margin_mm: z.number().int().min(12).max(48).default(24),
});
export type LetterheadConfig = z.infer<typeof LetterheadConfigSchema>;

export const OnboardingDoctorInputSchema = z.strictObject({
  full_name: z.string().trim().min(1, 'Doctor name is required'),
  registration_number: z.string().trim().min(1, 'Registration number is required'),
  council: z.string().trim().min(1).default('State Medical Council'),
  qualifications: z.array(z.string().trim().min(1)).min(1),
  specialty: z.string().trim().min(1).nullable().default(null),
  signature_url: z.url().nullable().default(null),
});

export const CompleteOnboardingSchema = z.strictObject({
  clinic_name: z.string().trim().min(1, 'Clinic name is required').max(120),
  city: z.string().trim().min(1).max(80).nullable().default(null),
  state: z.string().trim().min(1).max(80).nullable().default(null),
  data_region: z.enum(['ap-mumbai-1', 'ap-hyderabad-1']).default('ap-mumbai-1'),
  practice_type: z.enum(['solo', 'polyclinic', 'specialty']).default('solo'),
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9][0-9]{7,14}$/, 'Phone must be E.164 format')
    .nullable()
    .default(null),
  doctor: OnboardingDoctorInputSchema.nullable().default(null),
  letterhead: LetterheadConfigSchema.default({
    mode: 'blank',
    paper_size: 'A4',
    top_margin_mm: 28,
    bottom_margin_mm: 24,
  }),
});
export type CompleteOnboardingInput = z.infer<typeof CompleteOnboardingSchema>;

/** Normalizes a 10-digit Indian mobile number or E.164 input to `+91...` E.164. */
export function normalizeIndianPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  if (/^\+[1-9][0-9]{7,14}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^[6-9][0-9]{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }
  if (/^91[6-9][0-9]{9}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  return cleaned;
}

export function buildClinicSlug(name: string, uniqueSuffix?: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const safeBase = base.length > 0 ? base : 'clinic';
  const suffix = uniqueSuffix ?? randomBytes(3).toString('hex');
  return `${safeBase}-${suffix}`;
}

export interface OnboardingResult {
  clinic: {
    id: string;
    name: string;
    slug: string;
    city: string | null;
    state: string | null;
    data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
  };
  membership: {
    clinic_id: string;
    user_id: string;
    role: 'owner' | 'doctor' | 'receptionist' | 'nurse';
  };
  settings: {
    practice_type: 'solo' | 'polyclinic' | 'specialty';
    phone: string | null;
    letterhead: LetterheadConfig;
    owner_doctor_profile: z.infer<typeof DoctorProfileSchema> | null;
  };
}

/**
 * Atomically creates a clinic, owner membership, clinic settings, default plan subscription,
 * and audit entry via the SECURITY DEFINER `app.create_clinic_with_owner()` function as `clinic_app`.
 */
export async function completeClinicOnboarding(
  appDb: Db,
  userId: string,
  rawInput: unknown,
): Promise<OnboardingResult> {
  const input = CompleteOnboardingSchema.parse(rawInput);

  let ownerDoctorProfile: z.infer<typeof DoctorProfileSchema> | null = null;
  if (input.doctor) {
    ownerDoctorProfile = DoctorProfileSchema.parse({
      registration_number: input.doctor.registration_number,
      council: input.doctor.council,
      qualifications: input.doctor.qualifications,
      specialty: input.doctor.specialty,
      signature_url: input.doctor.signature_url,
    });
  }

  const slug = buildClinicSlug(input.clinic_name);

  return withUser(appDb, { userId }, async (tx) => {
    const result = await tx.execute<{ id: string }>(dsql`
      SELECT app.create_clinic_with_owner(
        ${input.clinic_name},
        ${slug},
        ${input.city},
        ${input.state},
        ${input.data_region},
        ${input.practice_type},
        ${input.phone},
        ${JSON.stringify(input.letterhead)}::jsonb,
        ${ownerDoctorProfile === null ? null : JSON.stringify(ownerDoctorProfile)}::jsonb
      ) AS id
    `);

    const clinicId = result[0]?.id;
    if (!clinicId) {
      throw new Error('Failed to create clinic during onboarding');
    }

    // Set the transaction's clinic context so the follow-up selects & updates satisfy RLS.
    await tx.execute(dsql`SELECT set_config('app.clinic_id', ${clinicId}, true)`);

    if (input.doctor?.full_name) {
      await tx
        .update(users)
        .set({ full_name: input.doctor.full_name, updated_at: new Date().toISOString() })
        .where(eq(users.id, userId));
    }

    const [clinic] = await tx
      .select({
        id: clinics.id,
        name: clinics.name,
        slug: clinics.slug,
        city: clinics.city,
        state: clinics.state,
        data_region: clinics.data_region,
      })
      .from(clinics)
      .where(eq(clinics.id, clinicId));

    const [membership] = await tx
      .select({
        clinic_id: clinicMemberships.clinic_id,
        user_id: clinicMemberships.user_id,
        role: clinicMemberships.role,
      })
      .from(clinicMemberships)
      .where(eq(clinicMemberships.clinic_id, clinicId));

    const [settings] = await tx
      .select({
        practice_type: clinicSettings.practice_type,
        phone: clinicSettings.phone,
        letterhead: clinicSettings.letterhead,
        owner_doctor_profile: clinicSettings.owner_doctor_profile,
      })
      .from(clinicSettings)
      .where(eq(clinicSettings.clinic_id, clinicId));

    if (!clinic || !membership || !settings) {
      throw new Error('Onboarding created clinic but failed to reload records');
    }

    return {
      clinic,
      membership,
      settings: {
        practice_type: settings.practice_type,
        phone: settings.phone,
        letterhead: LetterheadConfigSchema.parse(settings.letterhead),
        owner_doctor_profile: ownerDoctorProfile,
      },
    };
  });
}
