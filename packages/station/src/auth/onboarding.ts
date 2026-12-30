// The 3-minute clinic setup (a1, T-009), across the D-024 split:
//   1. control plane (clinic_app, withUser): app.create_clinic_with_owner() → clinic + OWNER
//      membership + pilot subscription; its triggers bump clinic_sync_state for the mirror.
//   2. patient DB (getClinicDb router → withClinic): the mirror refresh happens in ensureFresh,
//      then the clinic's settings/letterhead and the `clinic.created` audit row are written.
// Step 2 is idempotent (ensureClinicWorkspace), so a failed patient DB write can be retried
// with the returned clinic id without creating a second clinic. Worker-safe.
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withClinic, withUser, type Db } from '@clinic-os/db/client';
import type { ClinicDbRouter } from '@clinic-os/db/router';
import {
  auditLogs,
  clinics,
  clinicSettings,
  encounters,
  ownerRegistrations,
  users,
} from '@clinic-os/db/schema';
import {
  ERROR_MESSAGES,
  DoctorProfileSchema,
  type DoctorProfile,
  type Role,
} from '@clinic-os/schemas';

const LETTERHEAD_FIELDS = {
  mode: z.enum(['blank', 'preprinted']),
  paper_size: z.enum(['A4', 'A5']),
  top_margin_mm: z.number().int().min(12).max(64),
  bottom_margin_mm: z.number().int().min(12).max(48),
  left_margin_mm: z.number().int().min(8).max(40),
  opening_hours: z.string().trim().max(200),
  style: z.enum(['classic', 'hospital', 'minimal']),
  accent_color: z.enum(['navy', 'teal', 'slate', 'maroon']),
  show_emblem: z.boolean(),
  header_badge: z.string().trim().max(160),
  doctor_credentials: z.string().trim().max(240),
  email: z.string().trim().max(120),
  footer_note: z.string().trim().max(240),
  show_drug_count: z.boolean(),
  valid_days: z.number().int().min(1).max(365).nullable(),
  logo_url: z
    .string()
    .max(500)
    .regex(/^\/api\/settings\/logo\?key=[A-Za-z0-9%._-]+$/)
    .nullable(),
} as const;

/** Partial letterhead patch without schema defaults, so omitted fields stay preserved. */
export const LetterheadPatchSchema = z.strictObject(LETTERHEAD_FIELDS).partial();
export type LetterheadPatch = z.infer<typeof LetterheadPatchSchema>;

export const LetterheadConfigSchema = z.strictObject({
  mode: LETTERHEAD_FIELDS.mode.default('blank'),
  paper_size: LETTERHEAD_FIELDS.paper_size.default('A4'),
  top_margin_mm: LETTERHEAD_FIELDS.top_margin_mm.default(28),
  bottom_margin_mm: LETTERHEAD_FIELDS.bottom_margin_mm.default(24),
  left_margin_mm: LETTERHEAD_FIELDS.left_margin_mm.default(16),
  opening_hours: LETTERHEAD_FIELDS.opening_hours.optional(),
  /** Hospital-inspired visual style (T-157). Defaults to 'classic' for existing clinics. */
  style: LETTERHEAD_FIELDS.style.optional(),
  accent_color: LETTERHEAD_FIELDS.accent_color.optional(),
  show_emblem: LETTERHEAD_FIELDS.show_emblem.optional(),
  header_badge: LETTERHEAD_FIELDS.header_badge.optional(),
  doctor_credentials: LETTERHEAD_FIELDS.doctor_credentials.optional(),
  email: LETTERHEAD_FIELDS.email.optional(),
  footer_note: LETTERHEAD_FIELDS.footer_note.optional(),
  show_drug_count: LETTERHEAD_FIELDS.show_drug_count.optional(),
  valid_days: LETTERHEAD_FIELDS.valid_days.optional(),
  /** Set by the logo upload only. Never an outside address: a printed page must not call out. */
  logo_url: LETTERHEAD_FIELDS.logo_url.optional(),
});
export type LetterheadConfig = z.infer<typeof LetterheadConfigSchema>;

export const OnboardingDoctorInputSchema = z.strictObject({
  full_name: z.string().trim().min(1, 'Doctor name is required').max(120),
  registration_number: z.string().trim().min(1, 'Registration number is required').max(40),
  council: z.string().trim().min(1).max(120).default('State Medical Council'),
  qualifications: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
  specialty: z.string().trim().min(1).max(80).nullable().default(null),
  signature_url: z.url().nullable().default(null),
});

