// Shared by every Super Admin section: route types, id checks, replies and error mapping.
// Every route enforces assertSuperAdmin (is_super_admin && two_factor_enabled) and runs inside
// withUser(control.db, { userId }, ...) so Postgres RLS on the control plane enforces admin rights.
// Zero PHI exists in the control plane; no PII or secrets are ever logged.
import { AuthError } from '@clinic-os/station/auth';
import type { IntegrationEnv } from '@clinic-os/station/integrations';
import type { RealtimeEventInput } from '@clinic-os/station/realtime';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from '../auth-routes';

export type C = Context<{ Variables: AuthRouteVariables }>;

export type AdminRouter = Hono<{ Variables: AuthRouteVariables }>;

/** The clinic's database did not take the change, so the change must not be saved. */
export class SwitchNotSentError extends Error {
  constructor() {
    super("The clinic's database could not be reached, so nothing was changed. Try again.");
    this.name = 'SwitchNotSentError';
  }
}

export interface AdminDeps {
  /** The key that signs what is sent to a clinic's patient database. */
  getEncryptionKey: (c: C) => string | undefined;
  /** All settings of the connections. A part of them is not enough: the way to Razorpay is one. */
  getEnv: (c: C) => IntegrationEnv;
  /** Tells a clinic's open screens about a change. A failed send never undoes the saved change. */
  emit: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
}

export const UuidSchema = z.uuid();

export const DockIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9-]+$/);

class DbNotConfiguredError extends Error {}

export function fail(c: C, status: 400 | 401 | 403 | 404 | 409 | 503, code: string, error: string) {
  return c.json({ ok: false, code, error }, status);
}

export function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof SwitchNotSentError) {
    return fail(c, 503, 'CLINIC_DB_UNREACHABLE', err.message);
  }
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  const pgCode =
    typeof err === 'object' && err !== null && 'cause' in err
      ? (err.cause as { code?: string } | undefined)?.code
      : undefined;
  if (pgCode === '23514') {
    return fail(
      c,
      409,
      'SCRIBE_GATE_FAILED',
      'Latest eval run must pass (owner clips, India pipeline, 0 hallucinated doses, F1 >= 92%)',
    );
  }
  if (pgCode === '23503') {
    return fail(c, 400, 'INVALID_REFERENCE', 'Referenced clinic, dock, or plan does not exist');
  }
  if (pgCode === '23505') {
    return fail(c, 409, 'DUPLICATE_KEY', 'A record with that unique key already exists');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function needControlDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Control database is not configured');
  return dbs.control.db;
}

export function needDefaultPatientDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Patient database is not configured');
  return dbs.getDefaultPatientDb();
}

export function currentPeriodStart(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-01`;
}
