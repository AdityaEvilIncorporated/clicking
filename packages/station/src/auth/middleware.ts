// The session middleware other docks build on (T-009). Reception (T-011) and consult (T-022)
// get user, clinic and role from the VERIFIED Better Auth session, never from the client:
//
//   app.use('/api/*', sessionMiddleware({ getAuth, getControl }))
//   → c.var.session  AuthenticatedContext | null   (user + memberships)
//   → c.var.clinic   { userId, clinicId }          only for an ACTIVE membership of the clinic
//   → c.var.role     owner | doctor | receptionist | nurse
//
// Then query the clinic's patient DB with the router's withClinic(c.var.clinic, fn) (dock
// handlers: clinicTx(c, fn)), which re-checks the membership in the control plane and refreshes
// the patient DB mirror before RLS runs (T-018). Worker-safe.
import type { Db } from '@clinic-os/db/client';
import type { Role } from '@clinic-os/schemas';
import type { Context, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { ClinicAuth } from './better-auth';
import {
  AuthError,
  assertClinicRole,
  assertSuperAdmin,
  getAuthenticatedContext,
  type AuthenticatedContext,
  type SessionReads,
} from './session';

export interface SessionVariables {
  session?: AuthenticatedContext | null;
  clinic?: { userId: string; clinicId: string };
  role?: Role;
}
export interface SessionEnv {
  Variables: SessionVariables;
}

export interface SessionMiddlewareOptions<C extends Context = Context> {
  /** Better Auth for this request (clinic_auth on the control plane). undefined = auth off. */
  getAuth: (c: C) => ClinicAuth | undefined;
  /** Control plane as clinic_app for this request. */
  getControl: (c: C) => Db | undefined;
  /** What else this call needs from the control plane, to be read together with the session. */
  alongside?: (c: C) => SessionReads | undefined;
}

/** Sets c.var.session / clinic / role. Never refuses by itself: use requireRole() for that. */
export function sessionMiddleware<C extends Context = Context>(
  opts: SessionMiddlewareOptions<C>,
): MiddlewareHandler {
  return async (c, next) => {
    const auth = opts.getAuth(c as unknown as C);
    const control = opts.getControl(c as unknown as C);
    let session: AuthenticatedContext | null = null;
    if (auth && control) {
      const alongside = opts.alongside?.(c as unknown as C);
      session = await getAuthenticatedContext(auth, control, c.req.raw.headers, alongside);
    }
    c.set('session', session);
    if (session?.activeClinicId && session.activeRole) {
      c.set('clinic', { userId: session.user.id, clinicId: session.activeClinicId });
      c.set('role', session.activeRole);
    }
    await next();
  };
}

/** Error bodies: a code and a fixed message only. */
export function authErrorResponse(c: Context, err: AuthError): Response {
  return c.json({ ok: false, code: err.code, error: err.message }, err.status);
}

/** 401 without a session, 403 without an active clinic or with a role not in `roles`. */
export function requireRole(...roles: Role[]): MiddlewareHandler<SessionEnv> {
  return createMiddleware<SessionEnv>(async (c, next) => {
    try {
      assertClinicRole(c.get('session') ?? null, roles);
    } catch (err) {
      if (err instanceof AuthError) return authErrorResponse(c, err);
      throw err;
    }
    await next();
  });
}

/** Super admin with TOTP 2FA turned on (mandatory). */
export function requireSuperAdmin(): MiddlewareHandler<SessionEnv> {
  return createMiddleware<SessionEnv>(async (c, next) => {
    try {
      assertSuperAdmin(c.get('session') ?? null);
    } catch (err) {
      if (err instanceof AuthError) return authErrorResponse(c, err);
      throw err;
    }
    await next();
  });
}