export const CompleteOnboardingSchema = z.strictObject({
  /** Retry of step 2 for a clinic this user already owns (after PATIENT_DB_UNAVAILABLE). */
  clinic_id: z.uuid().optional(),
  clinic_name: z.string().trim().min(1, 'Clinic name is required').max(120),
  city: z.string().trim().min(1).max(80).nullable().default(null),
  state: z.string().trim().min(1).max(80).nullable().default(null),
  data_region: z.enum(['ap-mumbai-1', 'ap-hyderabad-1']).default('ap-mumbai-1'),
  practice_type: z.enum(['solo', 'polyclinic', 'specialty']).default('solo'),
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9][0-9]{7,14}$/, 'Phone must be in +91… format')
    .nullable()
    .default(null),
  doctor: OnboardingDoctorInputSchema.nullable().default(null),
  letterhead: LetterheadConfigSchema.default({
    mode: 'blank',
    paper_size: 'A4',
    top_margin_mm: 28,
    bottom_margin_mm: 24,
    left_margin_mm: 16,
  }),
});
export type CompleteOnboardingInput = z.infer<typeof CompleteOnboardingSchema>;

export type OnboardingErrorCode =
  'CLINIC_LIMIT' | 'ADD_CLINIC_OFF' | 'NOT_OWNER' | 'PATIENT_DB_UNAVAILABLE';

export class OnboardingError extends Error {
  override readonly name = 'OnboardingError';
  constructor(
    readonly code: OnboardingErrorCode,
    message: string,
    /** Set for PATIENT_DB_UNAVAILABLE: the clinic exists, retry with this id. */
    readonly clinicId?: string,
  ) {
    super(message);
  }
}

export function buildClinicSlug(name: string, suffix?: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  const hex = suffix ?? Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${base.length > 0 ? base : 'clinic'}-${hex}`;
}

export interface ClinicSummary {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
  data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
}

export interface ClinicSettingsDto {
  practice_type: 'solo' | 'polyclinic' | 'specialty';
  phone: string | null;
  letterhead: LetterheadConfig;
  /** The signed-in owner's own details. */
  owner_doctor_profile: DoctorProfile | null;
}

export interface OnboardingResult {
  clinic: ClinicSummary;
  membership: { clinic_id: string; user_id: string; role: Role };
  settings: ClinicSettingsDto;
}

export interface OnboardingDbs {
  /** Control plane as clinic_app. */
  control: Db;
  /** The per-clinic patient DB router (T-018). */
  clinicDb: Pick<ClinicDbRouter, 'withClinic'>;
}

function pgCode(err: unknown): { code: string | undefined; hint: string | undefined } {
  const cause = (err as { cause?: { code?: string; hint?: string } })?.cause;
  const direct = err as { code?: string; hint?: string };
  return { code: cause?.code ?? direct?.code, hint: cause?.hint ?? direct?.hint };
}

async function readClinic(control: Db, userId: string, clinicId: string): Promise<ClinicSummary> {
  return withClinic(control, { userId, clinicId }, async (tx) => {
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
    if (!clinic) throw new OnboardingError('NOT_OWNER', 'Clinic not found for this account');
    return clinic;
  });
}

/**
 * Step 2, idempotent: refreshes the patient DB mirror (router.ensureFresh), upserts the clinic's
 * settings and writes `clinic.created` to the clinic's audit log once. Owner only (RLS).
 */
export async function ensureClinicWorkspace(
  clinicDb: OnboardingDbs['clinicDb'],
  ctx: { userId: string; clinicId: string },
  settings: ClinicSettingsDto,
  audit: { data_region: string },
): Promise<void> {
  await clinicDb.withClinic(ctx, async (tx) => {
    await tx
      .insert(clinicSettings)
      .values({
        clinic_id: ctx.clinicId,
        practice_type: settings.practice_type,
        phone: settings.phone,
        letterhead: settings.letterhead,
      })
      .onConflictDoUpdate({
        target: clinicSettings.clinic_id,
        set: {
          practice_type: settings.practice_type,
          phone: settings.phone,
          letterhead: settings.letterhead,
          updated_at: sql`now()`,
        },
      });
    if (settings.owner_doctor_profile) {
      await tx
        .insert(ownerRegistrations)
        .values({
          clinic_id: ctx.clinicId,
          user_id: ctx.userId,
          doctor_profile: settings.owner_doctor_profile,
        })
        .onConflictDoUpdate({
          target: [ownerRegistrations.clinic_id, ownerRegistrations.user_id],
          set: { doctor_profile: settings.owner_doctor_profile, updated_at: sql`now()` },
        });
    }
    const [done] = await tx
      .select({ n: count() })
      .from(auditLogs)
      .where(and(eq(auditLogs.clinic_id, ctx.clinicId), eq(auditLogs.action, 'clinic.created')));
    if (Number(done?.n ?? 0) === 0) {
      await tx.insert(auditLogs).values({
        clinic_id: ctx.clinicId,
        actor_user_id: ctx.userId,
        action: 'clinic.created',
        entity_type: 'clinic',
        entity_id: ctx.clinicId,
        // ids and codes only (A1.3)
        metadata: { data_region: audit.data_region, practice_type: settings.practice_type },
      });
    }
  });
}

/**
 * Creates the caller's clinic (or finishes one that `clinic_id` names) and its workspace.
 * `ownedClinicIds`: the caller's active owner memberships (from the verified session context),
 * used to authorise a retry.
 */
export async function completeClinicOnboarding(
  dbs: OnboardingDbs,
  userId: string,
  ownedClinicIds: readonly string[],
  rawInput: unknown,
): Promise<OnboardingResult> {
  const input = CompleteOnboardingSchema.parse(rawInput);
  const ownerDoctorProfile: DoctorProfile | null = input.doctor
    ? DoctorProfileSchema.parse({
        registration_number: input.doctor.registration_number,
        council: input.doctor.council,
        qualifications: input.doctor.qualifications,
        specialty: input.doctor.specialty,
        signature_url: input.doctor.signature_url,
      })
    : null;

  let clinicId: string;
  if (input.clinic_id) {
    if (!ownedClinicIds.includes(input.clinic_id)) {
      throw new OnboardingError('NOT_OWNER', 'Only the clinic owner can finish its setup');
    }
    clinicId = input.clinic_id;
  } else {
    try {
      clinicId = await withUser(dbs.control, { userId }, async (tx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          SELECT app.create_clinic_with_owner(
            ${input.clinic_name}, ${buildClinicSlug(input.clinic_name)},
            ${input.city}, ${input.state}, ${input.data_region}
          ) AS id`);
        const id = rows[0]?.id;
        if (!id) throw new Error('create_clinic_with_owner returned no id');
        if (input.doctor?.full_name) {
          await tx
            .update(users)
            .set({ full_name: input.doctor.full_name, updated_at: sql`now()` })
            .where(eq(users.id, userId));
        }
        return id;
      });
    } catch (err) {
      const { code, hint } = pgCode(err);
      if (code === '23514' && hint === 'clinic_limit') {
        throw new OnboardingError('CLINIC_LIMIT', 'This account already owns 3 clinics');
      }
      if (code === '23514' && hint === 'add_clinic_off') {
        throw new OnboardingError('ADD_CLINIC_OFF', ERROR_MESSAGES.ADD_CLINIC_OFF);
      }
      throw err;
    }
  }

  const settings: ClinicSettingsDto = {
    practice_type: input.practice_type,
    phone: input.phone,
    letterhead: input.letterhead,
    owner_doctor_profile: ownerDoctorProfile,
  };
  try {
    await ensureClinicWorkspace(dbs.clinicDb, { userId, clinicId }, settings, {
      data_region: input.data_region,
    });
  } catch {
    // The clinic exists in the control plane; the client retries with clinic_id.
    throw new OnboardingError(
      'PATIENT_DB_UNAVAILABLE',
      'Clinic created, but its records could not be set up yet. Try again.',
      clinicId,
    );
  }

  const clinic = await readClinic(dbs.control, userId, clinicId);
  return {
    clinic,
    membership: { clinic_id: clinicId, user_id: userId, role: 'owner' },
    settings,
  };
}

