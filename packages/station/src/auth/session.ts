// Who is calling (T-009): the verified Better Auth session → user, their active memberships and
// the selected clinic + role, read from the control plane as clinic_app under RLS (withUser).
// Worker-safe (no node:*). Errors carry codes only, never PII.
import { and, eq, sql } from 'drizzle-orm';
import { withUser, type Db } from '@clinic-os/db/client';
import { clinicMemberships, clinics, users } from '@clinic-os/db/schema';
import type { Role } from '@clinic-os/schemas';
import { ADMIN_PERMISSIONS, type AdminLevel, type AdminPermission } from './admin-access';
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
  /** When THIS session last completed a TOTP verification (ISO timestamp, null if never). */
  totp_verified_at?: string | null;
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
 * Verifies the session cookie with Better Auth and loads the caller's context from the control
 * plane. null = not signed in (or the session's user is gone).
 */
export async function getAuthenticatedContext(
  auth: ClinicAuth,
  control: Db,
  headers: Headers,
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
  const wanted = requestedClinicId(headers);

  return withUser(control, { userId }, async (tx) => {
    const [dbUser] = await tx
      .select({
        id: users.id,
        email: users.email,
        full_name: users.full_name,
        is_super_admin: users.is_super_admin,
        two_factor_enabled: users.two_factor_enabled,
        admin_level: sql<AdminLevel | null>`app.admin_level()`,
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!dbUser) return null;

    const memberships = await tx
      .select({
        clinic_id: clinicMemberships.clinic_id,
        clinic_name: clinics.name,
        clinic_slug: clinics.slug,
        city: clinics.city,
        role: clinicMemberships.role,
      })
      .from(clinicMemberships)
      .innerJoin(clinics, eq(clinics.id, clinicMemberships.clinic_id))
      .where(and(eq(clinicMemberships.user_id, userId), eq(clinicMemberships.active, true)))
      .orderBy(clinics.name);

    const active = wanted
      ? memberships.find((m) => m.clinic_id === wanted)
      : memberships.length === 1
        ? memberships[0]
        : undefined;

    return {
      user: dbUser,
      memberships,
      activeClinicId: active?.clinic_id ?? null,
      activeRole: active?.role ?? null,
      totp_verified_at: totpVerifiedAt,
    };
  });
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
