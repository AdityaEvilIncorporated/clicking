// Plans and dock catalog matrix (T-039, Stitch b5). Plans are templates: changing one never changes
// a clinic that already has a deal (T-094).
import { withUser } from '@clinic-os/db/client';
import { currentDeals } from '@clinic-os/db/deals';
import { clinicSubscriptions, docks, planDocks, plans } from '@clinic-os/db/schema';
import { featureRefusal, isBuiltInFeature } from '@clinic-os/schemas';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import {
  DockIdSchema,
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminRouter,
} from './shared';

const CreatePlanSchema = z.strictObject({
  key: z
    .string()
    .trim()
    .min(2, 'Plan key is required')
    .max(48)
    .regex(/^[a-z][a-z0-9_]*$/, 'Key must be lowercase snake_case starting with a letter'),
  name: z.string().trim().min(1, 'Plan name is required').max(80),
  monthly_price_paise: z.number().int().min(0).max(100_000_000),
  active: z.boolean().default(true),
  dock_ids: z.array(DockIdSchema).max(40).default([]),
});

const UpdatePlanSchema = CreatePlanSchema.pick({ name: true, monthly_price_paise: true }).extend({
  /** false = retired: no longer offered for a new deal. Nothing else changes. */
  active: z.boolean(),
});

const CopyPlanSchema = CreatePlanSchema.pick({ key: true, name: true });

/** Sign-up starts every new clinic from this template (control 0006). */
const SIGN_UP_PLAN = 'mvp_pilot';

const PlanDockToggleSchema = z.strictObject({
  enabled: z.boolean(),
  meter_limits: z.record(z.string(), z.number().int().min(0).nullable()).optional(),
});

const TIER_ORDER: Record<string, number> = { mvp: 0, v1: 1, v2: 2, shell: 3 };

