// Settings, letterhead calibration, signature upload (GCS / memory storage), staff invite, and
// audit log routes (T-026, a11). Every route enforces verified clinic membership + role, and
// delegates data isolation to Postgres RLS on both control and patient DBs.
import { withClinic, type ClinicContext, type Tx } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import {
  auditLogs,
  clinicInvites,
  clinicMemberships,
  clinics,
  clinicSettings,
  ownerRegistrations,
  users,
} from '@clinic-os/db/schema';
import {
  clinicDoctorIds,
  DOCTOR_FEES,
  doctorFees,
  DoctorFeesSchema,
  DOCTORS_FRONT_DESK,
  doctorsWorkFrontDesk,
} from '@clinic-os/dock-sdk/server';
import {
  DoctorProfileSchema,
  ERROR_MESSAGES,
  MULTIPLE_DOCTORS,
  PatientIdPrefixSchema,
  RoleSchema,
  type DoctorProfile,
  type Role,
} from '@clinic-os/schemas';
import {
  AuthError,
  LetterheadConfigSchema,
  LetterheadPatchSchema,
  assertClinicRole,
  type LetterheadConfig,
  type LetterheadPatch,
} from '@clinic-os/station/auth';
import type { ObjectStorage } from '@clinic-os/station/storage';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';
import {
  inviteMailer,
  markEmailed,
  sendInviteEmail,
  startInviteEmail,
  type InviteEmail,
  type MailResult,
} from './invite-email';
import { clinicLetterheads, saveOwnLetterhead } from './letterheads';

export interface SettingsRouteVariables extends AuthRouteVariables {
  storage?: ObjectStorage | null;
}

export type SettingsContext = Context<{ Variables: SettingsRouteVariables }>;
type C = SettingsContext;

export const CLINICAL_ROLES = ['owner', 'doctor', 'receptionist', 'nurse', 'lab'] as const;
const MAX_SIGNATURE_BYTES = 512 * 1024;
const ALLOWED_SIGNATURE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** The invite form used to store this when the number was left empty. It is never a registration. */
const PLACEHOLDER_REGISTRATION = 'PENDING-REG';

const DoctorDetailsSchema = DoctorProfileSchema.refine(
  (p) => p.registration_number.toUpperCase() !== PLACEHOLDER_REGISTRATION,
  { message: 'Enter the real registration number', path: ['registration_number'] },
);

const PHONE_WORDS = 'Enter the phone as ten digits, with or without +91.';

/**
 * Ten digits are enough: +91 is put in front. A leading 0 or 91 is taken too, and spaces and dashes
 * are dropped. A number typed with another country's code stays as it is.
 */
export const ClinicPhoneSchema = z
  .string()
  .transform((typed) => {
    const bare = typed.replace(/[\s().-]/g, '');
    const indian = /^(?:\+91|91|0)?([1-9][0-9]{9})$/.exec(bare);
    return indian ? `+91${indian[1]}` : bare;
  })
  .pipe(z.string().regex(/^\+(91[1-9][0-9]{9}|(?!91)[1-9][0-9]{7,14})$/, PHONE_WORDS));

const UpdateSettingsSchema = z.strictObject({
  clinic: z
    .strictObject({
      name: z.string().trim().min(1).max(120),
      city: z.string().trim().min(1).max(80).nullable(),
      state: z.string().trim().min(1).max(80).nullable(),
      address: z.string().trim().min(1).max(240).nullable().optional(),
    })
    .optional(),
  practice_type: z.enum(['solo', 'polyclinic', 'specialty']).optional(),
  phone: ClinicPhoneSchema.nullable().optional(),
  patient_id_prefix: PatientIdPrefixSchema.optional(),
  letterhead: LetterheadPatchSchema.optional(),
  /** The signed-in owner's own details, never another owner's. */
  owner_doctor_profile: DoctorDetailsSchema.optional(),
  doctor_full_name: z.string().trim().min(1).max(120).optional(),
});

const MyNameSchema = z.strictObject({ full_name: z.string().trim().min(1).max(120) });

const FrontDeskSchema = z.strictObject({ doctors: z.boolean() });

/** Every doctor with a fee of their own. Anyone left out has the clinic's consultation fee. */
const DoctorFeesInputSchema = z.strictObject({ fees: DoctorFeesSchema });

export const InviteStaffSchema = z
  .strictObject({
    email: z.email().transform((s) => s.trim().toLowerCase()),
    full_name: z.string().trim().min(1, 'Staff name is required').max(120),
    role: RoleSchema,
    doctor_profile: DoctorDetailsSchema.nullable().default(null),
  })
  .refine((v) => v.role !== 'doctor' || v.doctor_profile !== null, {
    message: 'Doctor role requires registration details',
    path: ['doctor_profile'],
  })
  .refine((v) => v.role === 'doctor' || v.doctor_profile === null, {
    message: 'Only doctor memberships carry a doctor_profile',
    path: ['doctor_profile'],
  });

