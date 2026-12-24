// Dock requests inbox and decisions (Stitch B4).
import { withUser, type Tx } from '@clinic-os/db/client';
import { currentDeals, dealMonthlyPaise } from '@clinic-os/db/deals';
import {
  clinicDealNotes,
  clinicDeals,
  clinicDockOverrides,
  clinics,
  DEAL_BILLING_PERIODS,
  dockRequests,
  docks,
} from '@clinic-os/db/schema';
import { featureRefusal } from '@clinic-os/schemas';
import { assertAdmin, assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { resolveClinicEnabledDocks } from './enabled-docks';
import { switchSender } from './push-switches';
import {
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
} from './shared';

const ResolveRequestSchema = z.strictObject({
  decision: z.enum(['approve_included', 'grant_trial', 'approve_paid', 'decline']),
  trial_days: z.number().int().min(1).max(90).default(14),
  reason: z.string().trim().max(240).nullable().optional(),
  /** Paid add-on only: the agreed price per billing period, and the period the admin was shown. */
  addon_price_paise: z.number().int().min(1).max(1_000_000_000).optional(),
  billing_period: z.enum(DEAL_BILLING_PERIODS).optional(),
});

/**
 * Writes an add-on price into the clinic's deal as a new version that starts now. Everything else,
 * the private notes included, is carried over. Refused when a change is already waiting to start,
 * because a new version would replace it.
 */
async function addPaidFeature(
  tx: Tx,
  userId: string,
  clinicId: string,
  dockId: string,
  pricePaise: number,
  billingPeriod: string,
) {
  // The same lock as saving a deal, so two changes cannot use one version number.
  await tx.select({ id: clinics.id }).from(clinics).where(eq(clinics.id, clinicId)).for('update');
  const [newest] = await tx
    .select()
    .from(clinicDeals)
    .where(eq(clinicDeals.clinic_id, clinicId))
    .orderBy(desc(clinicDeals.version))
    .limit(1);
  if (!newest) return { error: 'no_deal' as const };
  if (new Date(newest.effective_from).getTime() > Date.now()) return { error: 'planned' as const };
  if (newest.billing_period !== billingPeriod) return { error: 'deal_changed' as const };

  const [notes] = await tx
    .select({ notes: clinicDealNotes.notes })
    .from(clinicDealNotes)
    .where(eq(clinicDealNotes.deal_id, newest.id));
  const old = newest.features[dockId];
  const [deal] = await tx
    .insert(clinicDeals)
    .values({
      ...newest,
      // The new row gets its own id and times.
      id: undefined,
      created_at: undefined,
      effective_from: undefined,
      version: newest.version + 1,
      features: {
        ...newest.features,
        [dockId]: { limits: old?.limits ?? {}, addon_price_paise: pricePaise },
      },
      created_by: userId,
    })
    .returning({ id: clinicDeals.id, version: clinicDeals.version });
  if (!deal) throw new Error('deal insert returned no row');
  if (notes) await tx.insert(clinicDealNotes).values({ deal_id: deal.id, notes: notes.notes });
  return {
    before: { deal_version: newest.version, addon_price_paise: old?.addon_price_paise ?? null },
    after: { deal_version: deal.version, addon_price_paise: pricePaise },
  };
}

const DEAL_PROBLEMS = {
  no_deal: ['NO_DEAL', 'This clinic has no deal yet. Save one on its page first.'],
  planned: [
    'DEAL_PLANNED',
    'A change to this deal is waiting to start. Add the price on the clinic’s deal page.',
  ],
  deal_changed: ['DEAL_CHANGED', 'This deal changed. Reload the page and check the price.'],
} as const;

export function registerRequestsRoutes(r: AdminRouter, deps: AdminDeps): void {
  const { emit } = deps;
  r.get('/api/admin/requests', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'requests.view');
      const control = needControlDb(c);
      const statusFilter = c.req.query('status') ?? 'all';

      const rows = await withUser(control, { userId }, async (tx) => {
        const reqRows = await tx.select().from(dockRequests).orderBy(desc(dockRequests.created_at));
        const clinicRows = await tx
          .select({ id: clinics.id, name: clinics.name, city: clinics.city })
          .from(clinics);
        const dockRows = await tx.select().from(docks);
        const deals = await currentDeals(tx);

        const clinicById = new Map(clinicRows.map((cl) => [cl.id, cl]));
        const dockById = new Map(dockRows.map((d) => [d.id, d]));

        const mapped = reqRows.map((q) => {
          const cl = clinicById.get(q.clinic_id);
          const dk = dockById.get(q.dock_id);
          const deal = deals.get(q.clinic_id);
          return {
            ...q,
            clinic_name: cl?.name ?? 'Clinic',
            clinic_city: cl?.city ?? null,
            dock_name: dk?.name ?? q.dock_id,
            dock_tier: dk?.tier ?? 'v1',
            plan_name: deal?.name ?? 'No plan',
            monthly_price_paise: deal ? dealMonthlyPaise(deal) : 0,
            billing_period: deal?.billing_period ?? null,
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
      const { userId } = assertAdmin(c.get('session') ?? null, 'requests.decline');
      const reqId = UuidSchema.safeParse(c.req.param('id'));
      if (!reqId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid request id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = ResolveRequestSchema.parse(raw);
      if (input.decision !== 'decline') assertSuperAdmin(c.get('session') ?? null);
      const paid =
        input.decision === 'approve_paid'
          ? { price: input.addon_price_paise, period: input.billing_period }
          : null;
      if (paid && (paid.price === undefined || paid.period === undefined)) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Enter the agreed add-on price');
      }

      // Declining switches nothing on, so there is nothing to send.
      const asked =
        input.decision === 'decline'
          ? undefined
          : await withUser(control, { userId }, async (tx) => {
              const [row] = await tx
                .select({ clinic_id: dockRequests.clinic_id })
                .from(dockRequests)
                .where(eq(dockRequests.id, reqId.data));
              return row;
            });
      const send = asked ? await switchSender(c, deps, asked.clinic_id) : undefined;

      const resolved = await withUser(control, { userId }, async (tx) => {
        const ofRequest = eq(dockRequests.id, reqId.data);
        const [known] = await tx
          .select({ id: dockRequests.id })
          .from(dockRequests)
          .where(ofRequest);
        if (!known) return null;
        // The database lets Support lock and change open requests only.
        const [reqRow] = await tx.select().from(dockRequests).where(ofRequest).for('update');
        if (!reqRow) return { error: 'already_answered' as const };
        const refused = input.decision === 'decline' ? null : featureRefusal(reqRow.dock_id);
        if (refused) return { error: 'refused' as const, refused };
        // A price is written once: an answered request cannot be approved as paid again.
        if (paid && reqRow.status !== 'open') return { error: 'already_answered' as const };
        const priced =
          paid?.price !== undefined && paid.period !== undefined
            ? await addPaidFeature(
                tx,
                userId,
                reqRow.clinic_id,
                reqRow.dock_id,
                paid.price,
                paid.period,
              )
            : null;
        if (priced && 'error' in priced) return { error: priced.error };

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

        await writeAudit(tx, {
          actorId: userId,
          action: input.decision === 'decline' ? 'request.declined' : 'request.approved',
          target: `clinic:${reqRow.clinic_id}`,
          before: { status: reqRow.status, ...priced?.before },
          after: {
            status: nextStatus,
            ...priced?.after,
            ...(input.decision === 'decline' ? {} : { decision: input.decision }),
            ...(input.decision === 'grant_trial' ? { trial_days: input.trial_days } : {}),
          },
          details: { request_id: reqRow.id, dock_id: reqRow.dock_id },
        });

        await send?.(tx);
        const enabledDocks = await resolveClinicEnabledDocks(tx, reqRow.clinic_id);
        return {
          request: updated,
          clinicId: reqRow.clinic_id,
          dockId: reqRow.dock_id,
          enabledDocks,
        };
      });

      if (!resolved) return fail(c, 404, 'NOT_FOUND', 'Dock request not found');
      if (resolved.error !== undefined) {
        if (resolved.error === 'already_answered') {
          return fail(c, 409, 'ALREADY_ANSWERED', 'This request was already answered');
        }
        if (resolved.error === 'refused') {
          return fail(c, 409, resolved.refused.code, resolved.refused.message);
        }
        const [code, message] = DEAL_PROBLEMS[resolved.error];
        return fail(c, 409, code, message);
      }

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
