// Providers for AI, storage, realtime, WhatsApp and email: read, save, test, disable (T-028).
import { withUser } from '@clinic-os/db/client';
import {
  decryptIntegrationSecrets,
  deriveIntegrationsKey,
  encryptIntegrationSecrets,
} from '@clinic-os/db/crypto';
import { platformAuditEvents, providerConfigs, systemSettings } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import {
  DEFAULT_SNAPSHOT,
  findProviderDefinition,
  IntegrationConfigError,
  IntegrationKindSchema,
  IntegrationModeError,
  listProviderDescriptors,
  testProviderConnection,
  validateProviderPayload,
  type DataMode,
  type IntegrationKind,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { autopayConnection } from './autopay';
import {
  failIntegration,
  handleIntegrationError,
  needIntegrationControlDb,
  safeConfigView,
  type IntegrationRouteOptions,
  type IntegrationRouter,
} from './integrations-shared';
import { computeRealModeEligibility } from './real-mode-eligibility';

/** Files kept in memory are gone at the next restart, so an admin can't choose it. */
const losesFiles = (kind: string, providerId: string): boolean =>
  kind === 'storage' && providerId === 'memory';

const SaveIntegrationSchema = z.strictObject({
  provider_id: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9._-]+$/),
  settings: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
});

const TestIntegrationSchema = z.strictObject({
  provider_id: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9._-]+$/),
  settings: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
});

function connectionValues(row: {
  provider_id: string;
  enabled: boolean;
  settings: Record<string, unknown>;
}) {
  return { provider: row.provider_id, enabled: row.enabled, settings: row.settings };
}

export function registerIntegrationsRoutes(
  r: IntegrationRouter,
  opts: IntegrationRouteOptions,
): void {
  r.get('/api/admin/integrations', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needIntegrationControlDb(c);
      const env = opts.getEnv(c);

      const data = await withUser(control, { userId }, async (tx) => {
        const [sys] = await tx.select().from(systemSettings).where(eq(systemSettings.id, 1));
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
        // Without a bucket, every clinic's files go into its own patient database (index.ts mounts that
        // store per clinic). There is no clinic here: this store is only named, never used.
        const st = await opts.registry.resolveStorageProvider(env, data.snapshot, {
          createPostgresStorage: () => createMemoryStorage(),
        });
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

      const { state, provider } = await autopayConnection(c, control, env);
      resolvedEntries.payments = {
        provider_id: provider?.id ?? (state === 'live_off' ? 'razorpay' : 'unconfigured'),
        source: state === 'none' ? 'default' : 'config',
      };

      return c.json({
        ok: true,
        data_mode: data.data_mode,
        real_mode_confirmed_at: data.real_mode_confirmed_at,
        real_mode_eligible: data.eligibility,
        catalog: listProviderDescriptors().filter((d) => !losesFiles(d.kind, d.providerId)),
        configs: data.configs,
        resolved: resolvedEntries,
        audit: data.audit,
      });
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });

  r.put('/api/admin/integrations/:kind', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success)
        return failIntegration(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;

      const control = needIntegrationControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = SaveIntegrationSchema.parse(raw);
      const def = losesFiles(kind, input.provider_id)
        ? null
        : findProviderDefinition(kind, input.provider_id);
      if (!def) {
        return failIntegration(
          c,
          400,
          'VALIDATION_ERROR',
          'Unknown provider for this integration kind',
        );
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
            ? await encryptIntegrationSecrets(cryptoKey, kind, input.provider_id, validated.secrets)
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

        const newSecrets = Object.keys(validated.secretHints).filter((name) => input.secrets[name]);
        await writeAudit(tx, {
          actorId: userId,
          action: 'integration.saved',
          target: `${kind}:${input.provider_id}`,
          before: existing ? connectionValues(existing) : null,
          after: {
            ...connectionValues({
              provider_id: input.provider_id,
              enabled: true,
              settings: validated.settings,
            }),
            // Which keys were typed in, never their value or their hint.
            ...(newSecrets.length > 0
              ? { keys: Object.fromEntries(newSecrets.map((name) => [name, 'changed'])) }
              : {}),
          },
          details: { version: row?.version ?? 1 },
        });

        return row;
      });

      opts.registry.invalidate();
      if (!saved)
        return failIntegration(c, 400, 'VALIDATION_ERROR', 'Unable to save provider config');
      return c.json({ ok: true, config: safeConfigView(saved) });
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });

  r.post('/api/admin/integrations/:kind/test', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success)
        return failIntegration(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;

      const control = needIntegrationControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = TestIntegrationSchema.parse(raw);
      const def = findProviderDefinition(kind, input.provider_id);
      if (!def) {
        return failIntegration(
          c,
          400,
          'VALIDATION_ERROR',
          'Unknown provider for this integration kind',
        );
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
            ...(env.RAZORPAY_RELAY ? { razorpayRelay: env.RAZORPAY_RELAY } : {}),
            pingPostgres: async () => {
              await control.execute(sql`SELECT 1`);
            },
          },
        );
      } catch (probeErr) {
        await withUser(control, { userId }, (tx) =>
          writeAudit(tx, {
            actorId: userId,
            action: 'integration.tested',
            target: `${kind}:${input.provider_id}`,
            before: null,
            after: null,
            details: { ok: false },
          }),
        );
        const safeMsg =
          probeErr instanceof IntegrationModeError || probeErr instanceof IntegrationConfigError
            ? probeErr.message
            : 'Connection test failed — check credentials and region settings';
        // Not a 5xx: those words are replaced on the way, and the person would not learn what is wrong.
        return failIntegration(c, 422, 'CONNECTION_TEST_FAILED', safeMsg);
      }

      await withUser(control, { userId }, (tx) =>
        writeAudit(tx, {
          actorId: userId,
          action: 'integration.tested',
          target: `${kind}:${input.provider_id}`,
          before: null,
          after: null,
          details: { ok: true, latency_ms: probeResult.latency_ms },
        }),
      );

      return c.json(probeResult);
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });

  r.post('/api/admin/integrations/:kind/disable', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const kindRes = IntegrationKindSchema.safeParse(c.req.param('kind'));
      if (!kindRes.success)
        return failIntegration(c, 400, 'VALIDATION_ERROR', 'Unknown integration kind');
      const kind = kindRes.data;
      const control = needIntegrationControlDb(c);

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
          await writeAudit(tx, {
            actorId: userId,
            action: 'integration.disabled',
            target: `${kind}:${row.provider_id}`,
            before: { enabled: existing.enabled },
            after: { enabled: false },
            details: { version: row.version },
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
      return handleIntegrationError(c, err);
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
      return handleIntegrationError(c, err);
    }
  });
}
