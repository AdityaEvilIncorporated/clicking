// Super Admin API routes (T-010, Stitch B1-B4).
// Every route enforces assertSuperAdmin (is_super_admin && two_factor_enabled) and runs inside
// withUser(control.db, { userId }, ...) so Postgres RLS on the control plane enforces admin rights.
// Zero PHI exists in the control plane; no PII or secrets are ever logged.
import { withUser } from '@clinic-os/db/client';
import {
  aliasPhonetics,
  clinicDockOverrides,
  clinicMemberships,
  clinicScribeSettings,
  clinicSubscriptions,
  clinics,
  dockRequests,
  docks,
  drugsMaster,
  planDocks,
  plans,
  platformAuditEvents,
  salts,
  scribeEvalRuns,
  systemSettings,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { AuthError, assertSuperAdmin } from '@clinic-os/station/auth';
import type { RealtimeEventInput } from '@clinic-os/station/realtime';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';

type C = Context<{ Variables: AuthRouteVariables }>;

export interface AdminRouteOptions {
  /** Publishes a non-PHI realtime event (e.g. docks.updated) to a clinic's SSE listeners. */
  publishClinicEvent?: (c: C, clinicId: string, event: RealtimeEventInput) => Promise<void>;
}

const UuidSchema = z.uuid();
const DockIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9-]+$/);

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

const PlanDockToggleSchema = z.strictObject({
  enabled: z.boolean(),
  meter_limits: z.record(z.string(), z.number().int().min(0).nullable()).optional(),
});

const DrugSearchQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  schedule: z.enum(['all', 'H', 'H1', 'X', 'otc']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

const TIER_ORDER: Record<string, number> = { mvp: 0, v1: 1, v2: 2, shell: 3 };

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

class DbNotConfiguredError extends Error {}

function fail(c: C, status: 400 | 401 | 403 | 404 | 409 | 503, code: string, error: string) {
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
  if (pgCode === '23505') {
    return fail(c, 409, 'DUPLICATE_KEY', 'A record with that unique key already exists');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needControlDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Control database is not configured');
  return dbs.control.db;
}

function needDefaultPatientDb(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Patient database is not configured');
  return dbs.getDefaultPatientDb();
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
            tx.select().from(usageMeters).where(eq(usageMeters.period_start, periodStart)),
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
        const [
          clinicRows,
          subRows,
          planRows,
          planDockRows,
          overrideRows,
          memberRows,
          meterRows,
          scribeRows,
          evalRows,
        ] = await Promise.all([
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
              ? new Set(
                  planDockRows.filter((pd) => pd.plan_id === sub.plan_id).map((pd) => pd.dock_id),
                )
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
        const reqRows = await tx.select().from(dockRequests).orderBy(desc(dockRequests.created_at));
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
        return {
          request: updated,
          clinicId: reqRow.clinic_id,
          dockId: reqRow.dock_id,
          enabledDocks,
        };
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

  // ───────────── Plans & Dock Catalog Matrix (T-039, Stitch b5) ─────────────

  r.get('/api/admin/catalog', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);

      const catalog = await withUser(control, { userId }, async (tx) => {
        const [planRows, dockRows, planDockRows, subRows] = await Promise.all([
          tx.select().from(plans).orderBy(asc(plans.monthly_price_paise), asc(plans.created_at)),
          tx.select().from(docks).orderBy(asc(docks.id)),
          tx.select().from(planDocks),
          tx
            .select({ plan_id: clinicSubscriptions.plan_id, status: clinicSubscriptions.status })
            .from(clinicSubscriptions),
        ]);

        const docksByPlan = new Map<string, string[]>();
        const plansByDock = new Map<string, number>();
        for (const pd of planDockRows) {
          const list = docksByPlan.get(pd.plan_id) ?? [];
          list.push(pd.dock_id);
          docksByPlan.set(pd.plan_id, list);
          plansByDock.set(pd.dock_id, (plansByDock.get(pd.dock_id) ?? 0) + 1);
        }

        const activeClinicsByPlan = new Map<string, number>();
        for (const s of subRows) {
          if (s.status === 'active' || s.status === 'trialing') {
            activeClinicsByPlan.set(s.plan_id, (activeClinicsByPlan.get(s.plan_id) ?? 0) + 1);
          }
        }

        const sortedDocks = [...dockRows].sort((a, b) => {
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
          plan_docks: planDockRows.map((pd) => ({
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

        await tx.insert(platformAuditEvents).values({
          actor_user_id: userId,
          action: 'plan.created',
          target: `plan:${plan.key}`,
          metadata: {
            plan_id: plan.id,
            monthly_price_paise: plan.monthly_price_paise,
            active: plan.active,
            dock_count: assignedDockIds.length,
          },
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

      const updated = await withUser(control, { userId }, async (tx) => {
        const [plan] = await tx
          .select({ id: plans.id, key: plans.key })
          .from(plans)
          .where(eq(plans.id, planId.data))
          .limit(1);
        if (!plan) return { error: 'plan_not_found' as const };

        const [dock] = await tx
          .select({ id: docks.id })
          .from(docks)
          .where(eq(docks.id, dockId.data))
          .limit(1);
        if (!dock) return { error: 'dock_not_found' as const };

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
          await tx
            .delete(planDocks)
            .where(and(eq(planDocks.plan_id, planId.data), eq(planDocks.dock_id, dockId.data)));
        }

        await tx.insert(platformAuditEvents).values({
          actor_user_id: userId,
          action: 'plan.dock_updated',
          target: `plan:${planId.data}:${dockId.data}`,
          metadata: {
            plan_key: plan.key,
            dock_id: dockId.data,
            enabled: input.enabled,
          },
        });

        const [remaining, subs] = await Promise.all([
          tx
            .select({ dock_id: planDocks.dock_id })
            .from(planDocks)
            .where(eq(planDocks.plan_id, planId.data)),
          tx
            .select({
              clinic_id: clinicSubscriptions.clinic_id,
              status: clinicSubscriptions.status,
            })
            .from(clinicSubscriptions)
            .where(eq(clinicSubscriptions.plan_id, planId.data)),
        ]);

        const affectedClinicIds = [
          ...new Set(
            subs
              .filter((s) => s.status === 'active' || s.status === 'trialing')
              .map((s) => s.clinic_id),
          ),
        ];
        const enabledByClinic: Array<{ clinicId: string; enabledDocks: string[] }> = [];
        for (const cid of affectedClinicIds) {
          enabledByClinic.push({
            clinicId: cid,
            enabledDocks: await resolveClinicEnabledDocks(tx, cid),
          });
        }

        return {
          dockIds: remaining.map((pd) => pd.dock_id).sort(),
          enabledByClinic,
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

      for (const entry of updated.enabledByClinic) {
        await emit(c, entry.clinicId, {
          type: 'docks.updated',
          payload: {
            clinic_id: entry.clinicId,
            dock_id: dockId.data,
            enabled: input.enabled,
            enabled_docks: entry.enabledDocks,
          },
        });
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

  // ───────────── System Drug Master & AI Ops (T-039, Stitch b6) ─────────────

  r.get('/api/admin/system/drugs', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const query = DrugSearchQuerySchema.parse({
        q: c.req.query('q'),
        schedule: c.req.query('schedule') ?? 'all',
        page: c.req.query('page') ?? 1,
        pageSize: c.req.query('pageSize') ?? 20,
      });
      const patientDb = needDefaultPatientDb(c);
      const offset = (query.page - 1) * query.pageSize;

      const result = await withUser(patientDb, { userId }, async (tx) => {
        // Strictly global reference rows (clinic_id IS NULL) — zero clinic custom rows or PHI.
        const filters = [isNull(drugsMaster.clinic_id)];
        if (query.schedule === 'otc') {
          filters.push(isNull(drugsMaster.schedule));
        } else if (query.schedule !== 'all') {
          filters.push(eq(drugsMaster.schedule, query.schedule));
        }
        if (query.q && query.q.length > 0) {
          const pattern = `%${escapeLike(query.q)}%`;
          const aliasMatches = tx
            .select({ drug_id: aliasPhonetics.drug_id })
            .from(aliasPhonetics)
            .where(ilike(aliasPhonetics.alias, pattern));
          const searchCond = or(
            ilike(drugsMaster.brand_name, pattern),
            ilike(drugsMaster.generic_salt, pattern),
            ilike(drugsMaster.manufacturer, pattern),
            inArray(drugsMaster.id, aliasMatches),
          );
          if (searchCond) filters.push(searchCond);
        }

        const whereClause = and(...filters);

        const [scheduleRows, saltCountRows, aliasCountRows, totalRows, pageRows] =
          await Promise.all([
            tx
              .select({
                schedule: drugsMaster.schedule,
                total: count(),
              })
              .from(drugsMaster)
              .where(isNull(drugsMaster.clinic_id))
              .groupBy(drugsMaster.schedule),
            tx.select({ total: count() }).from(salts),
            tx
              .select({ total: count() })
              .from(aliasPhonetics)
              .innerJoin(drugsMaster, eq(drugsMaster.id, aliasPhonetics.drug_id))
              .where(isNull(drugsMaster.clinic_id)),
            tx.select({ total: count() }).from(drugsMaster).where(whereClause),
            tx
              .select({
                id: drugsMaster.id,
                brand_name: drugsMaster.brand_name,
                generic_salt: drugsMaster.generic_salt,
                strength: drugsMaster.strength,
                dosage_form: drugsMaster.dosage_form,
                manufacturer: drugsMaster.manufacturer,
                schedule: drugsMaster.schedule,
                source: drugsMaster.source,
              })
              .from(drugsMaster)
              .where(whereClause)
              .orderBy(asc(drugsMaster.brand_name), asc(drugsMaster.id))
              .limit(query.pageSize)
              .offset(offset),
          ]);

        const drugIds = pageRows.map((d) => d.id);
        const aliasRows =
          drugIds.length > 0
            ? await tx
                .select({
                  drug_id: aliasPhonetics.drug_id,
                  alias: aliasPhonetics.alias,
                })
                .from(aliasPhonetics)
                .where(inArray(aliasPhonetics.drug_id, drugIds))
                .orderBy(asc(aliasPhonetics.alias))
            : [];

        const aliasesByDrug = new Map<string, string[]>();
        for (const al of aliasRows) {
          const list = aliasesByDrug.get(al.drug_id) ?? [];
          list.push(al.alias);
          aliasesByDrug.set(al.drug_id, list);
        }

        const scheduleCounts = { H: 0, H1: 0, X: 0, otc: 0 };
        let totalDrugs = 0;
        for (const row of scheduleRows) {
          const n = Number(row.total);
          totalDrugs += n;
          if (row.schedule === 'H') scheduleCounts.H = n;
          else if (row.schedule === 'H1') scheduleCounts.H1 = n;
          else if (row.schedule === 'X') scheduleCounts.X = n;
          else scheduleCounts.otc += n;
        }

        const total = Number(totalRows[0]?.total ?? 0);
        return {
          stats: {
            total_drugs: totalDrugs,
            total_salts: Number(saltCountRows[0]?.total ?? 0),
            total_aliases: Number(aliasCountRows[0]?.total ?? 0),
            schedule_counts: scheduleCounts,
          },
          items: pageRows.map((d) => ({
            ...d,
            aliases: aliasesByDrug.get(d.id) ?? [],
          })),
          page: query.page,
          page_size: query.pageSize,
          total,
          total_pages: Math.max(1, Math.ceil(total / query.pageSize)),
        };
      });

      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/system/ai-ops', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);

      const data = await withUser(control, { userId }, async (tx) => {
        const [evalRows, scribeRows, clinicRows, openReqRows, sysRows, auditCountRows] =
          await Promise.all([
            tx
              .select({
                id: scribeEvalRuns.id,
                clinic_id: scribeEvalRuns.clinic_id,
                dataset: scribeEvalRuns.dataset,
                provider: scribeEvalRuns.provider,
                ai_mode: scribeEvalRuns.ai_mode,
                cases: scribeEvalRuns.cases,
                tp: scribeEvalRuns.tp,
                fp: scribeEvalRuns.fp,
                fn: scribeEvalRuns.fn,
                predicted_rows: scribeEvalRuns.predicted_rows,
                hallucinated_rows: scribeEvalRuns.hallucinated_rows,
                pipeline_version: scribeEvalRuns.pipeline_version,
                report_sha256: scribeEvalRuns.report_sha256,
                recorded_at: scribeEvalRuns.recorded_at,
              })
              .from(scribeEvalRuns)
              .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
              .limit(50),
            tx.select({ live: clinicScribeSettings.live }).from(clinicScribeSettings),
            tx.select({ id: clinics.id, name: clinics.name }).from(clinics),
            tx.select({ total: count() }).from(dockRequests).where(eq(dockRequests.status, 'open')),
            tx
              .select({ data_mode: systemSettings.data_mode })
              .from(systemSettings)
              .where(eq(systemSettings.id, 1))
              .limit(1),
            tx.select({ total: count() }).from(platformAuditEvents),
          ]);

        const clinicNameById = new Map(clinicRows.map((cl) => [cl.id, cl.name]));
        const runs = evalRows.map((row) => {
          const summary = evalRunSummary(row);
          return {
            id: summary.id,
            clinic_id: row.clinic_id,
            clinic_name: clinicNameById.get(row.clinic_id) ?? 'Clinic',
            dataset: summary.dataset,
            provider: summary.provider,
            ai_mode: summary.ai_mode,
            cases: summary.cases,
            tp: summary.tp,
            fp: summary.fp,
            fn: summary.fn,
            predicted_rows: summary.predicted_rows,
            hallucinated_rows: summary.hallucinated_rows,
            pipeline_version: summary.pipeline_version,
            has_report_hash: Boolean(row.report_sha256 && /^[0-9a-f]{64}$/.test(row.report_sha256)),
            recorded_at: summary.recorded_at,
            f1: summary.f1,
            passes_gate: summary.passes_gate,
          };
        });

        const passingRuns = runs.filter((r) => r.passes_gate);
        const totalHallucinatedRows = runs.reduce((sum, r) => sum + r.hallucinated_rows, 0);
        const bestF1 = runs.length > 0 ? Math.max(...runs.map((r) => r.f1)) : null;
        const latestF1 = runs[0]?.f1 ?? null;
        const scribeLiveClinics = scribeRows.filter((s) => s.live).length;

        return {
          summary: {
            total_runs: runs.length,
            passing_runs: passingRuns.length,
            latest_f1: latestF1,
            best_f1: bestF1,
            total_hallucinated_rows: totalHallucinatedRows,
            latest_passing_run: passingRuns[0] ?? null,
            scribe_live_clinics: scribeLiveClinics,
            gate_threshold: {
              min_f1: 0.92,
              max_hallucinated_rows: 0,
            },
          },
          runs,
          health: {
            data_mode: sysRows[0]?.data_mode ?? 'synthetic',
            scribe_live_clinics: scribeLiveClinics,
            total_clinics: clinicRows.length,
            pending_requests: Number(openReqRows[0]?.total ?? 0),
            audit_events_count: Number(auditCountRows[0]?.total ?? 0),
          },
        };
      });

      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