export const ChangeRoleSchema = z
  .strictObject({
    role: RoleSchema,
    doctor_profile: DoctorDetailsSchema.nullable().default(null),
  })
  .refine((v) => (v.role === 'doctor') === (v.doctor_profile !== null), {
    message: 'Registration details are required for a doctor, and only for a doctor',
    path: ['doctor_profile'],
  });

/** The signature is not part of it: that is the doctor's own upload. */
const EditDoctorSchema = z.strictObject({
  registration_number: DoctorProfileSchema.shape.registration_number,
  council: DoctorProfileSchema.shape.council,
  qualifications: DoctorProfileSchema.shape.qualifications,
  specialty: DoctorProfileSchema.shape.specialty,
  cabin: DoctorProfileSchema.shape.cabin,
});

class DbNotConfiguredError extends Error {}

export function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 503,
  code: string,
  error: string,
) {
  return c.json({ ok: false, code, error }, status);
}

/** Refusals raised by the staff functions and the last-owner trigger (control 0013). */
const STAFF_REFUSALS: Record<string, readonly [403 | 409, string, string]> = {
  last_owner: [
    409,
    'LAST_OWNER',
    'A clinic needs at least one owner. Make someone else an owner first.',
  ],
  self_removal: [409, 'SELF_REMOVAL', 'You cannot remove yourself. Ask another owner to do it.'],
  not_owner: [403, 'FORBIDDEN', 'Only a clinic owner can manage staff'],
  add_doctor_off: [409, 'ADD_DOCTOR_OFF', ERROR_MESSAGES.ADD_DOCTOR_OFF],
};

export function staffRefusal(err: unknown) {
  // Drizzle wraps the Postgres error as `cause` (L-044).
  const hint = (err as { cause?: { hint?: unknown } } | null)?.cause?.hint;
  return typeof hint === 'string' && Object.hasOwn(STAFF_REFUSALS, hint)
    ? STAFF_REFUSALS[hint]
    : undefined;
}

class SecondDoctorError extends Error {}

/**
 * Whether the owner is a doctor here is in the patient DB, where control 0046 can't see it. So that
 * part of "Multiple doctors" is checked here: an owner with their own registration is a doctor too.
 */
async function refuseSecondDoctor(dbs: ReturnType<typeof needDbs>, ctx: ClinicContext) {
  const second = await dbs.clinicDb.withClinic(ctx, async (tx) => {
    const [row] = await tx.execute<{ second: boolean }>(sql`
      SELECT NOT app.has_dock(${ctx.clinicId}::uuid, ${MULTIPLE_DOCTORS})
         AND EXISTS (SELECT 1 FROM owner_registrations r
                       JOIN app.current_clinic_members() m ON m.user_id = r.user_id AND m.role = 'owner'
                      WHERE r.clinic_id = ${ctx.clinicId}::uuid) AS second`);
    return row?.second === true;
  });
  if (second) throw new SecondDoctorError();
}

export function handleError(c: C, err: unknown): Response {
  if (err instanceof SecondDoctorError) {
    return fail(c, 409, 'ADD_DOCTOR_OFF', ERROR_MESSAGES.ADD_DOCTOR_OFF);
  }
  const refusal = staffRefusal(err);
  if (refusal) return fail(c, ...refusal);
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    if (path === 'phone') return fail(c, 400, 'VALIDATION_ERROR', PHONE_WORDS);
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'You do not have access to this clinic');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

interface StaffAudit {
  action: string;
  entity_type: 'membership' | 'invite' | 'clinic';
  entity_id: string;
  /** Codes and sizes only, never a name or an email. */
  metadata: Record<string, string | number>;
}

/**
 * Runs a staff change in the control plane together with its audit row in the patient DB. The
 * audit row is written before the change commits, so a change is never left without one.
 * `change` returns null when there is nothing to record (not found, or already so).
 */
async function runStaffChange(
  dbs: ReturnType<typeof needDbs>,
  ctx: ClinicContext,
  change: (tx: Tx) => Promise<StaffAudit | null>,
): Promise<void> {
  // Resolved first: the request has one control-plane connection, and the transaction holds it.
  const patientDb = await dbs.clinicDb.ensureFresh(ctx);
  const changed = await withClinic(dbs.control.db, ctx, async (tx) => {
    const audit = await change(tx);
    if (!audit) return false;
    await withClinic(patientDb, ctx, (ptx) =>
      ptx
        .insert(auditLogs)
        .values({ clinic_id: ctx.clinicId, actor_user_id: ctx.userId, ...audit }),
    );
    return true;
  });
  if (!changed) return;
  try {
    // Push the new member list into the patient DB's signed mirror now.
    await dbs.clinicDb.ensureFresh(ctx);
  } catch {
    // The change is committed, and every request checks the control plane and refreshes a stale
    // mirror before it reads patient data, so the old mirror can't let anyone in.
  }
}

