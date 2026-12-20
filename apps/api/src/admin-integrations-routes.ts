// Super Admin Integrations & Data Mode API routes (T-028, D-031).
// Every route enforces assertSuperAdmin (is_super_admin && two_factor_enabled && fresh TOTP)
// and executes under withUser(control, { userId }, ...) so control-plane RLS enforces admin access.
// Secrets are encrypted with HKDF("integrations") from CLINIC_DB_ENCRYPTION_KEY and NEVER returned
// by any GET/PUT/POST response or logged.
import { withUser, type Db } from '@clinic-os/db/client';
import {
  ClinicDbCryptoError,
  decryptIntegrationSecrets,
  deriveIntegrationsKey,
  encryptIntegrationSecrets,
} from '@clinic-os/db/crypto';
import {
  platformAuditEvents,
  providerConfigs,
  scribeEvalRuns,
  systemSettings,
} from '@clinic-os/db/schema';
import { AuthError, assertSuperAdmin } from '@clinic-os/station/auth';
import {
  DEFAULT_SNAPSHOT,
  findProviderDefinition,
  IntegrationConfigError,
  IntegrationKindSchema,
  IntegrationModeError,
  IntegrationRegistry,
  IntegrationValidationError,
  listProviderDescriptors,
  testProviderConnection,
  validateProviderPayload,
  type DataMode,
  type FetchLike,
  type IntegrationEnv,
  type IntegrationKind,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';
import type { Env } from './env';

export interface IntegrationRouteVariables extends AuthRouteVariables {
  integrationRegistry?: IntegrationRegistry;
  integrationsSnapshot?: RuntimeIntegrationsSnapshot;
  emailOtpConfigured?: boolean;
}

type C = Context<{ Bindings: Env; Variables: IntegrationRouteVariables }>;

export interface AdminIntegrationsRouteOptions {
  registry: IntegrationRegistry;
  getEncryptionKey: (c: C) => string | undefined;
  getEnv: (c: C) => IntegrationEnv;
  fetch?: FetchLike;
}

const SaveIntegrationSchema = z.strictObject({
  provider_id: z.string().trim().min(2).max(64).regex(/^[a-z0-9._-]+$/),
  settings: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
});

const TestIntegrationSchema = z.strictObject({
  provider_id: z.string().trim().min(2).max(64).regex(/^[a-z0-9._-]+$/),
  settings: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
});

const UpdateDataModeSchema = z.strictObject({
  data_mode: z.enum(['synthetic', 'real']),
  confirm_pilot_and_consent: z.boolean().optional(),
});

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 502 | 503,
  code: string,
  error: string,
) {
  return c.json({ ok: false, code, error }, status);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof IntegrationModeError) {
    return fail(c, 409, 'MODE_GUARD_VIOLATION', err.message);
  }
  if (err instanceof IntegrationValidationError) {
    return fail(c, 400, 'VALIDATION_ERROR', err.message);
  }
  if (err instanceof IntegrationConfigError) {
    return fail(c, 400, 'INTEGRATION_CONFIG_ERROR', err.message);
  }
  if (err instanceof ClinicDbCryptoError) {
    return fail(c, 503, 'ENCRYPTION_KEY_ERROR', err.message);
  }
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needControl(c: C): Db {
  const dbs = c.get('dbs');
  if (!dbs) {
    throw new IntegrationConfigError('Control database is not configured');
  }
  return dbs.control.db;
}

