// Shared by the integrations and data mode sections (T-028, D-031): types, replies, error mapping.
// These routes map errors differently from the other sections, so they keep their own helpers.
// Secrets are encrypted with HKDF("integrations") from CLINIC_DB_ENCRYPTION_KEY and NEVER returned
// by any GET/PUT/POST response or logged.
import type { Db } from '@clinic-os/db/client';
import { ClinicDbCryptoError } from '@clinic-os/db/crypto';
import { providerConfigs } from '@clinic-os/db/schema';
import { AuthError } from '@clinic-os/station/auth';
import {
  IntegrationConfigError,
  IntegrationModeError,
  IntegrationValidationError,
  type FetchLike,
  type IntegrationEnv,
  type IntegrationRegistry,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from '../auth-routes';
import type { Env } from '../env';

export interface IntegrationRouteVariables extends AuthRouteVariables {
  integrationRegistry?: IntegrationRegistry;
  integrationsSnapshot?: RuntimeIntegrationsSnapshot;
  emailOtpConfigured?: boolean;
}

export type IntegrationContext = Context<{ Bindings: Env; Variables: IntegrationRouteVariables }>;

export type IntegrationRouter = Hono<{ Bindings: Env; Variables: IntegrationRouteVariables }>;

export interface IntegrationRouteOptions {
  registry: IntegrationRegistry;
  getEncryptionKey: (c: IntegrationContext) => string | undefined;
  getEnv: (c: IntegrationContext) => IntegrationEnv;
  fetch?: FetchLike;
}

export function failIntegration(
  c: IntegrationContext,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 502 | 503,
  code: string,
  error: string,
) {
  return c.json({ ok: false, code, error }, status);
}

export function handleIntegrationError(c: IntegrationContext, err: unknown): Response {
  if (err instanceof AuthError) return failIntegration(c, err.status, err.code, err.message);
  if (err instanceof IntegrationModeError) {
    return failIntegration(c, 409, 'MODE_GUARD_VIOLATION', err.message);
  }
  if (err instanceof IntegrationValidationError) {
    return failIntegration(c, 400, 'VALIDATION_ERROR', err.message);
  }
  if (err instanceof IntegrationConfigError) {
    return failIntegration(c, 400, 'INTEGRATION_CONFIG_ERROR', err.message);
  }
  if (err instanceof ClinicDbCryptoError) {
    return failIntegration(c, 503, 'ENCRYPTION_KEY_ERROR', err.message);
  }
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return failIntegration(
      c,
      400,
      'VALIDATION_ERROR',
      path ? `Check the field: ${path}` : 'Invalid input',
    );
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function needIntegrationControlDb(c: IntegrationContext): Db {
  const dbs = c.get('dbs');
  if (!dbs) {
    throw new IntegrationConfigError('Control database is not configured');
  }
  return dbs.control.db;
}

export function safeConfigView(row: typeof providerConfigs.$inferSelect) {
  return {
    kind: row.kind,
    provider_id: row.provider_id,
    enabled: row.enabled,
    settings: row.settings,
    secret_hints: row.secret_hints,
    has_secret: Boolean(row.secret_enc),
    version: row.version,
    updated_at: row.updated_at,
  };
}