export function registerCatalogRoutes(r: AdminRouter): void {
  r.get('/api/admin/catalog', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);

      const catalog = await withUser(control, { userId }, async (tx) => {
        const [planRows, dockRows, planDockRows, subRows, deals] = await Promise.all([
          tx.select().from(plans).orderBy(asc(plans.monthly_price_paise), asc(plans.created_at)),
          tx.select().from(docks).orderBy(asc(docks.id)),
          tx.select().from(planDocks),
          tx
            .select({
              clinic_id: clinicSubscriptions.clinic_id,
              status: clinicSubscriptions.status,
            })
            .from(clinicSubscriptions),
          currentDeals(tx),
        ]);

        const docksByPlan = new Map<string, string[]>();
        const plansByDock = new Map<string, number>();
        const offered = planDockRows.filter((pd) => !isBuiltInFeature(pd.dock_id));
        for (const pd of offered) {
          const list = docksByPlan.get(pd.plan_id) ?? [];
          list.push(pd.dock_id);
          docksByPlan.set(pd.plan_id, list);
          plansByDock.set(pd.dock_id, (plansByDock.get(pd.dock_id) ?? 0) + 1);
        }

        const activeClinicsByPlan = new Map<string, number>();
        for (const s of subRows) {
          if (s.status === 'active' || s.status === 'trialing') {
            const planId = deals.get(s.clinic_id)?.template_plan_id;
            if (planId) activeClinicsByPlan.set(planId, (activeClinicsByPlan.get(planId) ?? 0) + 1);
          }
        }

        const sortedDocks = dockRows
          .filter((d) => !isBuiltInFeature(d.id))
          .sort((a, b) => {
            const tDiff = (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9);
            return tDiff !== 0 ? tDiff : a.id.localeCompare(b.id);
          });

        return {
          plans: planRows.map((p) => ({
            id: p.id,
            key: p.key,
            name: p.name,
            monthly_price_paise: p.monthly_price_paise,
            active: p.active,
            created_at: p.created_at,
            dock_ids: (docksByPlan.get(p.id) ?? []).sort(),
            active_clinics_count: activeClinicsByPlan.get(p.id) ?? 0,
          })),
          docks: sortedDocks.map((d) => ({
            id: d.id,
            name: d.name,
            tier: d.tier,
            description: d.description,
            plan_count: plansByDock.get(d.id) ?? 0,
          })),
          plan_docks: offered.map((pd) => ({
            plan_id: pd.plan_id,
            dock_id: pd.dock_id,
            meter_limits: pd.meter_limits,
          })),
        };
      });

      return c.json({ ok: true, ...catalog });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/plans', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = CreatePlanSchema.parse(raw);
      const refused = input.dock_ids.map(featureRefusal).find((r) => r !== null);
      if (refused) return fail(c, 409, refused.code, refused.message);

      const created = await withUser(control, { userId }, async (tx) => {
        const [plan] = await tx
          .insert(plans)
          .values({
            key: input.key,
            name: input.name,
            monthly_price_paise: input.monthly_price_paise,
            active: input.active,
          })
          .returning();
        if (!plan) throw new Error('plan insert returned no row');

        const assignedDockIds: string[] = [];
        if (input.dock_ids.length > 0) {
          const validDocks = await tx
            .select({ id: docks.id })
            .from(docks)
            .where(inArray(docks.id, input.dock_ids));
          for (const d of validDocks) {
            await tx
              .insert(planDocks)
              .values({ plan_id: plan.id, dock_id: d.id, meter_limits: {} })
              .onConflictDoNothing();
            assignedDockIds.push(d.id);
          }
        }
        assignedDockIds.sort();

        await writeAudit(tx, {
          actorId: userId,
          action: 'plan.created',
          target: `plan:${plan.key}`,
          before: null,
          after: {
            name: plan.name,
            monthly_price_paise: plan.monthly_price_paise,
            active: plan.active,
            features: assignedDockIds,
          },
          details: { plan_id: plan.id },
        });

        return {
          ...plan,
          dock_ids: assignedDockIds,
          active_clinics_count: 0,
        };
      });

      return c.json({ ok: true, plan: created }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/plans/:planId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const planId = UuidSchema.safeParse(c.req.param('planId'));
      if (!planId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid plan id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdatePlanSchema.parse(raw);

      const result = await withUser(control, { userId }, async (tx) => {
        const ofPlan = eq(plans.id, planId.data);
        const [plan] = await tx.select().from(plans).where(ofPlan).for('update');
        if (!plan) return 'not_found' as const;
        if (!input.active && plan.key === SIGN_UP_PLAN) return 'sign_up' as const;
        await tx.update(plans).set(input).where(ofPlan);
        await writeAudit(tx, {
          actorId: userId,
          action: 'plan.updated',
          target: `plan:${plan.key}`,
          before: {
            name: plan.name,
            monthly_price_paise: plan.monthly_price_paise,
            active: plan.active,
          },
          after: input,
          details: { plan_id: plan.id },
        });
        return 'done' as const;
      });

      if (result === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Plan not found');
      if (result === 'sign_up') {
        return fail(
          c,
          409,
          'SIGN_UP_PLAN',
          'New sign-ups start from this template, so it cannot be retired.',
        );
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/plans/:planId/copy', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const planId = UuidSchema.safeParse(c.req.param('planId'));
      if (!planId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid plan id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = CopyPlanSchema.parse(raw);

      const copied = await withUser(control, { userId }, async (tx) => {
        const [source] = await tx.select().from(plans).where(eq(plans.id, planId.data));
        if (!source) return false;
        const [plan] = await tx
          .insert(plans)
          .values({ ...input, monthly_price_paise: source.monthly_price_paise, active: true })
          .returning();
        if (!plan) throw new Error('plan insert returned no row');
        // A template saved earlier may hold features that are no longer offered.
        const features = (
          await tx.select().from(planDocks).where(eq(planDocks.plan_id, source.id))
        ).filter((f) => !featureRefusal(f.dock_id));
        if (features.length > 0) {
          await tx.insert(planDocks).values(features.map((f) => ({ ...f, plan_id: plan.id })));
        }
        await writeAudit(tx, {
          actorId: userId,
          action: 'plan.copied',
          target: `plan:${plan.key}`,
          before: null,
          after: {
            name: plan.name,
            monthly_price_paise: plan.monthly_price_paise,
            active: plan.active,
            features: features.map((f) => f.dock_id).sort(),
          },
          details: { plan_id: plan.id, copied_from: source.id },
        });
        return true;
      });

      if (!copied) return fail(c, 404, 'NOT_FOUND', 'Plan not found');
      return c.json({ ok: true }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/plans/:planId/docks/:dockId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const planId = UuidSchema.safeParse(c.req.param('planId'));
      const dockId = DockIdSchema.safeParse(c.req.param('dockId'));
      if (!planId.success || !dockId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid plan or dock id');
      }
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = PlanDockToggleSchema.parse(raw);
      const refused = input.enabled ? featureRefusal(dockId.data) : null;
      if (refused) return fail(c, 409, refused.code, refused.message);

      const updated = await withUser(control, { userId }, async (tx) => {
        const [plan] = await tx
          .select({ id: plans.id, key: plans.key })
          .from(plans)
          .where(eq(plans.id, planId.data))
          .limit(1)
          .for('update');
        if (!plan) return { error: 'plan_not_found' as const };

        const [dock] = await tx
          .select({ id: docks.id })
          .from(docks)
          .where(eq(docks.id, dockId.data))
          .limit(1);
        if (!dock) return { error: 'dock_not_found' as const };

        const inPlan = and(eq(planDocks.plan_id, planId.data), eq(planDocks.dock_id, dockId.data));
        const readFeature = async () => {
          const [row] = await tx
            .select({ meter_limits: planDocks.meter_limits })
            .from(planDocks)
            .where(inPlan);
          return row ? { enabled: true, limits: row.meter_limits } : { enabled: false };
        };
        const before = await readFeature();

        if (input.enabled) {
          if (input.meter_limits !== undefined) {
            await tx
              .insert(planDocks)
              .values({
                plan_id: planId.data,
                dock_id: dockId.data,
                meter_limits: input.meter_limits,
              })
              .onConflictDoUpdate({
                target: [planDocks.plan_id, planDocks.dock_id],
                set: { meter_limits: input.meter_limits },
              });
          } else {
            await tx
              .insert(planDocks)
              .values({
                plan_id: planId.data,
                dock_id: dockId.data,
                meter_limits: {},
              })
              .onConflictDoNothing();
          }
        } else {
          await tx.delete(planDocks).where(inPlan);
        }

        await writeAudit(tx, {
          actorId: userId,
          action: 'plan.dock_updated',
          target: `plan:${planId.data}:${dockId.data}`,
          before,
          after: await readFeature(),
          details: { plan_key: plan.key, dock_id: dockId.data },
        });

        const remaining = await tx
          .select({ dock_id: planDocks.dock_id })
          .from(planDocks)
          .where(eq(planDocks.plan_id, planId.data));
        return {
          dockIds: remaining
            .map((pd) => pd.dock_id)
            .filter((id) => !isBuiltInFeature(id))
            .sort(),
        };
      });

      if ('error' in updated) {
        return fail(
          c,
          404,
          'NOT_FOUND',
          updated.error === 'plan_not_found' ? 'Plan not found' : 'Dock not found',
        );
      }

      return c.json({
        ok: true,
        plan_id: planId.data,
        dock_id: dockId.data,
        enabled: input.enabled,
        dock_ids: updated.dockIds,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