function safeConfigView(row: typeof providerConfigs.$inferSelect) {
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

async function computeRealModeEligibility(
  tx: Parameters<Parameters<typeof withUser>[2]>[0],
  configs: Array<typeof providerConfigs.$inferSelect>,
) {
  const aiCfg = configs.find((cfg) => cfg.kind === 'ai' && cfg.enabled);
  const aiDef = aiCfg ? findProviderDefinition('ai', aiCfg.provider_id) : undefined;
  const indiaAiConfigured = Boolean(aiCfg && aiDef?.allowedInRealMode);

  let indiaAiTested = false;
  if (indiaAiConfigured && aiCfg) {
    const [testEv] = await tx
      .select()
      .from(platformAuditEvents)
      .where(eq(platformAuditEvents.action, 'integration.tested'))
      .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
      .limit(20);
    // Look for a passing test event for this provider recorded at or after last config save.
    const recentTests = await tx
      .select()
      .from(platformAuditEvents)
      .where(eq(platformAuditEvents.action, 'integration.tested'))
      .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
      .limit(25);
    void testEv;
    indiaAiTested = recentTests.some(
      (ev) =>
        ev.target === `ai:${aiCfg.provider_id}` &&
        ev.metadata?.ok === true &&
        Date.parse(ev.created_at) >= Date.parse(aiCfg.updated_at),
    );
  }

  const evalRows = await tx
    .select()
    .from(scribeEvalRuns)
    .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
    .limit(50);

  const passingEval = evalRows.some((r) => {
    const denom = 2 * r.tp + r.fp + r.fn;
    const f1 = denom === 0 ? 1 : (2 * r.tp) / denom;
    return (
      r.dataset === 'owner_clips' &&
      (r.provider === 'vertex' || r.provider === 'azure_bedrock') &&
      r.ai_mode === 'vertex_mumbai' &&
      r.hallucinated_rows === 0 &&
      Boolean(r.report_sha256 && /^[0-9a-f]{64}$/.test(r.report_sha256)) &&
      f1 >= 0.92
    );
  });

  const syntheticEnabled = configs
    .filter((cfg) => cfg.enabled)
    .filter((cfg) => !findProviderDefinition(cfg.kind, cfg.provider_id)?.allowedInRealMode)
    .map((cfg) => `${cfg.kind}:${cfg.provider_id}`);

  const reasons: string[] = [];
  if (!indiaAiConfigured) {
    reasons.push('Configure an India-only AI provider (vertex or azure_bedrock)');
  } else if (!indiaAiTested) {
    reasons.push('Run and pass Test Connection on the active India-only AI provider');
  }
  if (!passingEval) {
    reasons.push(
      'Record a passing scribe eval on owner_clips (0% hallucinated doses, F1 >= 92%, vertex_mumbai)',
    );
  }
  if (syntheticEnabled.length > 0) {
    reasons.push(`Disable synthetic-only providers first: ${syntheticEnabled.join(', ')}`);
  }

  return {
    ok: reasons.length === 0,
    checks: {
      india_ai_configured: indiaAiConfigured,
      india_ai_tested: indiaAiTested,
      scribe_eval_passed: passingEval,
      no_synthetic_providers: syntheticEnabled.length === 0,
    },
    reasons,
  };
}

export function registerAdminIntegrationsRoutes<
  E extends { Bindings: Env; Variables: IntegrationRouteVariables },
>(app: Hono<E>, opts: AdminIntegrationsRouteOptions): void {
  const r = app as unknown as Hono<{ Bindings: Env; Variables: IntegrationRouteVariables }>;

  r.get('/api/admin/integrations', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControl(c);
      const env = opts.getEnv(c);

      const data = await withUser(control, { userId }, async (tx) => {
        const [sys] = await tx
          .select()
          .from(systemSettings)
          .where(eq(systemSettings.id, 1));
        const rows = await tx.select().from(providerConfigs).orderBy(providerConfigs.kind);
        const auditRows = await tx
          .select()
          .from(platformAuditEvents)
          .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
          .limit(15);
        const eligibility = await computeRealModeEligibility(tx, rows);
        return {
          data_mode: (sys?.data_mode ?? 'synthetic') as DataMode,
          real_mode_confirmed_at: sys?.real_mode_confirmed_at ?? null,
          settings_version: sys?.version ?? 1,
          configs: rows.map(safeConfigView),
          eligibility,
          audit: auditRows,
          snapshot: {
            data_mode: (sys?.data_mode ?? 'synthetic') as DataMode,
            settings_version: sys?.version ?? 1,
            configs: rows.map((row) => ({
              kind: row.kind as IntegrationKind,
              provider_id: row.provider_id,
              enabled: row.enabled,
              settings: row.settings,
              secret_enc: row.secret_enc,
              version: row.version,
            })),
          } satisfies RuntimeIntegrationsSnapshot,
        };
      });

      const resolvedEntries: Record<
        string,
        { provider_id: string; source: 'env' | 'config' | 'default' }
      > = {};
      try {
        const ai = await opts.registry.resolveAiProvider(env, data.snapshot);
        resolvedEntries.ai = { provider_id: ai.meta.providerId, source: ai.meta.source };
      } catch {
        resolvedEntries.ai = { provider_id: 'unconfigured', source: 'default' };
      }
      try {
        const st = await opts.registry.resolveStorageProvider(env, data.snapshot);
        resolvedEntries.storage = { provider_id: st.meta.providerId, source: st.meta.source };
      } catch {
        resolvedEntries.storage = { provider_id: 'unconfigured', source: 'default' };
      }
      try {
        const rt = await opts.registry.resolveRealtimeBroker(env, data.snapshot);
        resolvedEntries.realtime = { provider_id: rt.meta.providerId, source: rt.meta.source };
      } catch {
        resolvedEntries.realtime = { provider_id: 'unconfigured', source: 'default' };
      }
      try {
        const wa = await opts.registry.resolveWhatsAppProvider(env, data.snapshot);
        resolvedEntries.whatsapp = { provider_id: wa.meta.providerId, source: wa.meta.source };
      } catch {
        resolvedEntries.whatsapp = { provider_id: 'unconfigured', source: 'default' };
      }
      try {
        const em = await opts.registry.resolveEmailOtpProvider(env, data.snapshot, {
          ...(c.get('testInbox') ? { testInbox: c.get('testInbox') } : {}),
        });
        resolvedEntries.email = { provider_id: em.meta.providerId, source: em.meta.source };
      } catch {
        resolvedEntries.email = { provider_id: 'unconfigured', source: 'default' };
      }

      return c.json({
        ok: true,
        data_mode: data.data_mode,
        real_mode_confirmed_at: data.real_mode_confirmed_at,
        real_mode_eligible: data.eligibility,
        catalog: listProviderDescriptors(),
        configs: data.configs,
        resolved: resolvedEntries,
        audit: data.audit,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/integrations/:kind', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success) return fail(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;

      const control = needControl(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = SaveIntegrationSchema.parse(raw);
      const def = findProviderDefinition(kind, input.provider_id);
      if (!def) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Unknown provider for this integration kind');
      }

      const hasSecretFields = def.fields.some((f) => f.secret);
      const encryptionKey = opts.getEncryptionKey(c);
      const cryptoKey = hasSecretFields ? await deriveIntegrationsKey(encryptionKey) : null;

      const saved = await withUser(control, { userId }, async (tx) => {
        const [sys] = await tx
          .select({ data_mode: systemSettings.data_mode })
          .from(systemSettings)
          .where(eq(systemSettings.id, 1));
        const dataMode = (sys?.data_mode ?? 'synthetic') as DataMode;
        if (dataMode === 'real' && !def.allowedInRealMode) {
          throw new IntegrationModeError(
            `Provider ${kind}:${def.providerId} is synthetic-only and refused in real mode`,
          );
        }

        const [existing] = await tx
          .select()
          .from(providerConfigs)
          .where(eq(providerConfigs.kind, kind));

        let existingSecrets: Record<string, string> = {};
        if (
          existing &&
          existing.provider_id === input.provider_id &&
          existing.secret_enc &&
          cryptoKey
        ) {
          existingSecrets = await decryptIntegrationSecrets(
            cryptoKey,
            kind,
            existing.provider_id,
            existing.secret_enc,
          );
        }

        const validated = validateProviderPayload(
          def,
          input.settings,
          input.secrets,
          existingSecrets,
        );

        const secretEnc =
          cryptoKey && Object.keys(validated.secrets).length > 0
            ? await encryptIntegrationSecrets(
                cryptoKey,
                kind,
                input.provider_id,
                validated.secrets,
              )
            : null;

        const [row] = await tx
          .insert(providerConfigs)
          .values({
            kind,
            provider_id: input.provider_id,
            enabled: true,
            settings: validated.settings,
            secret_enc: secretEnc,
            secret_hints: validated.secretHints,
            version: 1,
            updated_by: userId,
          })
          .onConflictDoUpdate({
            target: providerConfigs.kind,
            set: {
              provider_id: input.provider_id,
              enabled: true,
              settings: validated.settings,
              secret_enc: secretEnc,
              secret_hints: validated.secretHints,
              version: sql`${providerConfigs.version} + 1`,
              updated_by: userId,
              updated_at: sql`now()`,
            },
          })
          .returning();

        await tx.insert(platformAuditEvents).values({
          actor_user_id: userId,
          action: 'integration.saved',
          target: `${kind}:${input.provider_id}`,
          metadata: {
            enabled: true,
            secret_fields: Object.keys(validated.secretHints),
            version: row?.version ?? 1,
          },
        });

        return row;
      });

      opts.registry.invalidate();
      if (!saved) return fail(c, 400, 'VALIDATION_ERROR', 'Unable to save provider config');
      return c.json({ ok: true, config: safeConfigView(saved) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/integrations/:kind/test', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success) return fail(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;

      const control = needControl(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = TestIntegrationSchema.parse(raw);
      const def = findProviderDefinition(kind, input.provider_id);
      if (!def) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Unknown provider for this integration kind');
      }

      const env = opts.getEnv(c);
      const hasSecretFields = def.fields.some((f) => f.secret);
      const encryptionKey = opts.getEncryptionKey(c);

      const prep = await withUser(control, { userId }, async (tx) => {
        const [sys] = await tx
          .select({ data_mode: systemSettings.data_mode })
          .from(systemSettings)
          .where(eq(systemSettings.id, 1));
        const dataMode = (sys?.data_mode ?? 'synthetic') as DataMode;
        if (dataMode === 'real' && !def.allowedInRealMode) {
          throw new IntegrationModeError(
            `Provider ${kind}:${def.providerId} is synthetic-only and refused in real mode`,
          );
        }

        const [existing] = await tx
          .select()
          .from(providerConfigs)
          .where(eq(providerConfigs.kind, kind));

        let existingSecrets: Record<string, string> = {};
        if (
          existing &&
          existing.provider_id === input.provider_id &&
          existing.secret_enc &&
          hasSecretFields
        ) {
          const cryptoKey = await deriveIntegrationsKey(encryptionKey);
          existingSecrets = await decryptIntegrationSecrets(
            cryptoKey,
            kind,
            existing.provider_id,
            existing.secret_enc,
          );
        }

        const validated = validateProviderPayload(
          def,
          input.settings,
          input.secrets,
          existingSecrets,
        );
        return { dataMode, validated };
      });

      const fetchImpl = opts.fetch;
      let probeResult;
      try {
        probeResult = await testProviderConnection(
          kind,
          input.provider_id,
          prep.validated.settings,
          prep.validated.secrets,
          {
            dataMode: prep.dataMode,
            ...(env.APP_ENV ? { appEnv: env.APP_ENV } : {}),
            ...(fetchImpl ? { fetch: fetchImpl } : {}),
            ...(env.REALTIME_HUB ? { realtimeHub: env.REALTIME_HUB } : {}),
            pingPostgres: async () => {
              await control.execute(sql`SELECT 1`);
            },
          },
        );
      } catch (probeErr) {
        await withUser(control, { userId }, (tx) =>
          tx.insert(platformAuditEvents).values({
            actor_user_id: userId,
            action: 'integration.tested',
            target: `${kind}:${input.provider_id}`,
            metadata: { ok: false },
          }),
        );
        const safeMsg =
          probeErr instanceof IntegrationModeError || probeErr instanceof IntegrationConfigError
            ? probeErr.message
            : 'Connection test failed — check credentials and region settings';
        return fail(c, 502, 'CONNECTION_TEST_FAILED', safeMsg);
      }

      await withUser(control, { userId }, (tx) =>
        tx.insert(platformAuditEvents).values({
          actor_user_id: userId,
          action: 'integration.tested',
          target: `${kind}:${input.provider_id}`,
          metadata: { ok: true, latency_ms: probeResult.latency_ms },
        }),
      );

      return c.json(probeResult);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/integrations/:kind/disable', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success) return fail(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;
      const control = needControl(c);

      const disabled = await withUser(control, { userId }, async (tx) => {
        const [sys] = await tx
          .select({ data_mode: systemSettings.data_mode })
          .from(systemSettings)
          .where(eq(systemSettings.id, 1));
        if (sys?.data_mode === 'real' && kind === 'ai') {
          throw new IntegrationModeError(
            'Switch back to synthetic mode before disabling the active India AI provider',
          );
        }

        const [existing] = await tx
          .select()
          .from(providerConfigs)
          .where(eq(providerConfigs.kind, kind));
        if (!existing) return null;

        const [row] = await tx
          .update(providerConfigs)
          .set({
            enabled: false,
            version: sql`${providerConfigs.version} + 1`,
            updated_by: userId,
            updated_at: sql`now()`,
          })
          .where(eq(providerConfigs.kind, kind))
          .returning();

        if (row) {
          await tx.insert(platformAuditEvents).values({
            actor_user_id: userId,
            action: 'integration.disabled',
            target: `${kind}:${row.provider_id}`,
            metadata: { enabled: false, version: row.version },
          });
        }
        return row ?? null;
      });

      opts.registry.invalidate();
      if (!disabled) {
        return c.json({ ok: true, kind, enabled: false });
      }
      return c.json({ ok: true, config: safeConfigView(disabled) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/system/data-mode', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControl(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateDataModeSchema.parse(raw);

      const result = await withUser(control, { userId }, async (tx) => {
        if (input.data_mode === 'real') {
          if (!input.confirm_pilot_and_consent) {
            return {
              error: 'Pilot agreement and live patient consent confirmation checkbox is required',
            };
          }
          const configs = await tx.select().from(providerConfigs);
          const eligibility = await computeRealModeEligibility(tx, configs);
          if (!eligibility.ok) {
            return { error: eligibility.reasons[0] ?? 'Real mode prerequisites are not met' };
          }
        }

        const [updated] = await tx
          .insert(systemSettings)
          .values({
            id: 1,
            data_mode: input.data_mode,
            real_mode_confirmed_at: input.data_mode === 'real' ? sql`now()` : null,
            real_mode_confirmed_by: input.data_mode === 'real' ? userId : null,
            version: 1,
            updated_by: userId,
          })
          .onConflictDoUpdate({
            target: systemSettings.id,
            set: {
              data_mode: input.data_mode,
              ...(input.data_mode === 'real'
                ? {
                    real_mode_confirmed_at: sql`now()`,
                    real_mode_confirmed_by: userId,
                  }
                : {}),
              version: sql`${systemSettings.version} + 1`,
              updated_by: userId,
              updated_at: sql`now()`,
            },
          })
          .returning();

        await tx.insert(platformAuditEvents).values({
          actor_user_id: userId,
          action: 'system.data_mode_changed',
          target: 'system:data_mode',
          metadata: {
            data_mode: input.data_mode,
            confirmed: Boolean(input.confirm_pilot_and_consent),
          },
        });

        return { settings: updated };
      });

      if ('error' in result) {
        return fail(c, 409, 'REAL_MODE_BLOCKED', result.error);
      }

      opts.registry.invalidate();
      return c.json({
        ok: true,
        data_mode: result.settings?.data_mode ?? input.data_mode,
        real_mode_confirmed_at: result.settings?.real_mode_confirmed_at ?? null,
        version: result.settings?.version ?? 1,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Synthetic-mode-only helper to verify the active AI provider via the runtime registry.
  r.get('/api/admin/integrations/runtime-status', async (c) => {
    try {
      assertSuperAdmin(c.get('session') ?? null);
      const snapshot = c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
      const env = opts.getEnv(c);
      const ai = await opts.registry.resolveAiProvider(env, snapshot, {
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      });
      return c.json({
        ok: true,
        data_mode: snapshot.data_mode,
        ai: {
          provider_id: ai.meta.providerId,
          adapter_id: ai.provider.id,
          source: ai.meta.source,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
