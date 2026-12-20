// Super Admin API routes (T-010, Stitch B1-B4).
// Every route enforces assertSuperAdmin (is_super_admin && two_factor_enabled) and runs inside
// withUser(control.db, { userId }, ...) so Postgres RLS on the control plane enforces admin rights.
// Zero PHI exists in the control plane; no PII or secrets are ever logged.
import { withUser } from '@clinic-os/db/client';
import {
  clinicDockOverrides,
  clinicMemberships,
  clinicScribeSettings,
  clinicSubscriptions,
  clinics,
  dockRequests,
  docks,
  planDocks,
  plans,
  scribeEvalRuns,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { AuthError, assertSuperAdmin } from '@clinic-os/station/auth';
import type { RealtimeEventInput } from '@clinic-os/station/realtime';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';

type C = Context<{ Variables: AuthRouteVariables }>;

export interface AdminRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. docks.updated) to a clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
}

const UuidSchema = z.uuid();
const DockIdSchema = z.string().trim().min(2).max(64).regex(/^[a-z0-9-]+$/);

const OnboardClinicSchema = z.strictObject({
  name: z.string().trim().min(1, 'Clinic name is required').max(120),
  city: z.string().trim().min(1).max(80).nullable().optional(),
  state: z.string().trim().min(1).max(80).nullable().optional(),
  data_region: z.enum(['ap-mumbai-1', 'ap-hyderabad-1']).default('ap-mumbai-1'),
  owner_email: z.email().transform((s) => s.trim().toLowerCase()),
  plan_id: z.uuid().optional(),
  starting_docks: z.array(DockIdSchema).max(30).default([]),
});

const DockOverrideSchema = z.strictObject({
  enabled: z.boolean().nullable(),
  source: z.enum(['override', 'trial']).default('override'),
  expires_at: z.string().datetime().nullable().optional(),
  reason: z.string().trim().max(240).nullable().optional(),
});

const UpdateScribeSchema = z.strictObject({
  live: z.boolean(),
});

const UpdateSubscriptionSchema = z.strictObject({
  plan_id: z.uuid(),
  status: z.enum(['trialing', 'active', 'past_due', 'cancelled']),
  ends_at: z.string().datetime().nullable().optional(),
});

const ResolveRequestSchema = z.strictObject({
  decision: z.enum(['approve_included', 'grant_trial', 'approve_paid', 'decline']),
  trial_days: z.number().int().min(1).max(90).default(14),
  reason: z.string().trim().max(240).nullable().optional(),
});

class DbNotConfiguredError extends Error {}

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 503,
  code: string,
  error: string,
) {
  return c.json({ ok: false, code, error }, status);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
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
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needControlDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Control database is not configured');
  return dbs.control.db;
}

function makeSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6);
  return `${base || 'clinic'}-${suffix}`;
}

export function evalRunSummary(r: {
  id: string;
  dataset: 'owner_clips' | 'synthetic_gold';
  provider: string;
  ai_mode: 'mock' | 'dev_synthetic' | 'vertex_mumbai';
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  predicted_rows: number;
  hallucinated_rows: number;
  pipeline_version: string;
  report_sha256?: string | null;
  recorded_at: string;
}) {
  const denom = 2 * r.tp + r.fp + r.fn;
  const f1 = denom === 0 ? 1 : (2 * r.tp) / denom;
  const hasReportHash = Boolean(r.report_sha256 && /^[0-9a-f]{64}$/.test(r.report_sha256));
  const passes_gate =
    r.dataset === 'owner_clips' &&
    (r.provider === 'vertex' || r.provider === 'azure_bedrock') &&
    r.ai_mode === 'vertex_mumbai' &&
    r.hallucinated_rows === 0 &&
    hasReportHash &&
    f1 >= 0.92;
  return { ...r, f1, passes_gate };
}

