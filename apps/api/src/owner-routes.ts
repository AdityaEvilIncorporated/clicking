// Clinic Owner Overview (a9) & Self-Serve Docks / My Plan (a10) routes (T-041).
// Every query runs inside withClinic (control plane) or clinicDb.withClinic (patient DB) so
// Postgres RLS enforces strict clinic isolation. Zero PII is ever written to logs or audit metadata.
import { withClinic } from '@clinic-os/db/client';
import {
  currentDeals,
  dealMonthlyPaise,
  dealPeriodPaise,
  liveDealFeatures,
  type ClinicDeal,
} from '@clinic-os/db/deals';
import { ClinicDbError } from '@clinic-os/db/router';
import { featureRefusal, isBuiltInFeature } from '@clinic-os/schemas';
import {
  auditLogs,
  clinicDockOverrides,
  clinicMemberships,
  clinics,
  clinicSettings,
  clinicSubscriptions,
  dockRequests,
  docks,
  platformAuditEvents,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { clinicDoctorIds } from '@clinic-os/dock-sdk/server';
import { AuthError, assertClinicRole } from '@clinic-os/station/auth';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';

type C = Context<{ Variables: AuthRouteVariables }>;

const READ_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
const REQUEST_ROLES = ['owner', 'doctor'] as const;
const TIER_ORDER: Record<string, number> = { mvp: 0, v1: 1, v2: 2, shell: 3 };

const CreateDockRequestSchema = z.strictObject({
  dock_id: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
  note: z.string().trim().max(500).nullable().optional(),
});

const UpdateDigestSchema = z.strictObject({
  enabled: z.boolean(),
});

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
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'You do not have access to this clinic');
  }
  const pgCode =
    typeof err === 'object' && err !== null && 'cause' in err
      ? (err.cause as { code?: string } | undefined)?.code
      : undefined;
  if (pgCode === '23503') {
    return fail(c, 404, 'NOT_FOUND', 'Referenced dock or clinic does not exist');
  }
  if (pgCode === '42501') {
    return fail(c, 403, 'FORBIDDEN', 'You do not have permission for this action');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

function currentPeriodStart(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** What a clinic owner sees of their own deal. Private notes live in a table they cannot read. */
function ownDeal(deal: ClinicDeal) {
  return {
    name: deal.name,
    billing_period: deal.billing_period,
    amount_paise: deal.amount_paise,
    period_price_paise: dealPeriodPaise(deal),
    monthly_price_paise: dealMonthlyPaise(deal),
    gst: deal.gst,
    setup_fee_paise: deal.setup_fee_paise,
    discount_paise: deal.discount_paise,
    discount_ends_on: deal.discount_ends_on,
    features: deal.features,
    trial_ends_on: deal.trial_ends_on,
    starts_on: deal.starts_on,
    renews_on: deal.renews_on,
  };
}

export interface DiagnosisItemRaw {
  text?: unknown;
}

export function registerOwnerRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;

  r.get('/api/owner/docks-plan', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...READ_ROLES]);
      const dbs = needDbs(c);
      const periodStart = currentPeriodStart();
      const now = new Date();

      const data = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [
          [clinic],
          [sub],
          dockRows,
          overrideRows,
          meterRows,
          requestRows,
          deals,
          planDockMap,
        ] = await Promise.all([
          tx
            .select({
              id: clinics.id,
              name: clinics.name,
              city: clinics.city,
              state: clinics.state,
            })
            .from(clinics)
            .where(eq(clinics.id, ctx.clinicId)),
          tx
            .select({
              id: clinicSubscriptions.id,
              status: clinicSubscriptions.status,
              starts_at: clinicSubscriptions.starts_at,
              ends_at: clinicSubscriptions.ends_at,
            })
            .from(clinicSubscriptions)
            .where(eq(clinicSubscriptions.clinic_id, ctx.clinicId))
            .orderBy(desc(clinicSubscriptions.created_at))
            .limit(1),
          tx.select().from(docks).orderBy(asc(docks.name)),
          tx
            .select()
            .from(clinicDockOverrides)
            .where(eq(clinicDockOverrides.clinic_id, ctx.clinicId)),
          tx
            .select()
            .from(usageMeters)
            .where(
              and(
                eq(usageMeters.clinic_id, ctx.clinicId),
                eq(usageMeters.period_start, periodStart),
              ),
            ),
          tx
            .select({
              id: dockRequests.id,
              dock_id: dockRequests.dock_id,
              note: dockRequests.note,
              status: dockRequests.status,
              created_at: dockRequests.created_at,
              resolved_at: dockRequests.resolved_at,
            })
            .from(dockRequests)
            .where(eq(dockRequests.clinic_id, ctx.clinicId))
            .orderBy(desc(dockRequests.created_at)),
          // The database shows the deal to the clinic's owner only; features to every member.
          currentDeals(tx, [ctx.clinicId]),
          liveDealFeatures(tx, ctx.clinicId),
        ]);

        const deal = deals.get(ctx.clinicId);
        const overrideByDock = new Map(overrideRows.map((ov) => [ov.dock_id, ov]));
        const openRequestDockIds = new Set(
          requestRows.filter((req) => req.status === 'open').map((req) => req.dock_id),
        );
        const dockById = new Map(dockRows.map((d) => [d.id, d]));

        const sortedDocks = [...dockRows].sort((a, b) => {
          const ta = TIER_ORDER[a.tier] ?? 99;
          const tb = TIER_ORDER[b.tier] ?? 99;
          return ta !== tb ? ta - tb : a.name.localeCompare(b.name);
        });

        const catalog = sortedDocks
          .filter((d) => !isBuiltInFeature(d.id))
          .map((d) => {
            const ov = overrideByDock.get(d.id);
            const ovActive = ov && (!ov.expires_at || new Date(ov.expires_at) > now);

            let status: 'active' | 'trial' | 'locked' = 'locked';
            let source: 'plan' | 'override' | 'trial' | null = null;
            let trialDaysLeft: number | null = null;
            let expiresAt: string | null = null;

            if (ovActive) {
              if (!ov.enabled) {
                status = 'locked';
                source = 'override';
              } else if (ov.source === 'trial' && ov.expires_at) {
                status = 'trial';
                source = 'trial';
                expiresAt = ov.expires_at;
                trialDaysLeft = Math.max(
                  1,
                  Math.ceil((new Date(ov.expires_at).getTime() - now.getTime()) / 86_400_000),
                );
              } else {
                status = 'active';
                source = 'override';
                expiresAt = ov.expires_at ?? null;
              }
            } else if (planDockMap.has(d.id)) {
              status = 'active';
              source = 'plan';
            }

            return {
              id: d.id,
              name: d.name,
              tier: d.tier,
              description: d.description,
              status,
              source,
              trial_days_left: trialDaysLeft,
              expires_at: expiresAt,
              has_open_request: openRequestDockIds.has(d.id),
            };
          })
          // The sample that proves the framework is not offered to a clinic.
          .filter((d) => d.id !== 'hello-dock' || d.status !== 'locked');

        // Merge usage meters with the deal's limits (no hard-coded plan checks).
        const usedByKey = new Map(meterRows.map((m) => [`${m.dock_id}:${m.meter_key}`, m.used]));
        const meterKeys = new Set<string>(usedByKey.keys());
        for (const [dockId, limits] of planDockMap.entries()) {
          for (const key of Object.keys(limits ?? {})) {
            meterKeys.add(`${dockId}:${key}`);
          }
        }

        const meters = [...meterKeys].sort().map((compound) => {
          const sep = compound.indexOf(':');
          const dockId = compound.slice(0, sep);
          const meterKey = compound.slice(sep + 1);
          const limits = planDockMap.get(dockId);
          const limitVal = limits && meterKey in limits ? (limits[meterKey] ?? null) : null;
          return {
            dock_id: dockId,
            dock_name: dockById.get(dockId)?.name ?? dockId,
            meter_key: meterKey,
            used: usedByKey.get(compound) ?? 0,
            limit: limitVal,
          };
        });

        const requests = requestRows.map((req) => ({
          id: req.id,
          dock_id: req.dock_id,
          dock_name: dockById.get(req.dock_id)?.name ?? req.dock_id,
          note: req.note,
          status: req.status,
          created_at: req.created_at,
          resolved_at: req.resolved_at,
        }));

        return {
          clinic: clinic ?? null,
          subscription: sub
            ? {
                id: sub.id,
                status: sub.status,
                starts_at: sub.starts_at,
                ends_at: sub.ends_at,
                plan: deal ? ownDeal(deal) : null,
              }
            : null,
          meters,
          docks: catalog,
          requests,
        };
      });

      return c.json({
        ok: true,
        role: ctx.role,
        period_start: periodStart,
        ...data,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/owner/dock-requests', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...REQUEST_ROLES]);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = CreateDockRequestSchema.parse(raw);
      // Asking for an unbuilt feature is allowed: it tells us what clinics want.
      const refused = isBuiltInFeature(input.dock_id) ? featureRefusal(input.dock_id) : null;
      if (refused) return fail(c, 409, refused.code, refused.message);
      const dbs = needDbs(c);

      const result = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [dock] = await tx
          .select({ id: docks.id, name: docks.name })
          .from(docks)
          .where(eq(docks.id, input.dock_id));
        if (!dock) {
          return { kind: 'not_found' as const };
        }

        const [existingOpen] = await tx
          .select({ id: dockRequests.id })
          .from(dockRequests)
          .where(
            and(
              eq(dockRequests.clinic_id, ctx.clinicId),
              eq(dockRequests.dock_id, input.dock_id),
              eq(dockRequests.status, 'open'),
            ),
          )
          .limit(1);
        if (existingOpen) {
          return { kind: 'duplicate' as const };
        }

        const trimmedNote = input.note && input.note.length > 0 ? input.note : null;
        const [created] = await tx
          .insert(dockRequests)
          .values({
            clinic_id: ctx.clinicId,
            dock_id: input.dock_id,
            requested_by: ctx.userId,
            note: trimmedNote,
            status: 'open',
          })
          .returning({
            id: dockRequests.id,
            dock_id: dockRequests.dock_id,
            note: dockRequests.note,
            status: dockRequests.status,
            created_at: dockRequests.created_at,
            resolved_at: dockRequests.resolved_at,
          });
        if (!created) throw new Error('Insert dock_requests returned no row');

        await tx.insert(platformAuditEvents).values({
          actor_user_id: ctx.userId,
          action: 'dock_request.created',
          target: `clinic:${ctx.clinicId}`,
          metadata: {
            dock_id: input.dock_id,
            request_id: created.id,
            has_note: trimmedNote !== null,
          },
        });

        return {
          kind: 'created' as const,
          request: { ...created, dock_name: dock.name },
        };
      });

      if (result.kind === 'not_found') {
        return fail(c, 404, 'NOT_FOUND', 'Requested dock does not exist');
      }
      if (result.kind === 'duplicate') {
        return fail(c, 409, 'DUPLICATE_REQUEST', 'An open request already exists for this feature');
      }
      return c.json({ ok: true, request: result.request }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/owner/overview', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const dbs = needDbs(c);

      const clinic = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [row] = await tx
          .select({
            id: clinics.id,
            name: clinics.name,
            city: clinics.city,
            state: clinics.state,
          })
          .from(clinics)
          .where(eq(clinics.id, ctx.clinicId));
        return row ?? null;
      });

      const metrics = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const countRows = await tx.execute<{
          patients_seen: number;
          prev_patients_seen: number;
          scribe_consults: number;
        }>(sql`
          SELECT
            count(*) FILTER (
              WHERE (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
            )::int AS patients_seen,
            count(*) FILTER (
              WHERE (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 13)
                AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date < ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
            )::int AS prev_patients_seen,
            count(*) FILTER (
              WHERE (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
                AND EXISTS (
                  SELECT 1 FROM prescriptions pr
                  WHERE pr.clinic_id = e.clinic_id
                    AND pr.encounter_id = e.id
                    AND pr.ai_draft_rx IS NOT NULL
                )
            )::int AS scribe_consults
          FROM encounters e
          WHERE e.clinic_id = ${ctx.clinicId}::uuid
            AND e.status <> 'cancelled'
            AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 13)
        `);
        const counts = countRows[0] ?? {
          patients_seen: 0,
          prev_patients_seen: 0,
          scribe_consults: 0,
        };

        const waitRows = await tx.execute<{ avg_wait: number | null }>(sql`
          SELECT round(avg(EXTRACT(EPOCH FROM (p.approved_at - e.created_at)) / 60.0))::int AS avg_wait
          FROM encounters e
          JOIN LATERAL (
            SELECT pr.approved_at
            FROM prescriptions pr
            WHERE pr.clinic_id = e.clinic_id
              AND pr.encounter_id = e.id
              AND pr.status = 'approved'
              AND pr.approved_at IS NOT NULL
            ORDER BY pr.version ASC
            LIMIT 1
          ) p ON true
          WHERE e.clinic_id = ${ctx.clinicId}::uuid
            AND e.status <> 'cancelled'
            AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
            AND p.approved_at >= e.created_at
            AND EXTRACT(EPOCH FROM (p.approved_at - e.created_at)) <= 10800
        `);

        const dailyRows = await tx.execute<{
          date: string;
          day_label: string;
          count: number;
        }>(sql`
          SELECT
            to_char(d::date, 'YYYY-MM-DD') AS date,
            to_char(d::date, 'Dy') AS day_label,
            coalesce(c.cnt, 0)::int AS count
          FROM generate_series(
            (now() AT TIME ZONE 'Asia/Kolkata')::date - 6,
            (now() AT TIME ZONE 'Asia/Kolkata')::date,
            interval '1 day'
          ) AS d
          LEFT JOIN (
            SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS dt, count(*)::int AS cnt
            FROM encounters
            WHERE clinic_id = ${ctx.clinicId}::uuid
              AND status <> 'cancelled'
              AND (created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
            GROUP BY 1
          ) c ON c.dt = d::date
          ORDER BY d ASC
        `);

        const diagRows = await tx.execute<{ diagnosis: unknown }>(sql`
          SELECT pr.structured_rx->'diagnosis' AS diagnosis
          FROM prescriptions pr
          WHERE pr.clinic_id = ${ctx.clinicId}::uuid
            AND pr.status = 'approved'
            AND pr.approved_at IS NOT NULL
            AND (pr.approved_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
        `);

        const diagCounts = new Map<string, { label: string; count: number }>();
        let totalDiagnoses = 0;
        for (const row of diagRows) {
          if (!Array.isArray(row.diagnosis)) continue;
          for (const rawItem of row.diagnosis as DiagnosisItemRaw[]) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const rawText = typeof rawItem.text === 'string' ? rawItem.text.trim() : '';
            if (!rawText) continue;
            totalDiagnoses += 1;
            const key = rawText.toLowerCase();
            const existing = diagCounts.get(key);
            if (existing) existing.count += 1;
            else diagCounts.set(key, { label: rawText, count: 1 });
          }
        }
        const topDiagnoses = [...diagCounts.values()]
          .sort((a, b) =>
            b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label),
          )
          .slice(0, 4)
          .map((d) => ({
            text: d.label,
            count: d.count,
            pct: totalDiagnoses > 0 ? Math.round((d.count / totalDiagnoses) * 100) : 0,
          }));

        // Collections of the last 7 IST days from whichever money docks are on (AGENTS A1.1: a clinic
        // may have neither). The same rows and days as each dock's own day totals: a payment counts
        // on the day it came in, a refund comes off the day and method it was paid out.
        const [money] = await tx.execute<{ fee_tally: boolean; billing: boolean }>(sql`
          SELECT to_regclass('public.dk_fee_tally_entries') IS NOT NULL
                   AND app.has_dock(${ctx.clinicId}::uuid, 'fee-tally') AS fee_tally,
                 to_regclass('public.dk_billing_payments') IS NOT NULL
                   AND app.has_dock(${ctx.clinicId}::uuid, 'billing') AS billing
        `);
        const sources = [
          ...(money?.fee_tally
            ? [
                sql`SELECT fee_status AS method, amount_paise::bigint AS paise,
                           (recorded_at AT TIME ZONE 'Asia/Kolkata')::date AS day
                      FROM dk_fee_tally_entries
                     WHERE clinic_id = ${ctx.clinicId}::uuid AND fee_status <> 'due'`,
              ]
            : []),
          ...(money?.billing
            ? [
                sql`SELECT method, amount_paise::bigint, received_on
                      FROM dk_billing_payments WHERE clinic_id = ${ctx.clinicId}::uuid`,
                sql`SELECT method, -amount_paise::bigint, refunded_on
                      FROM dk_billing_refunds WHERE clinic_id = ${ctx.clinicId}::uuid`,
              ]
            : []),
        ];
        const collections = { cash: 0, upi: 0, card: 0, other: 0 };
        if (sources.length > 0) {
          const moneyRows = await tx.execute<{
            method: keyof typeof collections;
            paise: string;
          }>(sql`
            SELECT m.method, sum(m.paise)::bigint AS paise
              FROM (${sql.join(sources, sql` UNION ALL `)}) AS m (method, paise, day)
             WHERE m.day BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date - 6
                             AND (now() AT TIME ZONE 'Asia/Kolkata')::date
             GROUP BY m.method
          `);
          for (const row of moneyRows) collections[row.method] = Number(row.paise);
        }
        const totalCollectionsPaise =
          collections.cash + collections.upi + collections.card + collections.other;
        // Refunds can take a method below zero, so a share is kept within 0 to 100.
        const sharePct = (paise: number) =>
          totalCollectionsPaise > 0
            ? Math.min(100, Math.max(0, Math.round((paise / totalCollectionsPaise) * 100)))
            : 0;

        const [settingsRow] = await tx
          .select({ settings: clinicSettings.settings })
          .from(clinicSettings)
          .where(eq(clinicSettings.clinic_id, ctx.clinicId));
        const settingsObj =
          settingsRow?.settings && typeof settingsRow.settings === 'object'
            ? settingsRow.settings
            : {};
        const digestEnabled = Boolean(settingsObj.whatsapp_daily_digest_enabled);

        const patientsSeen = Number(counts.patients_seen ?? 0);
        const prevSeen = Number(counts.prev_patients_seen ?? 0);
        const scribeConsults = Number(counts.scribe_consults ?? 0);
        const patientsSeenDeltaPct =
          prevSeen > 0 ? Math.round(((patientsSeen - prevSeen) / prevSeen) * 100) : null;
        const scribeAdoptionPct =
          patientsSeen > 0 ? Math.round((scribeConsults / patientsSeen) * 100) : 0;

        // Per-doctor workload breakdown over the last 7 IST days.
        const activeDoctorIds = await clinicDoctorIds(tx);
        const byDoctorRows = await tx.execute<{
          doctor_id: string | null;
          patients_seen: number;
          approved_rx: number;
          scribe_consults: number;
        }>(sql`
          SELECT
            e.doctor_id,
            count(*)::int AS patients_seen,
            count(*) FILTER (
              WHERE EXISTS (
                SELECT 1 FROM prescriptions pr
                 WHERE pr.clinic_id = e.clinic_id
                   AND pr.encounter_id = e.id
                   AND pr.status = 'approved'
              )
            )::int AS approved_rx,
            count(*) FILTER (
              WHERE EXISTS (
                SELECT 1 FROM prescriptions pr
                 WHERE pr.clinic_id = e.clinic_id
                   AND pr.encounter_id = e.id
                   AND pr.ai_draft_rx IS NOT NULL
              )
            )::int AS scribe_consults
          FROM encounters e
          WHERE e.clinic_id = ${ctx.clinicId}::uuid
            AND e.status <> 'cancelled'
            AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 6)
          GROUP BY e.doctor_id
        `);

        const docMoneySources = [
          ...(money?.fee_tally
            ? [
                sql`SELECT e.doctor_id, f.amount_paise::bigint AS paise,
                           (f.recorded_at AT TIME ZONE 'Asia/Kolkata')::date AS day
                      FROM dk_fee_tally_entries f
                      JOIN encounters e ON e.clinic_id = f.clinic_id AND e.id = f.encounter_id
                     WHERE f.clinic_id = ${ctx.clinicId}::uuid AND f.fee_status <> 'due'`,
              ]
            : []),
          ...(money?.billing
            ? [
                sql`SELECT e.doctor_id, p.amount_paise::bigint AS paise, p.received_on AS day
                      FROM dk_billing_payments p
                      JOIN dk_billing_invoices i ON i.clinic_id = p.clinic_id AND i.id = p.invoice_id
                      JOIN encounters e ON e.clinic_id = i.clinic_id AND e.id = i.encounter_id
                     WHERE p.clinic_id = ${ctx.clinicId}::uuid`,
                sql`SELECT e.doctor_id, -r.amount_paise::bigint AS paise, r.refunded_on AS day
                      FROM dk_billing_refunds r
                      JOIN dk_billing_invoices i ON i.clinic_id = r.clinic_id AND i.id = r.invoice_id
                      JOIN encounters e ON e.clinic_id = i.clinic_id AND e.id = i.encounter_id
                     WHERE r.clinic_id = ${ctx.clinicId}::uuid`,
              ]
            : []),
        ];
        const collectionsByDoctor = new Map<string, number>();
        if (docMoneySources.length > 0) {
          const docMoneyRows = await tx.execute<{ doctor_id: string | null; paise: string }>(sql`
            SELECT m.doctor_id, sum(m.paise)::bigint AS paise
              FROM (${sql.join(docMoneySources, sql` UNION ALL `)}) AS m (doctor_id, paise, day)
             WHERE m.day BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date - 6
                             AND (now() AT TIME ZONE 'Asia/Kolkata')::date
             GROUP BY m.doctor_id
          `);
          for (const row of docMoneyRows) {
            if (row.doctor_id) collectionsByDoctor.set(row.doctor_id, Number(row.paise));
          }
        }

        const doctorIdList = [
          ...new Set([
            ...activeDoctorIds,
            ...byDoctorRows
              .map((r) => r.doctor_id)
              .filter((x): x is string => typeof x === 'string' && x.length > 0),
          ]),
        ];

        return {
          patients_seen: patientsSeen,
          patients_seen_delta_pct: patientsSeenDeltaPct,
          total_collections_paise: totalCollectionsPaise,
          collections_by_method_paise: collections,
          upi_pct: sharePct(collections.upi),
          cash_pct: sharePct(collections.cash),
          // The screen's "money is tracked" flag: true with either money dock on.
          fee_tally_available: sources.length > 0,
          avg_wait_minutes: Number(waitRows[0]?.avg_wait ?? 0),
          scribe_consults: scribeConsults,
          scribe_adoption_pct: scribeAdoptionPct,
          daily_volume: dailyRows.map((d) => ({
            date: d.date,
            day_label: d.day_label,
            count: Number(d.count ?? 0),
          })),
          top_diagnoses: topDiagnoses,
          digest_enabled: digestEnabled,
          doctorIdList,
          byDoctorRows,
          collectionsByDoctor,
        };
      });

      const staffMembers =
        metrics.doctorIdList.length === 0
          ? []
          : await withClinic(dbs.control.db, ctx, (tx) =>
              tx
                .select({
                  user_id: users.id,
                  full_name: users.full_name,
                  doctor_profile: clinicMemberships.doctor_profile,
                })
                .from(clinicMemberships)
                .innerJoin(users, eq(users.id, clinicMemberships.user_id))
                .where(
                  and(
                    eq(clinicMemberships.clinic_id, ctx.clinicId),
                    eq(clinicMemberships.active, true),
                  ),
                ),
            );
      const staffById = new Map(staffMembers.map((s) => [s.user_id, s]));
      const statsByDoc = new Map(
        metrics.byDoctorRows
          .filter((r): r is typeof r & { doctor_id: string } => r.doctor_id !== null)
          .map((r) => [r.doctor_id, r]),
      );
      const byDoctor = metrics.doctorIdList
        .map((docId) => {
          const staff = staffById.get(docId);
          const prof =
            staff?.doctor_profile && typeof staff.doctor_profile === 'object'
              ? (staff.doctor_profile as { specialty?: unknown; cabin?: unknown })
              : null;
          const st = statsByDoc.get(docId);
          const seen = Number(st?.patients_seen ?? 0);
          const scribe = Number(st?.scribe_consults ?? 0);
          return {
            doctor_id: docId,
            doctor_name: staff?.full_name ?? 'Doctor',
            specialty:
              typeof prof?.specialty === 'string' && prof.specialty.trim()
                ? prof.specialty.trim()
                : null,
            cabin: typeof prof?.cabin === 'string' && prof.cabin.trim() ? prof.cabin.trim() : null,
            patients_seen: seen,
            approved_rx: Number(st?.approved_rx ?? 0),
            scribe_consults: scribe,
            scribe_adoption_pct: seen > 0 ? Math.round((scribe / seen) * 100) : 0,
            collections_paise: metrics.collectionsByDoctor.get(docId) ?? 0,
          };
        })
        .sort((a, b) =>
          b.patients_seen !== a.patients_seen
            ? b.patients_seen - a.patients_seen
            : a.doctor_name.localeCompare(b.doctor_name),
        );

      const {
        doctorIdList: _d,
        byDoctorRows: _r,
        collectionsByDoctor: _m,
        ...publicMetrics
      } = metrics;
      void _d;
      void _r;
      void _m;

      return c.json({
        ok: true,
        role: ctx.role,
        clinic,
        ...publicMetrics,
        by_doctor: byDoctor,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.patch('/api/owner/digest', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateDigestSchema.parse(raw);
      const dbs = needDbs(c);

      await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const patchJson = JSON.stringify({ whatsapp_daily_digest_enabled: input.enabled });
        await tx.execute(sql`
          INSERT INTO clinic_settings (clinic_id, settings)
          VALUES (${ctx.clinicId}::uuid, ${patchJson}::text::jsonb)
          ON CONFLICT (clinic_id) DO UPDATE
          SET settings = coalesce(clinic_settings.settings, '{}'::jsonb) || ${patchJson}::text::jsonb,
              updated_at = now()
        `);

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'clinic.digest_updated',
          entity_type: 'clinic',
          entity_id: ctx.clinicId,
          metadata: { whatsapp_daily_digest_enabled: input.enabled },
        });
      });

      return c.json({ ok: true, digest_enabled: input.enabled });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