export interface ClinicBootstrap {
  clinic: ClinicSummary;
  settings: ClinicSettingsDto | null;
  /** Patients waiting right now (the reception empty state shows at 0). */
  queueCount: number;
}

/** What the reception home needs after sign-in: clinic (control), settings + queue (patient DB). */
export async function getClinicBootstrapState(
  dbs: OnboardingDbs,
  ctx: { userId: string; clinicId: string },
): Promise<ClinicBootstrap> {
  const clinic = await readClinic(dbs.control, ctx.userId, ctx.clinicId);
  const { settings, queueCount } = await dbs.clinicDb.withClinic(ctx, async (tx) => {
    const [row] = await tx
      .select({
        practice_type: clinicSettings.practice_type,
        phone: clinicSettings.phone,
        letterhead: clinicSettings.letterhead,
        owner_doctor_profile: ownerRegistrations.doctor_profile,
      })
      .from(clinicSettings)
      .leftJoin(
        ownerRegistrations,
        and(
          eq(ownerRegistrations.clinic_id, clinicSettings.clinic_id),
          eq(ownerRegistrations.user_id, ctx.userId),
        ),
      )
      .where(eq(clinicSettings.clinic_id, ctx.clinicId));
    const [q] = await tx
      .select({ n: count() })
      .from(encounters)
      .where(inArray(encounters.status, ['waiting', 'in_consult']));
    return { settings: row ?? null, queueCount: Number(q?.n ?? 0) };
  });
  return {
    clinic,
    settings: settings
      ? {
          practice_type: settings.practice_type,
          phone: settings.phone,
          letterhead: LetterheadConfigSchema.parse(settings.letterhead),
          owner_doctor_profile: settings.owner_doctor_profile
            ? DoctorProfileSchema.parse(settings.owner_doctor_profile)
            : null,
        }
      : null,
    queueCount,
  };
}
