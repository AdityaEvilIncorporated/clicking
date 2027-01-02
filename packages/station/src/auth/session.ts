// Who is calling (T-009): the verified Better Auth session → user, their active memberships and
// the selected clinic + role, read from the control plane as clinic_app under RLS.
// Worker-safe (no node:*). Errors carry codes only, never PII.
import { sql, type SQLWrapper } from 'drizzle-orm';
import { readTogether, type Db, type Row } from '@clinic-os/db/client';
import { readChecksOff, type Role, type SwitchableCheck } from '@clinic-os/schemas';
import { ADMIN_PERMISSIONS, type AdminLevel, type AdminPermission } from './admin-access';
import { evaluateClinicAccess, type ClinicAccessState } from './access';
import type { ClinicAuth } from './better-auth';

export const CLINIC_COOKIE = 'clinic_os_clinic_id';
export const CLINIC_HEADER = 'x-clinic-id';
/** Fresh TOTP window for super-admin routes and `/two-factor/disable` (12 hours). */
export const TOTP_FRESH_MS = 12 * 60 * 60 * 1000;

export function isTotpFresh(
  totpVerifiedAt: string | Date | null | undefined,
  now = Date.now(),
): boolean {
  if (!totpVerifiedAt) return false;
  const ms = totpVerifiedAt instanceof Date ? totpVerifiedAt.getTime() : Date.parse(totpVerifiedAt);
  return Number.isFinite(ms) && ms <= now && now - ms <= TOTP_FRESH_MS;
}

export interface WorkspaceMembership {
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string | null;
  role: Role;
}

export interface AuthenticatedContext {
  user: {
    id: string;
    email: string;
    full_name: string;
    is_super_admin: boolean;
    two_factor_enabled: boolean;
    /** Admin level (T-070), read again on every request. null = no admin access. */
    admin_level?: AdminLevel | null;
  };
  memberships: WorkspaceMembership[];
  /** The selected clinic (header, cookie, or the only membership); null if none/invalid. */
  activeClinicId: string | null;
  activeRole: Role | null;
  /** Live subscription access state for the active clinic (T-156). */
  clinicAccess?: ClinicAccessState;
  /** Prescription checks switched off for the active clinic (D-067). Left out: all are on. */
  checksOff?: SwitchableCheck[];
  /** AnAtom asks the owner of the active clinic to agree to the terms (T-182). */
  agreementAsked?: boolean;
  /** An owner who may add another clinic: "Multiple clinics" is on and the limit not reached (T-184). */
  mayAddClinic?: boolean;
  /** When THIS session last completed a TOTP verification (ISO timestamp, null if never). */
  totp_verified_at?: string | null;
  /** When THIS session began, which is when its code was entered (ISO timestamp). */
  signed_in_at?: string | null;
}

export type AuthErrorCode =
  'UNAUTHENTICATED' | 'FORBIDDEN' | 'TWO_FACTOR_REQUIRED' | 'CLINIC_REQUIRED';