function currentPeriodStart(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

async function resolveClinicEnabledDocks(
  tx: Parameters<Parameters<typeof withUser>[2]>[0],
  clinicId: string,
): Promise<string[]> {
  const now = new Date();
  const [sub] = await tx
    .select({
      plan_id: clinicSubscriptions.plan_id,
      status: clinicSubscriptions.status,
      starts_at: clinicSubscriptions.starts_at,
      ends_at: clinicSubscriptions.ends_at,
    })
    .from(clinicSubscriptions)
    .where(eq(clinicSubscriptions.clinic_id, clinicId))
    .orderBy(desc(clinicSubscriptions.created_at))
    .limit(1);

  const planDockIds =
    sub &&
    (sub.status === 'active' || sub.status === 'trialing') &&
    new Date(sub.starts_at) <= now &&
    (!sub.ends_at || new Date(sub.ends_at) > now)
      ? (
          await tx
            .select({ dock_id: planDocks.dock_id })
            .from(planDocks)
            .where(eq(planDocks.plan_id, sub.plan_id))
        ).map((r) => r.dock_id)
      : [];

  const overrides = await tx
    .select({
      dock_id: clinicDockOverrides.dock_id,
      enabled: clinicDockOverrides.enabled,
      expires_at: clinicDockOverrides.expires_at,
    })
    .from(clinicDockOverrides)
    .where(eq(clinicDockOverrides.clinic_id, clinicId));

  const set = new Set(planDockIds);
  for (const ov of overrides) {
    if (ov.expires_at && new Date(ov.expires_at) <= now) continue;
    if (ov.enabled) set.add(ov.dock_id);
    else set.delete(ov.dock_id);
  }
  return [...set].sort();
}

export function registerAdminRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
  opts: AdminRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  const emit = async (c: C, clinicId: string, event: RealtimeEventInput) => {
    if (!opts.publishClinicEvent) return;
    try {
      await opts.publishClinicEvent(c, clinicId, event);
    } catch {
      // Realtime fan-out failure must not roll back a committed control-plane mutation.
    }
  };

  r.get('/api/admin/overview', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const data = await withUser(control, { userId }, async (tx) => {
        const [clinicRows, subRows, planRows, reqRows, meterRows, scribeRows, evalRows] =
          await Promise.all([
            tx
              .select({
                id: clinics.id,
                name: clinics.name,
                city: clinics.city,
                created_at: clinics.created_at,
              })
              .from(clinics),
            tx
              .select({
                clinic_id: clinicSubscriptions.clinic_id,
                plan_id: clinicSubscriptions.plan_id,
                status: clinicSubscriptions.status,
              })
              .from(clinicSubscriptions),
            tx.select().from(plans),
            tx
              .select({
                id: dockRequests.id,
                clinic_id: dockRequests.clinic_id,
                dock_id: dockRequests.dock_id,
                note: dockRequests.note,
                status: dockRequests.status,
                created_at: dockRequests.created_at,
              })
              .from(dockRequests)
              .orderBy(desc(dockRequests.created_at))
              .limit(50),
            tx
              .select()
              .from(usageMeters)
              .where(eq(usageMeters.period_start, periodStart)),
            tx.select().from(clinicScribeSettings),
            tx
              .select()
              .from(scribeEvalRuns)
              .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
              .limit(25),
          ]);

        const planById = new Map(planRows.map((p) => [p.id, p]));
        const clinicById = new Map(clinicRows.map((cl) => [cl.id, cl]));
        const activeSubs = subRows.filter((s) => s.status === 'active' || s.status === 'trialing');
        const mrrPaise = activeSubs.reduce((sum, s) => {
          if (s.status !== 'active') return sum;
          return sum + (planById.get(s.plan_id)?.monthly_price_paise ?? 0);
        }, 0);

        const openRequests = reqRows.filter((q) => q.status === 'open');
        const scribeConsults = meterRows
          .filter((m) => m.dock_id === 'ambient-scribe')
          .reduce((sum, m) => sum + m.used, 0);
        const waMessages = meterRows
          .filter((m) => m.dock_id === 'whatsapp-delivery')
          .reduce((sum, m) => sum + m.used, 0);
        // Conservative India unit estimate: ₹1.20 / AI consult + ₹0.40 / WhatsApp message.
        const monthlyCogsPaise = scribeConsults * 120 + waMessages * 40;
        const scribeLiveCount = scribeRows.filter((s) => s.live).length;

        const subByClinic = new Map(subRows.map((s) => [s.clinic_id, s]));
        const planDockRows = await tx.select().from(planDocks);
        const limitsByPlanDock = new Map(
          planDockRows.map((pd) => [`${pd.plan_id}:${pd.dock_id}`, pd.meter_limits]),
        );

        const quotaAlerts = meterRows
          .map((m) => {
            const sub = subByClinic.get(m.clinic_id);
            const limits = sub ? limitsByPlanDock.get(`${sub.plan_id}:${m.dock_id}`) : undefined;
            const limit = limits?.[m.meter_key] ?? null;
            if (limit === null || limit <= 0) return null;
            const pct = Math.round((m.used / limit) * 100);
            if (pct < 80) return null;
            return {
              clinic_id: m.clinic_id,
              clinic_name: clinicById.get(m.clinic_id)?.name ?? 'Clinic',
              dock_id: m.dock_id,
              meter_key: m.meter_key,
              used: m.used,
              limit,
              percent: pct,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.percent - a.percent)
          .slice(0, 8);

        return {
          kpis: {
            total_clinics: clinicRows.length,
            active_clinics: activeSubs.length,
            mrr_paise: mrrPaise,
            pending_requests: openRequests.length,
            monthly_cogs_paise: monthlyCogsPaise,
            cogs_guardrail_paise: 100_000,
            scribe_live_clinics: scribeLiveCount,
            eval_runs_count: evalRows.length,
          },
          pending_requests: openRequests.slice(0, 8).map((q) => ({
            ...q,
            clinic_name: clinicById.get(q.clinic_id)?.name ?? 'Clinic',
            clinic_city: clinicById.get(q.clinic_id)?.city ?? null,
          })),
          quota_alerts: quotaAlerts,
          plans: planRows,
        };
      });

      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/clinics', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const rows = await withUser(control, { userId }, async (tx) => {
        const [clinicRows, subRows, planRows, planDockRows, overrideRows, memberRows, meterRows, scribeRows, evalRows] =
          await Promise.all([
            tx
              .select({
                id: clinics.id,
                name: clinics.name,
                slug: clinics.slug,
                city: clinics.city,
                state: clinics.state,
                data_region: clinics.data_region,
                created_at: clinics.created_at,
              })
              .from(clinics)
              .orderBy(desc(clinics.created_at)),
            tx.select().from(clinicSubscriptions).orderBy(desc(clinicSubscriptions.created_at)),
            tx.select().from(plans),
            tx.select().from(planDocks),
            tx.select().from(clinicDockOverrides),
            tx
              .select({
                clinic_id: clinicMemberships.clinic_id,
                role: clinicMemberships.role,
                active: clinicMemberships.active,
              })
              .from(clinicMemberships),
            tx.select().from(usageMeters).where(eq(usageMeters.period_start, periodStart)),
            tx.select().from(clinicScribeSettings),
            tx
              .select()
              .from(scribeEvalRuns)
              .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id)),
          ]);

        const planById = new Map(planRows.map((p) => [p.id, p]));
        const subByClinic = new Map<string, (typeof subRows)[number]>();
        for (const s of subRows) {
          if (!subByClinic.has(s.clinic_id)) subByClinic.set(s.clinic_id, s);
        }
        const scribeByClinic = new Map(scribeRows.map((s) => [s.clinic_id, s]));
        const latestEvalByClinic = new Map<string, ReturnType<typeof evalRunSummary>>();
        for (const e of evalRows) {
          if (!latestEvalByClinic.has(e.clinic_id)) {
            latestEvalByClinic.set(e.clinic_id, evalRunSummary(e));
          }
        }

        const now = new Date();
        return clinicRows.map((cl) => {
          const sub = subByClinic.get(cl.id);
          const plan = sub ? planById.get(sub.plan_id) : undefined;
          const activeMembers = memberRows.filter((m) => m.clinic_id === cl.id && m.active);
          const doctorCount = activeMembers.filter((m) => m.role === 'doctor').length;
          const baseDocks =
            sub && (sub.status === 'active' || sub.status === 'trialing')
              ? new Set(planDockRows.filter((pd) => pd.plan_id === sub.plan_id).map((pd) => pd.dock_id))
              : new Set<string>();
          for (const ov of overrideRows.filter((o) => o.clinic_id === cl.id)) {
            if (ov.expires_at && new Date(ov.expires_at) <= now) continue;
            if (ov.enabled) baseDocks.add(ov.dock_id);
            else baseDocks.delete(ov.dock_id);
          }
          const monthConsults = meterRows
            .filter((m) => m.clinic_id === cl.id && m.dock_id === 'ambient-scribe')
            .reduce((sum, m) => sum + m.used, 0);

          return {
            ...cl,
            subscription_status: sub?.status ?? 'none',
            plan_id: plan?.id ?? null,
            plan_name: plan?.name ?? 'No plan',
            monthly_price_paise: plan?.monthly_price_paise ?? 0,
            active_docks_count: baseDocks.size,
            doctor_count: doctorCount,
            staff_count: activeMembers.length,
            month_consults: monthConsults,
            scribe_live: scribeByClinic.get(cl.id)?.live ?? false,
            latest_eval: latestEvalByClinic.get(cl.id) ?? null,
          };
        });
      });

      return c.json({ ok: true, clinics: rows });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = OnboardClinicSchema.parse(raw);

      const created = await withUser(control, { userId }, async (tx) => {
        // Explicit column list respects 0003_rls.sql column-level INSERT grants (excludes patient_db_*; see L-046).
        const clinicRows = (await tx.execute(sql`
          INSERT INTO public.clinics (name, slug, city, state, data_region)
          VALUES (${input.name}, ${makeSlug(input.name)}, ${input.city ?? null}, ${input.state ?? null}, ${input.data_region})
          RETURNING id, name, slug, city, state, data_region, created_at
        `)) as unknown as Array<{
          id: string;
          name: string;
          slug: string;
          city: string | null;
          state: string | null;
          data_region: string;
          created_at: string;
        }>;
        const clinic = clinicRows[0];
        if (!clinic) throw new Error('clinic insert returned no row');

        const selectedPlan = input.plan_id
          ? (await tx.select().from(plans).where(eq(plans.id, input.plan_id)))[0]
          : (await tx.select().from(plans).where(eq(plans.active, true)).limit(1))[0];

        if (selectedPlan) {
          await tx.insert(clinicSubscriptions).values({
            clinic_id: clinic.id,
            plan_id: selectedPlan.id,
            status: 'active',
          });
        }

        const [owner] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, input.owner_email))
          .limit(1);

        if (owner) {
          await tx.insert(clinicMemberships).values({
            clinic_id: clinic.id,
            user_id: owner.id,
            role: 'owner',
            active: true,
          });
        }

        if (input.starting_docks.length > 0) {
          const validDocks = await tx
            .select({ id: docks.id })
            .from(docks)
            .where(inArray(docks.id, input.starting_docks));
          for (const d of validDocks) {
            await tx
              .insert(clinicDockOverrides)
              .values({
                clinic_id: clinic.id,
                dock_id: d.id,
                enabled: true,
                source: 'override',
                reason: 'Initial onboard selection',
                created_by: userId,
              })
              .onConflictDoUpdate({
                target: [clinicDockOverrides.clinic_id, clinicDockOverrides.dock_id],
                set: { enabled: true, source: 'override', reason: 'Initial onboard selection' },
              });
          }
        }

        const enabledDocks = await resolveClinicEnabledDocks(tx, clinic.id);
        return {
          clinic,
          plan: selectedPlan ?? null,
          owner_linked: Boolean(owner),
          enabled_docks: enabledDocks,
        };
      });

      return c.json({ ok: true, ...created }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/clinics/:id', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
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

      const enabledDocks = await withUser(control, { userId }, async (tx) => {
        if (input.enabled === null) {
          await tx
            .delete(clinicDockOverrides)
            .where(
              and(
                eq(clinicDockOverrides.clinic_id, clinicId.data),
                eq(clinicDockOverrides.dock_id, dockId.data),
              ),
            );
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

  r.put('/api/admin/clinics/:id/scribe', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateScribeSchema.parse(raw);

      const updated = await withUser(control, { userId }, async (tx) => {
        const [latest] = await tx
          .select()
          .from(scribeEvalRuns)
          .where(eq(scribeEvalRuns.clinic_id, clinicId.data))
          .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
          .limit(1);

        if (input.live) {
          if (!latest) {
            return { error: 'no_eval' as const };
          }
          const summary = evalRunSummary(latest);
          if (!summary.passes_gate) {
            return { error: 'gate_failed' as const };
          }
        }

        const [row] = await tx
          .insert(clinicScribeSettings)
          .values({
            clinic_id: clinicId.data,
            live: input.live,
            eval_run_id: latest?.id ?? null,
            changed_by: userId,
          })
          .onConflictDoUpdate({
            target: clinicScribeSettings.clinic_id,
            set: {
              live: input.live,
              eval_run_id: latest?.id ?? null,
              changed_by: userId,
              changed_at: sql`now()`,
            },
          })
          .returning();

        return { row };
      });

      if ('error' in updated) {
        return fail(
          c,
          409,
          'SCRIBE_GATE_FAILED',
          updated.error === 'no_eval'
            ? 'Record a passing eval run on owner clips before turning ambient scribe live'
            : 'Latest eval run does not pass the T-021 gate (owner clips, India pipeline, 0 hallucinated doses, F1 >= 92%)',
        );
      }

      await emit(c, clinicId.data, {
        type: 'scribe.updated',
        payload: { clinic_id: clinicId.data, live: input.live },
      });

      return c.json({ ok: true, scribe: updated.row });
    } catch (err) {
      return handleError(c, err);
    }
  });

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

  r.get('/api/admin/requests', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const statusFilter = c.req.query('status') ?? 'all';

      const rows = await withUser(control, { userId }, async (tx) => {
        const reqRows = await tx
          .select()
          .from(dockRequests)
          .orderBy(desc(dockRequests.created_at));
        const clinicRows = await tx
          .select({ id: clinics.id, name: clinics.name, city: clinics.city })
          .from(clinics);
        const dockRows = await tx.select().from(docks);
        const subRows = await tx.select().from(clinicSubscriptions);
        const planRows = await tx.select().from(plans);

        const clinicById = new Map(clinicRows.map((cl) => [cl.id, cl]));
        const dockById = new Map(dockRows.map((d) => [d.id, d]));
        const planById = new Map(planRows.map((p) => [p.id, p]));
        const subByClinic = new Map(subRows.map((s) => [s.clinic_id, s]));

        const mapped = reqRows.map((q) => {
          const cl = clinicById.get(q.clinic_id);
          const dk = dockById.get(q.dock_id);
          const sub = subByClinic.get(q.clinic_id);
          const plan = sub ? planById.get(sub.plan_id) : undefined;
          return {
            ...q,
            clinic_name: cl?.name ?? 'Clinic',
            clinic_city: cl?.city ?? null,
            dock_name: dk?.name ?? q.dock_id,
            dock_tier: dk?.tier ?? 'v1',
            plan_name: plan?.name ?? 'No plan',
            monthly_price_paise: plan?.monthly_price_paise ?? 0,
          };
        });

        if (statusFilter === 'open' || statusFilter === 'approved' || statusFilter === 'declined') {
          return mapped.filter((m) => m.status === statusFilter);
        }
        return mapped;
      });

      return c.json({ ok: true, requests: rows });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/requests/:id/resolve', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const reqId = UuidSchema.safeParse(c.req.param('id'));
      if (!reqId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid request id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = ResolveRequestSchema.parse(raw);

      const resolved = await withUser(control, { userId }, async (tx) => {
        const [reqRow] = await tx
          .select()
          .from(dockRequests)
          .where(eq(dockRequests.id, reqId.data));
        if (!reqRow) return null;

        const nextStatus = input.decision === 'decline' ? 'declined' : 'approved';
        const [updated] = await tx
          .update(dockRequests)
          .set({ status: nextStatus, resolved_at: sql`now()` })
          .where(eq(dockRequests.id, reqId.data))
          .returning();

        if (input.decision !== 'decline') {
          const isTrial = input.decision === 'grant_trial';
          const expiresAt = isTrial
            ? new Date(Date.now() + input.trial_days * 86_400_000).toISOString()
            : null;
          await tx
            .insert(clinicDockOverrides)
            .values({
              clinic_id: reqRow.clinic_id,
              dock_id: reqRow.dock_id,
              enabled: true,
              source: isTrial ? 'trial' : 'override',
              expires_at: expiresAt,
              reason: input.reason ?? input.decision,
              created_by: userId,
            })
            .onConflictDoUpdate({
              target: [clinicDockOverrides.clinic_id, clinicDockOverrides.dock_id],
              set: {
                enabled: true,
                source: isTrial ? 'trial' : 'override',
                expires_at: expiresAt,
                reason: input.reason ?? input.decision,
                created_by: userId,
              },
            });
        }

        const enabledDocks = await resolveClinicEnabledDocks(tx, reqRow.clinic_id);
        return { request: updated, clinicId: reqRow.clinic_id, dockId: reqRow.dock_id, enabledDocks };
      });

      if (!resolved) return fail(c, 404, 'NOT_FOUND', 'Dock request not found');

      if (input.decision !== 'decline') {
        await emit(c, resolved.clinicId, {
          type: 'docks.updated',
          payload: {
            clinic_id: resolved.clinicId,
            dock_id: resolved.dockId,
            enabled: true,
            enabled_docks: resolved.enabledDocks,
          },
        });
      }

      return c.json({ ok: true, request: resolved.request, enabled_docks: resolved.enabledDocks });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
