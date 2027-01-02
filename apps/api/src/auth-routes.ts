// Auth, workspace and onboarding routes on the Worker (T-009; ported from AGY's PR 16 Node
// routes). They run after the request-DB and session middlewares in index.ts, so every handler
// has c.var.dbs (control + patient router), c.var.betterAuth and c.var.session (verified).
// Responses carry codes and fixed messages only: no PII, no OTP codes (except the test-only
// inbox route, which exists only when AUTH_OTP_PROVIDER=test outside production/preview).
import type { RequestDbs } from './db';
import {
  AuthError,
  CLINIC_COOKIE,
  OnboardingError,
  OtpProviderNotConfiguredError,
  assertClinicRole,
  assertSignedIn,
  assertSuperAdmin,
  completeClinicOnboarding,
  getAuthenticatedContext,
  getClinicBootstrapState,
  normalizeIndianPhone,
  type AuthenticatedContext,
  type ClinicAuth,
  type EmailOtpProvider,
  type TestOtpInbox,
} from '@clinic-os/station/auth';
import { withUser } from '@clinic-os/db/client';
import { clinicMemberships, clinics } from '@clinic-os/db/schema';
import { ClinicDbError } from '@clinic-os/db/router';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthConfig } from './auth-config';

export interface AuthRouteVariables {
  dbs?: RequestDbs;
  betterAuth?: ClinicAuth;
  authConfig?: AuthConfig | null;
  session?: AuthenticatedContext | null;
  /** Present only when AUTH_OTP_PROVIDER=test (never production/preview). */
  testInbox?: TestOtpInbox;
  /** Set by index.ts when the resolved email OTP provider (env or DB config) is ready. */
  emailOtpConfigured?: boolean;
  /** The email provider chosen in the admin, for invitations (invite-email.ts). Rejects if refused. */
  emailProvider?: () => Promise<EmailOtpProvider>;
}

type C = Context<{ Variables: AuthRouteVariables }>;

const SelectWorkspaceSchema = z.strictObject({ clinic_id: z.uuid() });
const SyncDoctorProfileSchema = z.strictObject({
  source_clinic_id: z.uuid().optional(),
});
const WhatsAppSendSchema = z.strictObject({ phone: z.string().trim().min(8).max(20) });

const MAX_OWNED_CLINICS = 3;

interface DoctorProfileSummary {
  registration_number: string;
  council: string;
  qualifications: string[];
  specialty: string | null;
  cabin: string | null;
  has_signature: boolean;
}

function summarizeDoctorProfile(raw: unknown): DoctorProfileSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const registration_number =
    typeof obj.registration_number === 'string' ? obj.registration_number.trim() : '';
  const council = typeof obj.council === 'string' ? obj.council.trim() : '';
  const qualifications = Array.isArray(obj.qualifications)
    ? obj.qualifications.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
    : [];
  if (!registration_number || !council || qualifications.length === 0) return null;
  return {
    registration_number,
    council,
    qualifications,
    specialty:
      typeof obj.specialty === 'string' && obj.specialty.trim() ? obj.specialty.trim() : null,
    cabin: typeof obj.cabin === 'string' && obj.cabin.trim() ? obj.cabin.trim() : null,
    has_signature: typeof obj.signature_url === 'string' && obj.signature_url.trim().length > 0,
  };
}

