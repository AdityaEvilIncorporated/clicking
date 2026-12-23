// One clinic: plan and subscription status.
import { withUser } from '@clinic-os/db/client';
import { clinicSubscriptions } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { resolveClinicEnabledDocks } from './enabled-docks';
import {
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
} from './shared';

const UpdateSubscriptionSchema = z.strictObject({
  plan_id: z.uuid(),
  status: z.enum(['trialing', 'active', 'past_due', 'cancelled']),
  ends_at: z.string().datetime().nullable().optional(),
});

export function registerClinicSubscriptionRoutes(r: AdminRouter, { emit }: AdminDeps): void {
  r.put('/api/admin/clinics/:id/subscription', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateSubscriptionSchema.parse(raw);

      const result = await withUser(control, { userId }, async (tx) => {
        const [existing] = await tx
          .select({ id: clinicSubscriptions.id })
          .from(clinicSubscriptions)
          .where(eq(clinicSubscriptions.clinic_id, clinicId.data))
          .orderBy(desc(clinicSubscriptions.created_at))
          .limit(1);

        if (existing) {
          await tx
            .update(clinicSubscriptions)
            .set({
              plan_id: input.plan_id,
              status: input.status,
              ends_at: input.ends_at ?? null,
            })
            .where(eq(clinicSubscriptions.id, existing.id));
        } else {
          await tx.insert(clinicSubscriptions).values({
            clinic_id: clinicId.data,
            plan_id: input.plan_id,
            status: input.status,
            ends_at: input.ends_at ?? null,
          });
        }
        return resolveClinicEnabledDocks(tx, clinicId.data);
      });

      await emit(c, clinicId.data, {
        type: 'docks.updated',
        payload: { clinic_id: clinicId.data, enabled_docks: result },
      });

      return c.json({ ok: true, enabled_docks: result });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
