// One clinic: turn a dock on or off.
import { withUser } from '@clinic-os/db/client';
import { clinicDockOverrides } from '@clinic-os/db/schema';
import { featureRefusal, isBuiltInFeature } from '@clinic-os/schemas';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { resolveClinicEnabledDocks } from './enabled-docks';
import { switchSender } from './push-switches';
import {
  DockIdSchema,
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
} from './shared';

const DockOverrideSchema = z.strictObject({
  enabled: z.boolean().nullable(),
  source: z.enum(['override', 'trial']).default('override'),
  expires_at: z.string().datetime().nullable().optional(),
  reason: z.string().trim().max(240).nullable().optional(),
});

export function registerClinicDocksRoutes(r: AdminRouter, deps: AdminDeps): void {
  const { emit } = deps;
  r.put('/api/admin/clinics/:id/docks/:dockId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const dockId = DockIdSchema.safeParse(c.req.param('dockId'));
      if (!clinicId.success || !dockId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic or dock id');
      }
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = DockOverrideSchema.parse(raw);
      // Removing an old switch (null) is always allowed, and so is switching an unbuilt one off.
      const refused = featureRefusal(dockId.data);
      if (refused && input.enabled !== null && (input.enabled || isBuiltInFeature(dockId.data))) {
        return fail(c, 409, refused.code, refused.message);
      }

      const send = await switchSender(c, deps, clinicId.data);

      const enabledDocks = await withUser(control, { userId }, async (tx) => {
        const ofDock = and(
          eq(clinicDockOverrides.clinic_id, clinicId.data),
          eq(clinicDockOverrides.dock_id, dockId.data),
        );
        const [before] = await tx
          .select({
            enabled: clinicDockOverrides.enabled,
            source: clinicDockOverrides.source,
            expires_at: clinicDockOverrides.expires_at,
          })
          .from(clinicDockOverrides)
          .where(ofDock)
          .for('update');

        if (input.enabled === null) {
          await tx.delete(clinicDockOverrides).where(ofDock);
        } else {
          await tx
            .insert(clinicDockOverrides)
            .values({
              clinic_id: clinicId.data,
              dock_id: dockId.data,
              enabled: input.enabled,
              source: input.source,
              expires_at: input.expires_at ?? null,
              reason: input.reason ?? null,
              created_by: userId,
            })
            .onConflictDoUpdate({
              target: [clinicDockOverrides.clinic_id, clinicDockOverrides.dock_id],
              set: {
                enabled: input.enabled,
                source: input.source,
                expires_at: input.expires_at ?? null,
                reason: input.reason ?? null,
                created_by: userId,
              },
            });
        }
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.dock_updated',
          target: `clinic:${clinicId.data}`,
          before: before ?? null,
          after:
            input.enabled === null
              ? null
              : {
                  enabled: input.enabled,
                  source: input.source,
                  expires_at: input.expires_at ?? null,
                },
          details: { dock_id: dockId.data },
        });
        await send(tx);
        return resolveClinicEnabledDocks(tx, clinicId.data);
      });

      await emit(c, clinicId.data, {
        type: 'docks.updated',
        payload: {
          clinic_id: clinicId.data,
          dock_id: dockId.data,
          enabled: input.enabled,
          enabled_docks: enabledDocks,
        },
      });

      return c.json({ ok: true, dock_id: dockId.data, enabled_docks: enabledDocks });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