function clinicCookie(c: C, clinicId: string): string {
  const env = c.get('authConfig')?.appEnv ?? 'production';
  const secure = env === 'development' || env === 'test' ? '' : '; Secure';
  return `${CLINIC_COOKIE}=${encodeURIComponent(clinicId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 501 | 503,
  code: string,
  error: string,
  extra = {},
) {
  return c.json({ ok: false, code, error, ...extra }, status);
}

/** Maps known errors to coded responses. Unknown errors become a bare 500 (nothing logged). */
function handle(c: C, err: unknown): Response {
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof z.ZodError) {
    // Field paths only: Zod messages can quote input (L-039).
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  if (err instanceof OnboardingError) {
    if (err.code === 'CLINIC_LIMIT' || err.code === 'ADD_CLINIC_OFF')
      return fail(c, 409, err.code, err.message);
    if (err.code === 'NOT_OWNER') return fail(c, 403, err.code, err.message);
    return fail(c, 503, err.code, err.message, { clinic_id: err.clinicId });
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'You do not have access to this clinic');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needDbs(c: C): RequestDbs {
  const dbs = c.get('dbs');
  if (!dbs || !c.get('betterAuth'))
    throw new AuthError(401, 'UNAUTHENTICATED', 'Sign-in is not available');
  return dbs;
}

export function registerAuthRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  // Test-only: read (and consume) the code a sign-in produced. 404 unless the test inbox exists.
  r.get('/api/auth/test-otp', (c) => {
    const inbox = c.get('testInbox');
    if (!inbox) return c.json({ ok: false, code: 'NOT_FOUND' }, 404);
    const channel = c.req.query('channel') === 'whatsapp' ? 'whatsapp' : 'email';
    const recipient = c.req.query('recipient')?.trim();
    if (!recipient) return fail(c, 400, 'VALIDATION_ERROR', 'recipient is required');
    const entry = inbox.take(channel, recipient);
    if (!entry) return c.json({ ok: false, code: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, otp: entry.otp, purpose: entry.purpose });
  });

  // WhatsApp OTP sits behind WhatsAppOtpProvider. Until Meta WABA verification (M3) the stub
  // refuses, and staff sign in with email OTP. Phone sign-in itself (Better Auth phoneNumber
  // plugin + a users.phone column) is a follow-up: see the T-009 report.
  r.post('/api/auth/whatsapp-otp/send', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Invalid JSON body');
    }
    const parsed = WhatsAppSendSchema.safeParse(body);
    const phone = parsed.success ? normalizeIndianPhone(parsed.data.phone) : '';
    if (!/^\+91[6-9][0-9]{9}$/.test(phone)) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Enter a valid +91 mobile number');
    }
    return fail(
      c,
      501,
      'WABA_NOT_CONFIGURED',
      'WhatsApp sign-in starts after Meta verification. Please use email for now.',
    );
  });

  // Better Auth: /api/auth/email-otp/send-verification-otp, /sign-in/email-otp, /get-session,
  // /sign-out, /two-factor/* …
  r.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const auth = c.get('betterAuth');
    if (!auth) return fail(c, 503, 'AUTH_NOT_CONFIGURED', 'Sign-in is not available');
    if (!c.get('authConfig')?.rateLimitReady) {
      return fail(c, 503, 'RATE_LIMIT_NOT_CONFIGURED', 'Sign-in is not available');
    }
    // No mail transport yet (unless configured via DB integrations or test inbox): say so instead
    // of letting Better Auth store a code that can never arrive.
    const otpReady = c.get('emailOtpConfigured') ?? c.get('authConfig')?.otpProvider === 'test';
    if (c.req.path.endsWith('/send-verification-otp') && !otpReady) {
      return fail(c, 503, 'OTP_NOT_CONFIGURED', 'Sign-in codes cannot be sent yet');
    }
    try {
      return await auth.handler(c.req.raw);
    } catch (err) {
      if (err instanceof OtpProviderNotConfiguredError) {
        return fail(c, 503, 'OTP_NOT_CONFIGURED', 'Sign-in codes cannot be sent yet');
      }
      return handle(c, err);
    }
  });

  r.get('/api/me', async (c) => {
    try {
      let s = assertSignedIn(c.get('session') ?? null);
      const dbs = c.get('dbs');
      const auth = c.get('betterAuth');
      if (dbs && auth) {
        const rows = await withUser(dbs.control.db, { userId: s.user.id }, (tx) =>
          tx.execute<{ accepted: number }>(sql`SELECT app.accept_clinic_invites() AS accepted`),
        );
        if ((rows[0]?.accepted ?? 0) > 0) {
          const refreshed = await getAuthenticatedContext(auth, dbs.control.db, c.req.raw.headers);
          if (refreshed) s = refreshed;
        }
      }
      return c.json({ ok: true, ...s });
    } catch (err) {
      return handle(c, err);
    }
  });

  r.post('/api/workspaces/select', async (c) => {
    try {
      const s = assertSignedIn(c.get('session') ?? null);
      const { clinic_id } = SelectWorkspaceSchema.parse(await c.req.json().catch(() => ({})));
      const m = s.memberships.find((x) => x.clinic_id === clinic_id);
      if (!m) throw new AuthError(403, 'FORBIDDEN', 'You do not have access to this clinic');
      c.header('Set-Cookie', clinicCookie(c, m.clinic_id));
      return c.json({ ok: true, activeClinicId: m.clinic_id, activeRole: m.role });
    } catch (err) {
      return handle(c, err);
    }
  });

  // Multi-clinic hub summary: active memberships + non-PHI today IST aggregate counts.
  r.get('/api/workspaces/summary', async (c) => {
    try {
      const s = assertSignedIn(c.get('session') ?? null);
      const dbs = needDbs(c);

      const rows = await withUser(dbs.control.db, { userId: s.user.id }, (tx) =>
        tx
          .select({
            clinic_id: clinics.id,
            clinic_name: clinics.name,
            clinic_slug: clinics.slug,
            city: clinics.city,
            state: clinics.state,
            role: clinicMemberships.role,
            doctor_profile: clinicMemberships.doctor_profile,
            agreement: sql<string | null>`app.agreement_state(${clinics.id})`,
          })
          .from(clinicMemberships)
          .innerJoin(clinics, eq(clinics.id, clinicMemberships.clinic_id))
          .where(and(eq(clinicMemberships.user_id, s.user.id), eq(clinicMemberships.active, true)))
          .orderBy(asc(clinics.name), asc(clinics.id)),
      );

      const summaries = [];
      for (const m of rows) {
        let waiting_count: number | null = null;
        let in_consult_count: number | null = null;
        let completed_today: number | null = null;
        let appointments_today: number | null = null;

        try {
          const stats = await dbs.clinicDb.withClinic(
            { userId: s.user.id, clinicId: m.clinic_id },
            async (tx) => {
              const encRows = await tx.execute<{
                waiting_count: number;
                in_consult_count: number;
                completed_today: number;
              }>(sql`
                SELECT
                  count(*) FILTER (WHERE status = 'waiting')::int AS waiting_count,
                  count(*) FILTER (WHERE status = 'in_consult')::int AS in_consult_count,
                  count(*) FILTER (WHERE status = 'completed')::int AS completed_today
                FROM encounters
                WHERE clinic_id = ${m.clinic_id}::uuid
                  AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
              `);
              const dockRows = await tx.execute<{ enabled: boolean }>(sql`
                SELECT app.has_dock(${m.clinic_id}::uuid, 'appointments') AS enabled
              `);
              let appts: number | null = null;
              if (dockRows[0]?.enabled) {
                const apptRows = await tx.execute<{ count: number }>(sql`
                  SELECT count(*)::int AS count
                  FROM dk_appointments_bookings
                  WHERE clinic_id = ${m.clinic_id}::uuid
                    AND slot_date = (now() AT TIME ZONE 'Asia/Kolkata')::date
                    AND status IN ('booked', 'checked_in')
                `);
                appts = Number(apptRows[0]?.count ?? 0);
              }
              return {
                waiting_count: Number(encRows[0]?.waiting_count ?? 0),
                in_consult_count: Number(encRows[0]?.in_consult_count ?? 0),
                completed_today: Number(encRows[0]?.completed_today ?? 0),
                appointments_today: appts,
              };
            },
          );
          waiting_count = stats.waiting_count;
          in_consult_count = stats.in_consult_count;
          completed_today = stats.completed_today;
          appointments_today = stats.appointments_today;
        } catch {
          // Keep null counts when a clinic's patient DB is temporarily unavailable.
        }

        summaries.push({
          clinic_id: m.clinic_id,
          clinic_name: m.clinic_name,
          clinic_slug: m.clinic_slug,
          city: m.city,
          state: m.state,
          role: m.role,
          /** Closed until its price is set, its owner has agreed, or its first payment is in. */
          opens_after:
            m.agreement === 'price' || m.agreement === 'payment'
              ? m.agreement
              : m.agreement === 'first'
                ? 'agreement'
                : null,
          doctor_profile_summary:
            m.role === 'doctor' ? summarizeDoctorProfile(m.doctor_profile) : null,
          waiting_count,
          in_consult_count,
          completed_today,
          appointments_today,
        });
      }

      const owned_count = rows.filter((m) => m.role === 'owner').length;
      return c.json({
        ok: true,
        activeClinicId: s.activeClinicId,
        owned_count,
        max_owned_clinics: MAX_OWNED_CLINICS,
        may_add_clinic: s.mayAddClinic === true,
        clinics: summaries,
      });
    } catch (err) {
      return handle(c, err);
    }
  });

  // Copies a doctor's own credentials to their other active doctor memberships, keeping each cabin.
  r.post('/api/workspaces/sync-doctor-profile', async (c) => {
    try {
      const s = assertSignedIn(c.get('session') ?? null);
      const dbs = needDbs(c);
      const body = SyncDoctorProfileSchema.parse(await c.req.json().catch(() => ({})));
      const sourceClinicId = body.source_clinic_id ?? s.activeClinicId;
      if (!sourceClinicId) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Choose a source clinic first');
      }
      const sourceMembership = s.memberships.find(
        (m) => m.clinic_id === sourceClinicId && m.role === 'doctor',
      );
      if (!sourceMembership) {
        throw new AuthError(
          403,
          'FORBIDDEN',
          'You need an active doctor profile in the source clinic to sync credentials',
        );
      }

      const rows = await withUser(dbs.control.db, { userId: s.user.id }, (tx) =>
        tx.execute<{ updated_count: number }>(sql`
          SELECT app.sync_own_doctor_profile(${sourceClinicId}::uuid) AS updated_count
        `),
      );
      return c.json({ ok: true, updated_count: Number(rows[0]?.updated_count ?? 0) });
    } catch (err) {
      return handle(c, err);
    }
  });

  r.post('/api/onboarding/complete', async (c) => {
    /** The clinic to open next: the new one, or the one that was open if the new one is closed. */
    const goOn = async (made: string): Promise<boolean> => {
      const s = assertSignedIn(c.get('session') ?? null);
      const [row] = await withUser(needDbs(c).control.db, { userId: s.user.id }, (tx) =>
        tx.execute<{ closed: boolean }>(
          sql`SELECT app.agreement_state(${made}::uuid) IS NOT NULL AS closed`,
        ),
      );
      const closed = row?.closed === true;
      const open = (closed && s.activeClinicId) || made;
      c.header('Set-Cookie', clinicCookie(c, open));
      return closed;
    };
    try {
      const s = assertSignedIn(c.get('session') ?? null);
      const dbs = needDbs(c);
      const owned = s.memberships.filter((m) => m.role === 'owner').map((m) => m.clinic_id);
      const body: unknown = await c.req.json().catch(() => ({}));
      const result = await completeClinicOnboarding(
        { control: dbs.control.db, clinicDb: dbs.clinicDb },
        s.user.id,
        owned,
        body,
      );
      const opens_later = await goOn(result.clinic.id);
      return c.json({ ok: true, ...result, opens_later }, 201);
    } catch (err) {
      if (err instanceof OnboardingError && err.clinicId) await goOn(err.clinicId);
      return handle(c, err);
    }
  });

  r.get('/api/clinic/bootstrap', async (c) => {
    try {
      const { userId, clinicId, role } = assertClinicRole(c.get('session') ?? null, [
        'owner',
        'doctor',
        'receptionist',
        'nurse',
        'lab',
      ]);
      const dbs = needDbs(c);
      const state = await getClinicBootstrapState(
        { control: dbs.control.db, clinicDb: dbs.clinicDb },
        { userId, clinicId },
      );
      return c.json({ ok: true, role, ...state });
    } catch (err) {
      return handle(c, err);
    }
  });

  // Super-admin gate (T-010 builds the admin API behind it): TOTP 2FA is mandatory.
  r.get('/api/admin/whoami', (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      return c.json({ ok: true, userId, twoFactor: true });
    } catch (err) {
      return handle(c, err);
    }
  });
}
