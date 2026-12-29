// Support & Contact Enquiries inbox (T-161).
// Accessible to super_admin and support admin levels with fresh authenticator verification.
// Zero PHI is logged or copied into platform_audit_events (only status/has_note booleans).
import { withUser } from '@clinic-os/db/client';
import { supportSubmissions } from '@clinic-os/db/schema';
import { assertAdmin } from '@clinic-os/station/auth';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter } from './shared';

const KindFilterSchema = z.enum(['all', 'contact', 'problem']).default('all');
const StatusFilterSchema = z
  .enum(['all', 'active', 'open', 'in_progress', 'resolved', 'closed'])
  .default('all');
const UrgencyFilterSchema = z.enum(['all', 'urgent', 'normal']).default('all');

const UpdateSupportSchema = z
  .strictObject({
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    admin_note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.admin_note !== undefined, {
    message: 'Nothing to update',
  });

export function registerSupportAdminRoutes(r: AdminRouter): void {
  r.get('/api/admin/support', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'support.view');
      const control = needControlDb(c);
      const kind = KindFilterSchema.catch('all').parse(c.req.query('kind') ?? 'all');
      const status = StatusFilterSchema.catch('all').parse(c.req.query('status') ?? 'all');
      const urgency = UrgencyFilterSchema.catch('all').parse(c.req.query('urgency') ?? 'all');

      const result = await withUser(control, { userId }, async (tx) => {
        const filters: SQL[] = [];
        if (kind !== 'all') filters.push(eq(supportSubmissions.kind, kind));
        if (urgency !== 'all') filters.push(eq(supportSubmissions.urgency, urgency));
        if (status === 'active') {
          filters.push(inArray(supportSubmissions.status, ['open', 'in_progress']));
        } else if (status !== 'all') {
          filters.push(eq(supportSubmissions.status, status));
        }

        const items = await tx
          .select()
          .from(supportSubmissions)
          .where(filters.length > 0 ? and(...filters) : undefined)
          .orderBy(desc(supportSubmissions.created_at), desc(supportSubmissions.id))
          .limit(200);

        const [countRow] = await tx
          .select({
            open_total: sql<number>`count(*) FILTER (WHERE ${supportSubmissions.status} IN ('open', 'in_progress'))::int`,
            open_contact: sql<number>`count(*) FILTER (WHERE ${supportSubmissions.kind} = 'contact' AND ${supportSubmissions.status} IN ('open', 'in_progress'))::int`,
            open_problem: sql<number>`count(*) FILTER (WHERE ${supportSubmissions.kind} = 'problem' AND ${supportSubmissions.status} IN ('open', 'in_progress'))::int`,
            open_urgent: sql<number>`count(*) FILTER (WHERE ${supportSubmissions.urgency} = 'urgent' AND ${supportSubmissions.status} IN ('open', 'in_progress'))::int`,
          })
          .from(supportSubmissions);

        return {
          items,
          counts: {
            open_total: Number(countRow?.open_total ?? 0),
            open_contact: Number(countRow?.open_contact ?? 0),
            open_problem: Number(countRow?.open_problem ?? 0),
            open_urgent: Number(countRow?.open_urgent ?? 0),
          },
        };
      });

      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.patch('/api/admin/support/:id', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'support.manage');
      const parsedId = UuidSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid submission id');
      const raw: unknown = await c.req.json().catch(() => null);
      const input = UpdateSupportSchema.parse(raw);
      const control = needControlDb(c);

      const updated = await withUser(control, { userId }, async (tx) => {
        const [existing] = await tx
          .select()
          .from(supportSubmissions)
          .where(eq(supportSubmissions.id, parsedId.data))
          .for('update');
        if (!existing) return null;

        const nextStatus = input.status ?? existing.status;
        const nextNote =
          input.admin_note === undefined
            ? existing.admin_note
            : input.admin_note && input.admin_note.trim().length > 0
              ? input.admin_note.trim()
              : null;
        const isDone = nextStatus === 'resolved' || nextStatus === 'closed';
        const wasDone = existing.status === 'resolved' || existing.status === 'closed';

        const [row] = await tx
          .update(supportSubmissions)
          .set({
            status: nextStatus,
            admin_note: nextNote,
            resolved_by: isDone ? (wasDone ? (existing.resolved_by ?? userId) : userId) : null,
            resolved_at: isDone
              ? wasDone && existing.resolved_at
                ? existing.resolved_at
                : sql`now()`
              : null,
            updated_at: sql`now()`,
          })
          .where(eq(supportSubmissions.id, parsedId.data))
          .returning();

        await writeAudit(tx, {
          actorId: userId,
          action: 'support.updated',
          target: `support:${parsedId.data}`,
          before: { status: existing.status, has_note: existing.admin_note !== null },
          after: { status: nextStatus, has_note: nextNote !== null },
          details: { kind: existing.kind, category: existing.category },
        });

        return row;
      });

      if (!updated) return fail(c, 404, 'NOT_FOUND', 'Submission not found');
      return c.json({ ok: true, item: updated });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