/** Sends a started email, and records a failure or, for an invitation, that it went out. */
function deliver(
  dbs: ReturnType<typeof needDbs>,
  ctx: ClinicContext,
  email: InviteEmail,
  to: { invite_id: string | null; member_user_id: string | null },
): Promise<MailResult> {
  return sendInviteEmail(email, {
    sent: async () => {
      if (to.invite_id) {
        const id = to.invite_id;
        await withClinic(dbs.control.db, ctx, (tx) => markEmailed(tx, id));
      }
    },
    failed: () =>
      runStaffChange(dbs, ctx, async () => ({
        action: 'clinic.staff_invite_email_failed',
        entity_type: to.invite_id ? 'invite' : 'membership',
        entity_id: to.invite_id ?? to.member_user_id ?? ctx.clinicId,
        metadata: {},
      })),
  });
}

/** Merges a partial letterhead update onto existing config without resetting omitted fields or logo_url. */
function mergeLetterheadPatch(current: LetterheadConfig, patch: LetterheadPatch): LetterheadConfig {
  const defined: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key !== 'logo_url' && value !== undefined) {
      defined[key] = value;
    }
  }
  return LetterheadConfigSchema.parse({
    ...current,
    ...defined,
    logo_url: current.logo_url,
  });
}

/** The details of one owner, or null when they have not entered any. */
async function ownRegistration(tx: Tx, ctx: ClinicContext): Promise<DoctorProfile | null> {
  const [row] = await tx
    .select({ profile: ownerRegistrations.doctor_profile })
    .from(ownerRegistrations)
    .where(
      and(
        eq(ownerRegistrations.clinic_id, ctx.clinicId),
        eq(ownerRegistrations.user_id, ctx.userId),
      ),
    );
  return row ? DoctorProfileSchema.parse(row.profile) : null;
}

function sanitizeAuditMetadata(raw: unknown): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    // Strip any PHI-shaped key even if an older writer emitted one (AGENTS A1.3).
    if (/name|phone|email|patient|transcript|audio|address/i.test(k)) continue;
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

