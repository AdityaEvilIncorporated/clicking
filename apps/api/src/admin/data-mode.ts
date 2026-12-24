// Switch between synthetic and real data mode (T-028, D-031).
import { withUser } from '@clinic-os/db/client';
import { providerConfigs, systemSettings } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import {
  failIntegration,
  handleIntegrationError,
  needIntegrationControlDb,
  type IntegrationRouteOptions,
  type IntegrationRouter,
} from './integrations-shared';
import { computeRealModeEligibility } from './real-mode-eligibility';

const UpdateDataModeSchema = z.strictObject({
  data_mode: z.enum(['synthetic', 'real']),
  confirm_pilot_and_consent: z.boolean().optional(),
});

export function registerDataModeRoutes(r: IntegrationRouter, opts: IntegrationRouteOptions): void {
  r.put('/api/admin/system/data-mode', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needIntegrationControlDb(c);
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

        const [before] = await tx
          .select({ data_mode: systemSettings.data_mode })
          .from(systemSettings)
          .where(eq(systemSettings.id, 1))
          .for('update');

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

        await writeAudit(tx, {
          actorId: userId,
          action: 'system.data_mode_changed',
          target: 'system:data_mode',
          before: { data_mode: before?.data_mode ?? 'synthetic' },
          after: { data_mode: input.data_mode },
          details: { confirmed: Boolean(input.confirm_pilot_and_consent) },
        });

        return { settings: updated };
      });

      if ('error' in result) {
        return failIntegration(c, 409, 'REAL_MODE_BLOCKED', result.error);
      }

      opts.registry.invalidate();
      return c.json({
        ok: true,
        data_mode: result.settings?.data_mode ?? input.data_mode,
        real_mode_confirmed_at: result.settings?.real_mode_confirmed_at ?? null,
        version: result.settings?.version ?? 1,
      });
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });
}
