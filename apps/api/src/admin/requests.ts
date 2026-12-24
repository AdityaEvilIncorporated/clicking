// Dock requests inbox and decisions (Stitch B4).
import { withUser } from '@clinic-os/db/client';
import {
  clinicDockOverrides,
  clinics,
  clinicSubscriptions,
  dockRequests,
  docks,
  plans,
} from '@clinic-os/db/schema';
import { assertAdmin, assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { resolveClinicEnabledDocks } from './enabled-docks';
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
});

export function registerRequestsRoutes(r: AdminRouter, { emit }: AdminDeps): void {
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
      const { userId } = assertAdmin(c.get('session') ?? null, 'requests.decline');
      const reqId = UuidSchema.safeParse(c.req.param('id'));
      if (!reqId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid request id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = ResolveRequestSchema.parse(raw);
      if (input.decision !== 'decline') assertSuperAdmin(c.get('session') ?? null);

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
          before: { status: reqRow.status },
          after: {
            status: nextStatus,
            ...(input.decision === 'decline' ? {} : { decision: input.decision }),
            ...(input.decision === 'grant_trial' ? { trial_days: input.trial_days } : {}),
          },
          details: { request_id: reqRow.id, dock_id: reqRow.dock_id },
        });

        const enabledDocks = await resolveClinicEnabledDocks(tx, reqRow.clinic_id);
        return {
          request: updated,
          clinicId: reqRow.clinic_id,
          dockId: reqRow.dock_id,
          enabledDocks,
        };
      });

      if (!resolved) return fail(c, 404, 'NOT_FOUND', 'Dock request not found');
      if ('error' in resolved) {
        return fail(c, 409, 'ALREADY_ANSWERED', 'This request was already answered');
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
