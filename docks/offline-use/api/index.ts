import {
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import type { Context } from 'hono';
import { z } from 'zod';
import { manifest } from '../manifest';

/*
 * Which computers may keep today's patients (docs/OFFLINE.md). What they keep comes from the same
 * routes the screens use, so this dock hands out no patient data.
 */

const STAFF = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
/** Far more than a clinic has. It only stops a list without end. */
const MOST_COMPUTERS = 50;

const NewComputer = z.strictObject({ label: z.string().trim().min(1).max(60) });

export type ComputerStatus = 'requested' | 'approved' | 'removed';
interface ComputerRow {
  [key: string]: unknown;
  id: string;
  label: string;
  status: ComputerStatus;
  requested_at: string;
}

const COLUMNS = sql`id, label, status, requested_at::text AS requested_at`;

export const api = defineDockApi(manifest, (r) => {
  r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

  r.get('/computers', requireRole(...STAFF), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const computers = await clinicTx(c, (tx) =>
      tx.execute<ComputerRow>(sql`
        SELECT ${COLUMNS}
          FROM dk_offline_use_computers
         WHERE status <> 'removed'
         ORDER BY requested_at DESC
         LIMIT ${MOST_COMPUTERS}
      `),
    );
    return c.json({
      ok: true,
      clinic_id: ctx.clinicId,
      can_approve: c.get('role') === 'owner',
      computers,
    });
  });

  /** A computer asks about itself. 404 also for another clinic's: it then forgets everything. */
  r.get('/computers/:id', requireRole(...STAFF), async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    const [computer] = id.success
      ? await clinicTx(c, (tx) =>
          tx.execute<ComputerRow>(
            sql`SELECT ${COLUMNS} FROM dk_offline_use_computers WHERE id = ${id.data}::uuid`,
          ),
        )
      : [];
    if (!computer) return c.json({ error: 'computer_not_found' }, 404);
    return c.json({ ok: true, computer });
  });

  r.post('/computers', requireRole(...STAFF), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const body = NewComputer.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    // An owner asking is the owner agreeing.
    const approved = c.get('role') === 'owner';
    const created = await clinicTx(c, async (tx) => {
      const [count] = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM dk_offline_use_computers WHERE status <> 'removed'
      `);
      if ((count?.n ?? 0) >= MOST_COMPUTERS) return null;
      const [row] = await tx.execute<ComputerRow>(sql`
        INSERT INTO dk_offline_use_computers
          (clinic_id, label, status, requested_by, decided_by, decided_at)
        VALUES (
          ${ctx.clinicId}::uuid, ${body.data.label}, ${approved ? 'approved' : 'requested'},
          ${ctx.userId}::uuid,
          ${approved ? ctx.userId : null}::uuid,
          CASE WHEN ${approved} THEN now() END
        )
        RETURNING ${COLUMNS}
      `);
      if (row) await log(tx, ctx, approved ? 'approved' : 'requested', row.id);
      return row ?? null;
    });
    if (!created) return c.json({ error: 'too_many_computers' }, 409);
    return c.json({ ok: true, computer: created }, 201);
  });

  const decide = async (c: Context<DockEnv>, status: 'approved' | 'removed') => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'computer_not_found' }, 404);
    const [computer] = await clinicTx(c, async (tx) => {
      // A removed computer has been told to forget everything, so it asks again as a new one.
      const rows = await tx.execute<ComputerRow>(sql`
        UPDATE dk_offline_use_computers
           SET status = ${status}, decided_by = ${ctx.userId}::uuid, decided_at = now()
         WHERE id = ${id.data}::uuid AND clinic_id = ${ctx.clinicId}::uuid
           AND status <> 'removed'
         RETURNING ${COLUMNS}
      `);
      if (rows[0]) await log(tx, ctx, status, id.data);
      return rows;
    });
    if (!computer) return c.json({ error: 'computer_not_found' }, 404);
    return c.json({ ok: true, computer });
  };
  r.post('/computers/:id/approve', requireRole('owner'), (c) => decide(c, 'approved'));
  r.post('/computers/:id/remove', requireRole('owner'), (c) => decide(c, 'removed'));
});

/** The name a person typed for the computer stays out of the activity log. */
async function log(
  tx: Parameters<Parameters<typeof clinicTx>[1]>[0],
  ctx: { clinicId: string; userId: string },
  what: ComputerStatus,
  id: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (
      ${ctx.clinicId}::uuid, ${ctx.userId}::uuid, ${`offline_computer.${what}`},
      'offline_computer', ${id}::uuid, '{}'::jsonb
    )
  `);
}

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