export function registerSettingsRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;

  r.get('/api/settings', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const dbs = needDbs(c);

      const controlData = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [clinic] = await tx
          .select({
            id: clinics.id,
            name: clinics.name,
            slug: clinics.slug,
            city: clinics.city,
            state: clinics.state,
            address: clinics.address,
            data_region: clinics.data_region,
          })
          .from(clinics)
          .where(eq(clinics.id, ctx.clinicId));

        const members = await tx
          .select({
            id: clinicMemberships.id,
            user_id: clinicMemberships.user_id,
            role: clinicMemberships.role,
            doctor_profile: clinicMemberships.doctor_profile,
            active: clinicMemberships.active,
            created_at: clinicMemberships.created_at,
            full_name: users.full_name,
            email: users.email,
          })
          .from(clinicMemberships)
          .innerJoin(users, eq(users.id, clinicMemberships.user_id))
          .where(eq(clinicMemberships.clinic_id, ctx.clinicId))
          .orderBy(clinicMemberships.created_at);

        const invites = await tx
          .select({
            id: clinicInvites.id,
            email: clinicInvites.email,
            full_name: clinicInvites.full_name,
            role: clinicInvites.role,
            status: clinicInvites.status,
            created_at: clinicInvites.created_at,
            emailed_at: clinicInvites.emailed_at,
          })
          .from(clinicInvites)
          .where(
            and(eq(clinicInvites.clinic_id, ctx.clinicId), eq(clinicInvites.status, 'pending')),
          )
          .orderBy(desc(clinicInvites.created_at));

        return { clinic: clinic ?? null, members, invites };
      });

      const { settingsRow, letterhead, registration, doctorsFrontDesk, doctors } =
        await dbs.clinicDb.withClinic(ctx, async (tx) => {
          const [row] = await tx
            .select()
            .from(clinicSettings)
            .where(eq(clinicSettings.clinic_id, ctx.clinicId));
          return {
            settingsRow: row ?? null,
            letterhead: (await clinicLetterheads(tx, ctx.clinicId))(ctx.userId),
            registration: ctx.role === 'owner' ? await ownRegistration(tx, ctx) : null,
            doctorsFrontDesk: await doctorsWorkFrontDesk(tx, ctx.clinicId),
            doctors:
              ctx.role === 'owner'
                ? {
                    ids: [...(await clinicDoctorIds(tx))],
                    fees: await doctorFees(tx, ctx.clinicId),
                  }
                : null,
          };
        });
      // Only the reader's own details, so nobody sees another person's as theirs (T-114).
      const own = controlData.members.find((m) => m.user_id === ctx.userId);
      const ownDetails =
        ctx.role === 'owner'
          ? registration
          : own?.doctor_profile
            ? DoctorProfileSchema.parse(own.doctor_profile)
            : null;

      const prefixOf = (raw: unknown): string => {
        if (raw && typeof raw === 'object' && 'patient_id_prefix' in raw) {
          const val = (raw as { patient_id_prefix?: unknown }).patient_id_prefix;
          if (typeof val === 'string' && /^[A-Z0-9]{1,6}$/.test(val.trim().toUpperCase())) {
            return val.trim().toUpperCase();
          }
        }
        return 'P';
      };

      return c.json({
        ok: true,
        role: ctx.role,
        clinic: controlData.clinic,
        settings: settingsRow
          ? {
              practice_type: settingsRow.practice_type,
              phone: settingsRow.phone,
              patient_id_prefix: prefixOf(settingsRow.settings),
              letterhead,
              owner_doctor_profile: ownDetails,
              updated_at: settingsRow.updated_at,
            }
          : {
              practice_type: 'solo' as const,
              phone: null,
              patient_id_prefix: 'P',
              letterhead,
              owner_doctor_profile: ownDetails,
              updated_at: null,
            },
        members: controlData.members,
        invites: controlData.invites,
        doctors_front_desk: doctorsFrontDesk,
        // Owner only: who sees patients, and the fees of those who have their own (T-175).
        ...(doctors ? { doctor_ids: doctors.ids, doctor_fees: doctors.fees } : {}),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/settings', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const dbs = needDbs(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateSettingsSchema.parse(raw);

      if (input.clinic || input.doctor_full_name) {
        await withClinic(dbs.control.db, ctx, async (tx) => {
          if (input.clinic) {
            await tx
              .update(clinics)
              .set({
                name: input.clinic.name,
                city: input.clinic.city,
                state: input.clinic.state,
                ...(input.clinic.address !== undefined ? { address: input.clinic.address } : {}),
              })
              .where(eq(clinics.id, ctx.clinicId));
          }
          if (input.doctor_full_name) {
            await tx
              .update(users)
              .set({ full_name: input.doctor_full_name, updated_at: sql`now()` })
              .where(eq(users.id, ctx.userId));
          }
        });
      }

      const saved = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [existing] = await tx
          .select()
          .from(clinicSettings)
          .where(eq(clinicSettings.clinic_id, ctx.clinicId));

        const nextPracticeType = input.practice_type ?? existing?.practice_type ?? 'solo';
        const nextPhone = input.phone !== undefined ? input.phone : (existing?.phone ?? null);
        const existingJson =
          existing?.settings && typeof existing.settings === 'object'
            ? (existing.settings as Record<string, unknown>)
            : {};
        const nextJson =
          input.patient_id_prefix !== undefined
            ? { ...existingJson, patient_id_prefix: input.patient_id_prefix }
            : existingJson;
        if (input.owner_doctor_profile) {
          // The owner becomes a doctor here: refused if there is one, and one is all they may have.
          const [other] = await tx.execute<{ second: boolean }>(sql`
            SELECT NOT app.has_dock(${ctx.clinicId}::uuid, ${MULTIPLE_DOCTORS})
               AND EXISTS (SELECT 1 FROM app.current_clinic_members() m WHERE m.role = 'doctor')
               AND NOT EXISTS (SELECT 1 FROM owner_registrations r
                                WHERE r.clinic_id = ${ctx.clinicId}::uuid
                                  AND r.user_id = ${ctx.userId}::uuid) AS second`);
          if (other?.second) throw new SecondDoctorError();
          await tx
            .insert(ownerRegistrations)
            .values({
              clinic_id: ctx.clinicId,
              user_id: ctx.userId,
              doctor_profile: input.owner_doctor_profile,
            })
            .onConflictDoUpdate({
              target: [ownerRegistrations.clinic_id, ownerRegistrations.user_id],
              set: { doctor_profile: input.owner_doctor_profile, updated_at: sql`now()` },
            });
        }

        const [row] = await tx
          .insert(clinicSettings)
          .values({
            clinic_id: ctx.clinicId,
            practice_type: nextPracticeType,
            phone: nextPhone,
            settings: nextJson,
          })
          .onConflictDoUpdate({
            target: clinicSettings.clinic_id,
            set: {
              practice_type: nextPracticeType,
              phone: nextPhone,
              settings: nextJson,
              updated_at: sql`now()`,
            },
          })
          .returning();

        let letterhead = (await clinicLetterheads(tx, ctx.clinicId))(ctx.userId);
        if (input.letterhead) {
          // The form does not send the logo: only the logo routes set or clear it.
          letterhead = mergeLetterheadPatch(letterhead, input.letterhead);
          await saveOwnLetterhead(tx, ctx, letterhead);
        }

        const sections = [
          input.clinic ? 'clinic' : null,
          input.practice_type !== undefined ||
          input.phone !== undefined ||
          input.patient_id_prefix !== undefined
            ? 'contact'
            : null,
          input.letterhead ? 'letterhead' : null,
          input.owner_doctor_profile !== undefined || input.doctor_full_name
            ? 'doctor_profile'
            : null,
        ].filter((x): x is string => x !== null);

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.settings_updated',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: { sections: sections.join(',') || 'none' },
        });

        return row ? { ...row, letterhead, registration: await ownRegistration(tx, ctx) } : null;
      });

      return c.json({
        ok: true,
        settings: saved
          ? {
              practice_type: saved.practice_type,
              phone: saved.phone,
              patient_id_prefix:
                saved.settings &&
                typeof saved.settings === 'object' &&
                typeof (saved.settings as { patient_id_prefix?: unknown }).patient_id_prefix ===
                  'string'
                  ? (saved.settings as { patient_id_prefix: string }).patient_id_prefix
                  : 'P',
              letterhead: saved.letterhead,
              owner_doctor_profile: saved.registration,
              updated_at: saved.updated_at,
            }
          : null,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Each owner and doctor has their own prescription letterhead (T-157, T-175).
  r.put('/api/settings/letterhead', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner', 'doctor']);
      const dbs = needDbs(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = LetterheadPatchSchema.parse(raw);

      const saved = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const current = (await clinicLetterheads(tx, ctx.clinicId))(ctx.userId);
        const nextLetterhead = mergeLetterheadPatch(current, input);
        await saveOwnLetterhead(tx, ctx, nextLetterhead);
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.letterhead_updated',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: {
            style: nextLetterhead.style ?? 'classic',
            mode: nextLetterhead.mode,
            role: ctx.role,
          },
        });
        return nextLetterhead;
      });

      return c.json({ ok: true, letterhead: saved });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Everyone's own name, as colleagues see it. A new account is "New user" until its owner is named.
  r.put('/api/settings/my-name', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const input = MyNameSchema.parse(await c.req.json().catch(() => ({})));
      await runStaffChange(needDbs(c), ctx, async (tx) => {
        await tx
          .update(users)
          .set({ full_name: input.full_name, updated_at: sql`now()` })
          .where(eq(users.id, ctx.userId));
        return {
          action: 'clinic.own_name_changed',
          entity_type: 'membership',
          entity_id: ctx.userId,
          metadata: { role: ctx.role },
        };
      });
      return c.json({ ok: true, full_name: input.full_name });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Settings > Team: "Doctors can also work at the front desk" (T-129).
  r.put('/api/settings/front-desk', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const { doctors } = FrontDeskSchema.parse(await c.req.json().catch(() => ({})));
      await needDbs(c).clinicDb.withClinic(ctx, async (tx) => {
        // The same lock as the feature settings, so the audit row's old value is what it replaced.
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtextextended(${`dock-settings:${ctx.clinicId}`}, 0))`);
        const old = await doctorsWorkFrontDesk(tx, ctx.clinicId);
        if (old === doctors) return;
        const { dock_id, key } = DOCTORS_FRONT_DESK;
        await tx.execute(sql`
          INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
          VALUES (${ctx.clinicId}::uuid, ${dock_id}, ${key},
                  ${JSON.stringify(doctors)}::text::jsonb, ${ctx.userId}::uuid)
          ON CONFLICT (clinic_id, dock_id, key) DO UPDATE
            SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.feature_setting_changed',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: { feature: 'clinic', setting: key, old: String(old), new: String(doctors) },
        });
      });
      return c.json({ ok: true, doctors_front_desk: doctors });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/settings/signature', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner', 'doctor']);
      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }

      const contentTypeHeader = c.req.header('content-type') ?? '';
      let bytes: Uint8Array | null = null;
      let mime = '';

      if (contentTypeHeader.includes('multipart/form-data')) {
        const body = await c.req.parseBody();
        const file = body['file'];
        if (!(file instanceof File)) {
          return fail(c, 400, 'VALIDATION_ERROR', 'Signature file is required');
        }
        mime = file.type;
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        mime = contentTypeHeader.split(';')[0]?.trim() ?? '';
        bytes = new Uint8Array(await c.req.arrayBuffer());
      }

      const ext = ALLOWED_SIGNATURE_MIME[mime];
      if (!ext) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Signature must be PNG, JPEG, or WebP');
      }
      if (!bytes || bytes.byteLength === 0) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Signature file cannot be empty');
      }
      if (bytes.byteLength > MAX_SIGNATURE_BYTES) {
        return fail(c, 413, 'FILE_TOO_LARGE', 'Signature image must be 512 KB or smaller');
      }

      // Opaque clinic-scoped key: zero PII in object paths (AGENTS A1.3).
      const key = `clinics/${ctx.clinicId}/signatures/${ctx.userId}-${crypto.randomUUID()}.${ext}`;
      const meta = await storage.put(key, bytes, { contentType: mime });
      const signatureUrl = new URL(
        `/api/settings/signature?key=${encodeURIComponent(meta.key)}`,
        c.req.url,
      ).toString();

      // False: the picture is stored, but no prescription will carry it. The screen must say so.
      let linked = false;
      const dbs = c.get('dbs');
      if (dbs) {
        const audit: StaffAudit = {
          action: 'clinic.signature_uploaded',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: { storage_kind: storage.kind, bytes: meta.size },
        };
        if (ctx.role === 'owner') {
          linked = await dbs.clinicDb.withClinic(ctx, async (tx) => {
            // An owner without saved details gets the signature with their first Save.
            const mine = await ownRegistration(tx, ctx);
            if (mine) {
              await tx
                .update(ownerRegistrations)
                .set({
                  doctor_profile: { ...mine, signature_url: signatureUrl },
                  updated_at: sql`now()`,
                })
                .where(
                  and(
                    eq(ownerRegistrations.clinic_id, ctx.clinicId),
                    eq(ownerRegistrations.user_id, ctx.userId),
                  ),
                );
            }
            await tx
              .insert(auditLogs)
              .values({ clinic_id: ctx.clinicId, actor_user_id: ctx.userId, ...audit });
            return mine !== null;
          });
        } else {
          // A doctor's details are on their membership, which only this function lets them change,
          // and only their own (control 0034).
          await runStaffChange(dbs, ctx, async (tx) => {
            const [row] = await tx.execute<{ linked: boolean }>(
              sql`SELECT app.set_own_signature(${ctx.clinicId}::uuid, ${signatureUrl}) AS linked`,
            );
            linked = row?.linked === true;
            return linked ? audit : null;
          });
          if (!linked) {
            return fail(
              c,
              409,
              'SIGNATURE_NOT_LINKED',
              'Your signature was not saved. Ask the clinic owner to check your doctor details under Team.',
            );
          }
        }
      }

      return c.json(
        { ok: true, key: meta.key, size: meta.size, signature_url: signatureUrl, linked },
        201,
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Settings > Team: a fee for each doctor (T-175).
  r.put('/api/settings/doctor-fees', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const { fees } = DoctorFeesInputSchema.parse(await c.req.json().catch(() => ({})));
      const known = await needDbs(c).clinicDb.withClinic(ctx, async (tx) => {
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtextextended(${`dock-settings:${ctx.clinicId}`}, 0))`);
        const doctors = await clinicDoctorIds(tx);
        if (!Object.keys(fees).every((id) => doctors.has(id))) return false;
        await tx.execute(sql`
          INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
          VALUES (${ctx.clinicId}::uuid, ${DOCTOR_FEES.dock_id}, ${DOCTOR_FEES.key},
                  ${JSON.stringify(fees)}::text::jsonb, ${ctx.userId}::uuid)
          ON CONFLICT (clinic_id, dock_id, key) DO UPDATE
            SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.doctor_fees_changed',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: { doctors_with_own_fee: Object.keys(fees).length },
        });
        return true;
      });
      if (!known) return fail(c, 400, 'UNKNOWN_DOCTOR', 'That person does not see patients here');
      return c.json({ ok: true, doctor_fees: fees });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/settings/signature', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }
      const key = c.req.query('key') ?? '';
      const requiredPrefix = `clinics/${ctx.clinicId}/signatures/`;
      if (!key.startsWith(requiredPrefix)) {
        return fail(c, 403, 'FORBIDDEN', 'You do not have access to this signature');
      }
      const obj = await storage.get(key);
      if (!obj) return fail(c, 404, 'NOT_FOUND', 'Signature not found');

      return new Response(new Uint8Array(obj.body), {
        status: 200,
        headers: {
          'content-type': obj.contentType,
          'cache-control': 'private, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Saves or clears the logo on the signed-in owner's or doctor's own letterhead. */
  async function setLogo(
    dbs: ReturnType<typeof needDbs>,
    ctx: ClinicContext & { role: Role },
    logoUrl: string | null,
  ) {
    await dbs.clinicDb.withClinic(ctx, async (tx) => {
      const current = (await clinicLetterheads(tx, ctx.clinicId))(ctx.userId);
      await saveOwnLetterhead(
        tx,
        ctx,
        LetterheadConfigSchema.parse({ ...current, logo_url: logoUrl }),
      );
      await tx.insert(auditLogs).values({
        clinic_id: ctx.clinicId,
        actor_user_id: ctx.userId,
        action: 'clinic.letterhead_updated',
        entity_type: 'clinic',
        entity_id: ctx.clinicId,
        metadata: { sections: 'logo', role: ctx.role },
      });
    });
  }

  r.post('/api/settings/logo', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner', 'doctor']);
      const dbs = needDbs(c);
      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }
      const mime = (c.req.header('content-type') ?? '').split(';')[0]?.trim() ?? '';
      const ext = ALLOWED_SIGNATURE_MIME[mime];
      if (!ext) return fail(c, 400, 'VALIDATION_ERROR', 'Logo must be PNG, JPEG, or WebP');
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Logo file cannot be empty');
      }
      if (bytes.byteLength > MAX_SIGNATURE_BYTES) {
        return fail(c, 413, 'FILE_TOO_LARGE', 'Logo image must be 512 KB or smaller');
      }
      const key = `clinics/${ctx.clinicId}/logos/${crypto.randomUUID()}.${ext}`;
      const meta = await storage.put(key, bytes, { contentType: mime });
      const logoUrl = `/api/settings/logo?key=${encodeURIComponent(meta.key)}`;
      await setLogo(dbs, ctx, logoUrl);
      return c.json({ ok: true, logo_url: logoUrl }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.delete('/api/settings/logo', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner', 'doctor']);
      await setLogo(needDbs(c), ctx, null);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/settings/logo', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }
      const key = c.req.query('key') ?? '';
      if (!key.startsWith(`clinics/${ctx.clinicId}/logos/`)) {
        return fail(c, 403, 'FORBIDDEN', 'You do not have access to this logo');
      }
      const obj = await storage.get(key);
      if (!obj) return fail(c, 404, 'NOT_FOUND', 'Logo not found');
      return new Response(new Uint8Array(obj.body), {
        status: 200,
        headers: {
          'content-type': obj.contentType,
          'cache-control': 'private, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/settings/staff/invite', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const dbs = needDbs(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = InviteStaffSchema.parse(raw);
      if (input.role === 'doctor') await refuseSecondDoctor(dbs, ctx);
      const mailer = await inviteMailer(c, 'clinic');

      const { row: outcome, email } = await withClinic(dbs.control.db, ctx, async (tx) => {
        const profileJson =
          input.doctor_profile === null ? null : JSON.stringify(input.doctor_profile);
        const rows = await tx.execute<{
          outcome: string;
          member_user_id: string | null;
          invite_id: string | null;
        }>(sql`
          SELECT outcome, member_user_id, invite_id
            FROM app.invite_clinic_member(
              ${ctx.clinicId}::uuid,
              ${input.email},
              ${input.full_name},
              ${input.role},
              ${profileJson}::text::jsonb
            )`);
        const row = rows[0];
        if (!row) throw new Error('invite_clinic_member returned no row');
        return { row, email: await startInviteEmail(tx, mailer, ctx.clinicId, row) };
      });

      await dbs.clinicDb.withClinic(ctx, async (tx) => {
        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.staff_invited',
          entity_type: outcome.outcome === 'member' ? 'membership' : 'invite',
          entity_id: outcome.member_user_id ?? outcome.invite_id,
          metadata: { role: input.role, outcome: outcome.outcome, mail: email.state },
        });
      });
      const mail = await deliver(dbs, ctx, email, outcome);

      return c.json(
        {
          ok: true,
          outcome: outcome.outcome,
          member_user_id: outcome.member_user_id,
          invite_id: outcome.invite_id,
          mail,
        },
        201,
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/settings/staff/invites/:id/send', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const inviteId = z.uuid().safeParse(c.req.param('id'));
      if (!inviteId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid invite id');
      const dbs = needDbs(c);
      const mailer = await inviteMailer(c, 'clinic');
      const invite = { invite_id: inviteId.data, member_user_id: null };

      let email: InviteEmail | undefined;
      await runStaffChange(dbs, ctx, async (tx) => {
        email = await startInviteEmail(tx, mailer, ctx.clinicId, invite);
        if (email.state !== 'sending') return null;
        return {
          action: 'clinic.staff_invite_emailed',
          entity_type: 'invite',
          entity_id: inviteId.data,
          metadata: { role: email.role },
        };
      });
      if (!email || email.state === 'not_found') {
        return fail(c, 404, 'NOT_FOUND', 'This invitation is not waiting any more');
      }
      return c.json({ ok: true, mail: await deliver(dbs, ctx, email, invite) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.delete('/api/settings/staff/invites/:id', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const inviteId = z.uuid().safeParse(c.req.param('id'));
      if (!inviteId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid invite id');
      const dbs = needDbs(c);

      let revoked = false;
      await runStaffChange(dbs, ctx, async (tx) => {
        const [row] = await tx
          .update(clinicInvites)
          .set({ status: 'revoked' })
          .where(
            and(
              eq(clinicInvites.clinic_id, ctx.clinicId),
              eq(clinicInvites.id, inviteId.data),
              eq(clinicInvites.status, 'pending'),
            ),
          )
          .returning({ id: clinicInvites.id, role: clinicInvites.role });
        if (!row) return null;
        revoked = true;
        return {
          action: 'clinic.staff_invite_revoked',
          entity_type: 'invite',
          entity_id: row.id,
          metadata: { role: row.role },
        };
      });

      if (!revoked) return fail(c, 404, 'NOT_FOUND', 'Pending invite not found');
      return c.json({ ok: true, id: inviteId.data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.patch('/api/settings/staff/members/:id', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const memberId = z.uuid().safeParse(c.req.param('id'));
      if (!memberId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid member id');
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = ChangeRoleSchema.parse(raw);
      const dbs = needDbs(c);
      if (input.role === 'doctor') await refuseSecondDoctor(dbs, ctx);

      let found = false;
      await runStaffChange(dbs, ctx, async (tx) => {
        const profileJson = input.doctor_profile ? JSON.stringify(input.doctor_profile) : null;
        const [row] = await tx.execute<{ member_user_id: string; previous_role: Role }>(sql`
          SELECT member_user_id, previous_role
            FROM app.change_clinic_member_role(
              ${ctx.clinicId}::uuid, ${memberId.data}::uuid, ${input.role}, ${profileJson}::text::jsonb
            )`);
        if (!row) return null;
        found = true;
        if (row.previous_role === input.role) return null;
        return {
          action: 'clinic.staff_role_changed',
          entity_type: 'membership',
          entity_id: row.member_user_id,
          metadata: { from_role: row.previous_role, to_role: input.role },
        };
      });

      if (!found) return fail(c, 404, 'NOT_FOUND', 'Staff member not found');
      return c.json({ ok: true, id: memberId.data, role: input.role });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Corrects a doctor's registration details. Their role, name and signature stay as they are.
  r.put('/api/settings/staff/members/:id/doctor', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const memberId = z.uuid().safeParse(c.req.param('id'));
      if (!memberId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid member id');
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = DoctorDetailsSchema.parse({
        ...EditDoctorSchema.parse(raw),
        signature_url: null,
      });
      const dbs = needDbs(c);

      let found = false;
      await runStaffChange(dbs, ctx, async (tx) => {
        const [row] = await tx.execute<{
          member_user_id: string;
          previous_profile: Record<string, unknown>;
        }>(sql`
          SELECT member_user_id, previous_profile
            FROM app.set_doctor_details(
              ${ctx.clinicId}::uuid, ${memberId.data}::uuid, ${JSON.stringify(input)}::text::jsonb
            )`);
        if (!row) return null;
        found = true;
        const changed = Object.keys(EditDoctorSchema.shape).filter(
          (key) =>
            JSON.stringify(row.previous_profile[key] ?? null) !==
            JSON.stringify(input[key as keyof typeof input]),
        );
        if (changed.length === 0) return null;
        return {
          action: 'clinic.doctor_details_changed',
          entity_type: 'membership',
          entity_id: row.member_user_id,
          metadata: { changed: changed.join(',') },
        };
      });

      if (!found) return fail(c, 404, 'NOT_FOUND', 'Doctor not found');
      return c.json({ ok: true, id: memberId.data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.delete('/api/settings/staff/members/:id', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const memberId = z.uuid().safeParse(c.req.param('id'));
      if (!memberId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid member id');
      const dbs = needDbs(c);

      let found = false;
      await runStaffChange(dbs, ctx, async (tx) => {
        const [row] = await tx.execute<{ member_user_id: string; previous_role: Role }>(sql`
          SELECT member_user_id, previous_role
            FROM app.remove_clinic_member(${ctx.clinicId}::uuid, ${memberId.data}::uuid)`);
        if (!row) return null;
        found = true;
        return {
          action: 'clinic.staff_removed',
          entity_type: 'membership',
          entity_id: row.member_user_id,
          metadata: { role: row.previous_role },
        };
      });

      if (!found) return fail(c, 404, 'NOT_FOUND', 'Staff member not found');
      return c.json({ ok: true, id: memberId.data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/audit-logs', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const dbs = needDbs(c);
      const actionFilter = (c.req.query('action') ?? '').trim();
      const entityTypeFilter = (c.req.query('entity_type') ?? '').trim();
      const limitRaw = Number(c.req.query('limit') ?? '50');
      const limit = Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(100, Math.floor(limitRaw)))
        : 50;

      const rows = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const conditions = [eq(auditLogs.clinic_id, ctx.clinicId)];
        if (actionFilter) conditions.push(eq(auditLogs.action, actionFilter));
        if (entityTypeFilter) conditions.push(eq(auditLogs.entity_type, entityTypeFilter));
        return tx
          .select({
            id: auditLogs.id,
            actor_user_id: auditLogs.actor_user_id,
            action: auditLogs.action,
            entity_type: auditLogs.entity_type,
            entity_id: auditLogs.entity_id,
            metadata: auditLogs.metadata,
            occurred_at: auditLogs.occurred_at,
          })
          .from(auditLogs)
          .where(and(...conditions))
          .orderBy(desc(auditLogs.occurred_at))
          .limit(limit);
      });

      // Map actor_user_id -> role & display label for owners/doctors only; non-privileged roles
      // see ids + role codes without extra staff metadata.
      let actorMap = new Map<string, { full_name: string; role: Role }>();
      if (ctx.role === 'owner' || ctx.role === 'doctor') {
        const staff = await withClinic(dbs.control.db, ctx, async (tx) =>
          tx
            .select({
              user_id: clinicMemberships.user_id,
              role: clinicMemberships.role,
              full_name: users.full_name,
            })
            .from(clinicMemberships)
            .innerJoin(users, eq(users.id, clinicMemberships.user_id))
            .where(eq(clinicMemberships.clinic_id, ctx.clinicId)),
        );
        actorMap = new Map(staff.map((m) => [m.user_id, { full_name: m.full_name, role: m.role }]));
      }

      const logs = rows.map((row) => {
        const actor = row.actor_user_id ? actorMap.get(row.actor_user_id) : undefined;
        return {
          id: row.id,
          actor_user_id: row.actor_user_id,
          actor_label: actor ? actor.full_name : row.actor_user_id ? 'Clinic Member' : 'System',
          actor_role: actor?.role ?? null,
          action: row.action,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          metadata: sanitizeAuditMetadata(row.metadata),
          occurred_at: row.occurred_at,
        };
      });

      return c.json({ ok: true, logs });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