export class AuthError extends Error {
  override readonly name = 'AuthError';
  constructor(
    readonly status: 401 | 403,
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) {
      try {
        return decodeURIComponent(trimmed.slice(eq + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The clinic the request asks for (X-Clinic-Id header wins over the cookie), if well-formed. */
export function requestedClinicId(headers: Headers): string | null {
  const raw =
    headers.get(CLINIC_HEADER)?.trim() ||
    extractCookieValue(headers.get('cookie'), CLINIC_COOKIE) ||
    null;
  return raw && UUID.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Other control-plane reads of the same call, sent together with the session's own (T-117). They
 * run as the signed-in user in the clinic that the request asks for.
 */
export interface SessionReads {
  /** Checked uuids and constants only: see readTogether(). */
  queries: (ctx: { userId: string; clinicId: string }) => SQLWrapper[] | Promise<SQLWrapper[]>;
  /** Called only when the user is an active member of that clinic. Rows in the queries' order. */
  use: (ctx: { userId: string; clinicId: string }, rows: Row[][]) => void | Promise<void>;
}

/**
 * The user's rights and every active membership: one row for each, or one with an empty clinic.
 * The user's own row is not read again here: Better Auth has just read it for this call. (Under
 * its row rules, reading `users` also goes through every clinic's memberships.)
 */
const rightsQuery = (userId: string) => sql`
  SELECT app.is_super_admin() AS is_super_admin, app.admin_level() AS admin_level,
         (SELECT app.may_add_clinic()) AS may_add_clinic,
         m.clinic_id, c.name AS clinic_name, c.slug AS clinic_slug, c.city, m.role,
         sub.status AS sub_status, sub.ends_at AS sub_ends_at,
         sub.notice_sent_at AS sub_notice_sent_at, sub.notice_note AS sub_notice_note,
         app.agreement_state(m.clinic_id) AS agreement, app.checks_off(m.clinic_id) AS checks_off
    FROM (SELECT 1) AS one
    LEFT JOIN (clinic_memberships m JOIN clinics c ON c.id = m.clinic_id)
      ON m.user_id = ${userId}::uuid AND m.active
    LEFT JOIN LATERAL app.clinic_access_row(m.clinic_id) sub ON m.clinic_id IS NOT NULL
   ORDER BY c.name`;

type RightsRow = Pick<AuthenticatedContext['user'], 'is_super_admin' | 'admin_level'> &
  (WorkspaceMembership | { [K in keyof WorkspaceMembership]: null }) & {
    sub_status: string | null;
    sub_ends_at: string | Date | null;
    sub_notice_sent_at: string | Date | null;
    sub_notice_note: string | null;
    agreement: 'first' | 'price' | 'payment' | 'asked' | null;
    may_add_clinic: boolean;
    checks_off: unknown;
  };

/** The database refused a query (SQLSTATE), as opposed to not being reachable. */
function refusedByDatabase(err: unknown): boolean {
  const code = (err as { cause?: { code?: unknown } }).cause?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

/**
 * Verifies the session cookie with Better Auth and loads the caller's context from the control
 * plane. null = not signed in (or the session's user is gone).
 */
export async function getAuthenticatedContext(
  auth: ClinicAuth,
  control: Db,
  headers: Headers,
  alongside?: SessionReads,
): Promise<AuthenticatedContext | null> {
  const session = await auth.api.getSession({ headers });
  const userId = session?.user?.id;
  if (!userId || !UUID.test(userId)) return null;
  const rawTotp = (session.session as { totpVerifiedAt?: Date | string | null }).totpVerifiedAt;
  const totpVerifiedAt =
    rawTotp instanceof Date
      ? rawTotp.toISOString()
      : typeof rawTotp === 'string' && rawTotp
        ? rawTotp
        : null;
  const signedInAt = new Date(session.session.createdAt);
  const wanted = requestedClinicId(headers);

  const asked = { userId, clinicId: wanted };
  const extra = alongside && wanted ? await alongside.queries({ userId, clinicId: wanted }) : [];
  let results: Row[][];
  try {
    results = await readTogether(control, asked, [rightsQuery(userId), ...extra]);
  } catch (err) {
    if (extra.length === 0 || !refusedByDatabase(err)) throw err;
    // One of the other reads failed. Who is signed in doesn't depend on it: whoever needs that
    // read makes it on its own, and reports its own error.
    results = await readTogether(control, asked, [rightsQuery(userId)]);
  }
  const rows = (results[0] ?? []) as unknown as RightsRow[];
  const [first] = rows;
  if (!first) return null;

  const memberships = rows.flatMap((r): WorkspaceMembership[] =>
    r.clinic_id === null
      ? []
      : [
          {
            clinic_id: r.clinic_id,
            clinic_name: r.clinic_name,
            clinic_slug: r.clinic_slug,
            city: r.city,
            role: r.role,
          },
        ],
  );
  const activeRow = wanted
    ? rows.find((r) => r.clinic_id === wanted)
    : memberships.length === 1
      ? rows.find((r) => r.clinic_id === memberships[0]?.clinic_id)
      : undefined;
  const active = wanted
    ? memberships.find((m) => m.clinic_id === wanted)
    : memberships.length === 1
      ? memberships[0]
      : undefined;
  const subscriptionAccess = activeRow
    ? evaluateClinicAccess({
        status: activeRow.sub_status,
        ends_at: activeRow.sub_ends_at,
        notice_sent_at: activeRow.sub_notice_sent_at,
        notice_note: activeRow.sub_notice_note,
      })
    : undefined;
  // Nobody works in a new clinic before its owner has agreed and its first payment has come in, and an
  // added one needs its price first.
  // A pause or cancellation says more.
  const closed = { first: 'agreement', price: 'price', payment: 'payment', asked: null } as const;
  const reason = activeRow?.agreement ? closed[activeRow.agreement] : null;
  const clinicAccess: ClinicAccessState | undefined =
    subscriptionAccess && reason && subscriptionAccess.kind !== 'blocked'
      ? { ...subscriptionAccess, kind: 'blocked', reason }
      : subscriptionAccess;
  const checksOff = readChecksOff(activeRow?.checks_off);
  if (active && alongside && extra.length > 0 && results.length === extra.length + 1) {
    await alongside.use({ userId, clinicId: active.clinic_id }, results.slice(1));
  }

  return {
    user: {
      id: userId,
      email: session.user.email,
      full_name: session.user.name,
      is_super_admin: first.is_super_admin,
      two_factor_enabled:
        (session.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled === true,
      admin_level: first.admin_level ?? null,
    },
    memberships,
    activeClinicId: active?.clinic_id ?? null,
    activeRole: active?.role ?? null,
    ...(clinicAccess ? { clinicAccess } : {}),
    ...(checksOff.length > 0 ? { checksOff } : {}),
    ...((activeRow?.agreement === 'first' || activeRow?.agreement === 'asked') &&
    active?.role === 'owner'
      ? { agreementAsked: true }
      : {}),
    ...(first.may_add_clinic && memberships.some((m) => m.role === 'owner')
      ? { mayAddClinic: true }
      : {}),
    totp_verified_at: totpVerifiedAt,
    signed_in_at: Number.isNaN(signedInAt.getTime()) ? null : signedInAt.toISOString(),
  };
}

/** How recent a code must be before something that an unlocked computer must not be enough for. */
export const RECENT_CODE_MS = 10 * 60 * 1000;

/**
 * Which code this person must enter first, or null when they just did: the authenticator's where
 * it is on, otherwise a new sign-in with an emailed code.
 */
export function codeNeeded(ctx: AuthenticatedContext, now = Date.now()): 'app' | 'email' | null {
  const app = ctx.user.two_factor_enabled;
  const at = Date.parse((app ? ctx.totp_verified_at : ctx.signed_in_at) ?? '');
  // Not a number is not recent either.
  if (at <= now && now - at <= RECENT_CODE_MS) return null;
  return app ? 'app' : 'email';
}

export function assertSignedIn(ctx: AuthenticatedContext | null): AuthenticatedContext {
  if (!ctx) throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in required');
  return ctx;
}

/** The active clinic + role, if the role is allowed. */
export function assertClinicRole(
  ctx: AuthenticatedContext | null,
  allowedRoles: readonly Role[],
): { userId: string; clinicId: string; role: Role } {
  const c = assertSignedIn(ctx);
  if (!c.activeClinicId || !c.activeRole) {
    throw new AuthError(403, 'CLINIC_REQUIRED', 'Select a clinic workspace');
  }
  if (!allowedRoles.includes(c.activeRole)) {
    throw new AuthError(403, 'FORBIDDEN', 'Your role cannot do this');
  }
  return { userId: c.user.id, clinicId: c.activeClinicId, role: c.activeRole };
}

/**
 * Super admin, with TOTP 2FA mandatory AND verified on THIS session within the last 12 hours:
 * a session created before TOTP was enabled (or with a stale TOTP check) is refused until the
 * admin completes a fresh `/two-factor/verify-totp`.
 */
export function assertSuperAdmin(
  ctx: AuthenticatedContext | null,
  now = Date.now(),
): { userId: string } {
  const c = assertSignedIn(ctx);
  if (!c.user.is_super_admin) throw new AuthError(403, 'FORBIDDEN', 'Super admin only');
  assertFreshAuthenticator(c, now);
  return { userId: c.user.id };
}

/** Any admin level that has the permission, with the same authenticator rule as a super admin. */
export function assertAdmin(
  ctx: AuthenticatedContext | null,
  permission: AdminPermission,
  now = Date.now(),
): { userId: string; level: AdminLevel } {
  const c = assertSignedIn(ctx);
  const level = c.user.is_super_admin ? 'super_admin' : (c.user.admin_level ?? null);
  if (!level) throw new AuthError(403, 'FORBIDDEN', 'This account has no admin access');
  const allowed: readonly AdminLevel[] = ADMIN_PERMISSIONS[permission];
  if (!allowed.includes(level)) {
    throw new AuthError(403, 'FORBIDDEN', 'Your admin level cannot do this');
  }
  assertFreshAuthenticator(c, now);
  return { userId: c.user.id, level };
}

function assertFreshAuthenticator(c: AuthenticatedContext, now: number): void {
  if (!c.user.two_factor_enabled) {
    throw new AuthError(403, 'TWO_FACTOR_REQUIRED', 'Turn on authenticator-app 2FA first');
  }
  if (!isTotpFresh(c.totp_verified_at, now)) {
    throw new AuthError(
      403,
      'TWO_FACTOR_REQUIRED',
      'Verify your authenticator-app code again to continue',
    );
  }
}
