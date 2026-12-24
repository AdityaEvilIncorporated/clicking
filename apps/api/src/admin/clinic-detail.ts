// One clinic: the full record behind the clinic detail page (Stitch B3).
import { withUser } from '@clinic-os/db/client';
import {
  clinicDockOverrides,
  clinicMemberships,
  clinics,
  clinicScribeSettings,
  clinicSubscriptions,
  dockRequests,
  docks,
  planDocks,
  plans,
  scribeEvalRuns,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { assertAdmin } from '@clinic-os/station/auth';
import { and, desc, eq } from 'drizzle-orm';
import { evalRunSummary } from './eval-summary';
import {
  currentPeriodStart,
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminRouter,
} from './shared';

export function registerClinicDetailRoutes(r: AdminRouter): void {
  r.get('/api/admin/clinics/:id', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'clinics.view');
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const detail = await withUser(control, { userId }, async (tx) => {
        const [clinic] = await tx
          .select({
            id: clinics.id,
            name: clinics.name,
            slug: clinics.slug,
            city: clinics.city,
            state: clinics.state,
            timezone: clinics.timezone,
            data_region: clinics.data_region,
            created_at: clinics.created_at,
          })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data));
        if (!clinic) return null;

        const [
          allDocks,
          allPlans,
          subRows,
          overrideRows,
          meterRows,
          memberRows,
          reqRows,
          scribeRows,
          evalRows,
        ] = await Promise.all([
          tx.select().from(docks).orderBy(docks.tier, docks.id),
          tx.select().from(plans).orderBy(plans.monthly_price_paise),
          tx
            .select()
            .from(clinicSubscriptions)
            .where(eq(clinicSubscriptions.clinic_id, clinicId.data))
            .orderBy(desc(clinicSubscriptions.created_at))
            .limit(1),
          tx
            .select()
            .from(clinicDockOverrides)
            .where(eq(clinicDockOverrides.clinic_id, clinicId.data)),
          tx
            .select()
            .from(usageMeters)
            .where(
              and(
                eq(usageMeters.clinic_id, clinicId.data),
                eq(usageMeters.period_start, periodStart),
              ),
            ),
          tx
            .select({
              id: clinicMemberships.id,
              user_id: clinicMemberships.user_id,
              role: clinicMemberships.role,
              active: clinicMemberships.active,
              created_at: clinicMemberships.created_at,
              full_name: users.full_name,
              email: users.email,
            })
            .from(clinicMemberships)
            .innerJoin(users, eq(users.id, clinicMemberships.user_id))
            .where(eq(clinicMemberships.clinic_id, clinicId.data)),
          tx
            .select()
            .from(dockRequests)
            .where(eq(dockRequests.clinic_id, clinicId.data))
            .orderBy(desc(dockRequests.created_at)),
          tx
            .select()
            .from(clinicScribeSettings)
            .where(eq(clinicScribeSettings.clinic_id, clinicId.data))
            .limit(1),
          tx
            .select()
            .from(scribeEvalRuns)
            .where(eq(scribeEvalRuns.clinic_id, clinicId.data))
            .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
            .limit(5),
        ]);

        const sub = subRows[0] ?? null;
        const planDockRows = sub
          ? await tx.select().from(planDocks).where(eq(planDocks.plan_id, sub.plan_id))
          : [];
        const planDockSet = new Set(planDockRows.map((pd) => pd.dock_id));
        const limitsByDock = new Map(planDockRows.map((pd) => [pd.dock_id, pd.meter_limits]));
        const overrideByDock = new Map(overrideRows.map((o) => [o.dock_id, o]));
        const metersByDock = new Map<string, { meter_key: string; used: number }[]>();
        for (const m of meterRows) {
          const list = metersByDock.get(m.dock_id) ?? [];
          list.push({ meter_key: m.meter_key, used: m.used });
          metersByDock.set(m.dock_id, list);
        }

        const now = new Date();
        const switchboard = allDocks.map((d) => {
          const ov = overrideByDock.get(d.id);
          const ovActive = ov && (!ov.expires_at || new Date(ov.expires_at) > now);
          const inPlan = Boolean(
            sub && (sub.status === 'active' || sub.status === 'trialing') && planDockSet.has(d.id),
          );
          const enabled = ovActive ? ov.enabled : inPlan;
          const source = ovActive ? ov.source : inPlan ? 'plan' : 'off';
          const limits = limitsByDock.get(d.id) ?? {};
          const usedList = metersByDock.get(d.id) ?? [];
          const primaryUsage = usedList[0] ?? null;
          const primaryLimit = primaryUsage ? (limits[primaryUsage.meter_key] ?? null) : null;

          return {
            id: d.id,
            name: d.name,
            tier: d.tier,
            description: d.description,
            enabled,
            source,
            expires_at: ovActive ? ov.expires_at : null,
            reason: ovActive ? ov.reason : null,
            meter_used: primaryUsage?.used ?? 0,
            meter_limit: primaryLimit,
          };
        });

        const recentEvals = evalRows.map(evalRunSummary);
        const scribeSetting = scribeRows[0] ?? null;

        return {
          clinic,
          subscription: sub,
          plans: allPlans,
          docks: switchboard,
          members: memberRows,
          requests: reqRows,
          scribe: {
            live: scribeSetting?.live ?? false,
            eval_run_id: scribeSetting?.eval_run_id ?? null,
            changed_at: scribeSetting?.changed_at ?? null,
            latest_eval: recentEvals[0] ?? null,
            recent_evals: recentEvals,
          },
        };
      });

      if (!detail) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true, ...detail });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
