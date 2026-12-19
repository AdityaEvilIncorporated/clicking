import { and, count, eq } from 'drizzle-orm';
import {
  clinicMemberships,
  clinics,
  clinicSettings,
  encounters,
  users,
  withClinic,
  withUser,
  type Db,
} from '@clinic-os/db';
import type { Role } from '@clinic-os/schemas';
import type { ClinicAuth } from './better-auth';

export interface WorkspaceMembership {
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string | null;
  role: Role;
  doctor_profile: unknown | null;
}

export interface AuthenticatedContext {
  user: {
    id: string;
    email: string;
    full_name: string;
    is_super_admin: boolean;
    two_factor_enabled: boolean;
  };
  memberships: WorkspaceMembership[];
  activeClinicId: string | null;
  activeRole: Role | null;
}

export class AuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code: 'UNAUTHENTICATED' | 'FORBIDDEN' | 'TWO_FACTOR_REQUIRED' | 'CLINIC_REQUIRED',
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    if (trimmed.slice(0, eqIndex) === name) {
      return decodeURIComponent(trimmed.slice(eqIndex + 1));
    }
  }
  return null;
}

export async function getAuthenticatedContext(
  auth: ClinicAuth,
  appDb: Db,
  headers: Headers,
): Promise<AuthenticatedContext | null> {
  const session = await auth.api.getSession({ headers });
  if (!session?.user?.id) {
    return null;
  }

  const userId = session.user.id;
  const requestedClinicId =
    headers.get('x-clinic-id')?.trim() ||
    extractCookieValue(headers.get('cookie'), 'clinic_os_clinic_id') ||
    null;

  return withUser(appDb, { userId }, async (tx) => {
    const [dbUser] = await tx
      .select({
        id: users.id,
        email: users.email,
        full_name: users.full_name,
        is_super_admin: users.is_super_admin,
        two_factor_enabled: users.two_factor_enabled,
      })
      .from(users)
      .where(eq(users.id, userId));

    if (!dbUser) {
      return null;
    }

    const rows = await tx
      .select({
        clinic_id: clinicMemberships.clinic_id,
        clinic_name: clinics.name,
        clinic_slug: clinics.slug,
        city: clinics.city,
        role: clinicMemberships.role,
        doctor_profile: clinicMemberships.doctor_profile,
      })
      .from(clinicMemberships)
      .innerJoin(clinics, eq(clinics.id, clinicMemberships.clinic_id))
      .where(and(eq(clinicMemberships.user_id, userId), eq(clinicMemberships.active, true)));

    const matched = requestedClinicId
      ? rows.find((m) => m.clinic_id === requestedClinicId)
      : rows.length === 1
        ? rows[0]
        : undefined;

    return {
      user: dbUser,
      memberships: rows,
      activeClinicId: matched?.clinic_id ?? null,
      activeRole: matched?.role ?? null,
    };
  });
}

export function assertClinicRole(
  ctx: AuthenticatedContext | null,
  allowedRoles: readonly Role[],
): { userId: string; clinicId: string; role: Role } {
  if (!ctx) {
    throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in required');
  }
  if (!ctx.activeClinicId || !ctx.activeRole) {
    throw new AuthError(403, 'CLINIC_REQUIRED', 'Select an active clinic workspace');
  }
  if (!allowedRoles.includes(ctx.activeRole)) {
    throw new AuthError(403, 'FORBIDDEN', 'Insufficient role permissions for this clinic');
  }
  return {
    userId: ctx.user.id,
    clinicId: ctx.activeClinicId,
    role: ctx.activeRole,
  };
}

export function assertSuperAdmin(ctx: AuthenticatedContext | null): { userId: string } {
  if (!ctx) {
    throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in required');
  }
  if (!ctx.user.is_super_admin) {
    throw new AuthError(403, 'FORBIDDEN', 'Super admin access required');
  }
  if (!ctx.user.two_factor_enabled) {
    throw new AuthError(
      403,
      'TWO_FACTOR_REQUIRED',
      'Mandatory TOTP 2FA must be enabled for super admin access',
    );
  }
  return { userId: ctx.user.id };
}

export async function getClinicBootstrapState(
  appDb: Db,
  userId: string,
  clinicId: string,
) {
  return withClinic(appDb, { userId, clinicId }, async (tx) => {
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

    const [settings] = await tx
      .select({
        practice_type: clinicSettings.practice_type,
        phone: clinicSettings.phone,
        letterhead: clinicSettings.letterhead,
        owner_doctor_profile: clinicSettings.owner_doctor_profile,
      })
      .from(clinicSettings)
      .where(eq(clinicSettings.clinic_id, clinicId));

    const [queueRow] = await tx.select({ value: count() }).from(encounters);

    return {
      clinic: clinic ?? null,
      settings: settings ?? null,
      queueCount: Number(queueRow?.value ?? 0),
    };
  });
}
