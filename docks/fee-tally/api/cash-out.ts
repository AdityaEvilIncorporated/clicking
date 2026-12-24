import type { Tx } from '@clinic-os/db/client';
import { clinicTx, requireFrontDesk, sql, type DockApi } from '@clinic-os/dock-sdk/server';
import { orRefusal } from './money';
import { CancelCashOutInputSchema, CashOutInputSchema, UuidParamSchema } from './schemas';

/* Cash paid out of the drawer (T-115). The rules are in db/migrations/0003. */

export interface CashOutRow {
  [key: string]: unknown;
  id: string;
  amount_paise: number;
  purpose: string;
  paid_by: string;
  paid_at: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

const COLUMNS = sql`
  id, amount_paise, purpose, paid_by, paid_at::text AS paid_at, cancelled_by,
  cancelled_at::text AS cancelled_at, cancel_reason`;

/** The day's entries, cancelled ones included. */
export async function cashOutsOfDay(tx: Tx, clinicId: string, date: string): Promise<CashOutRow[]> {
  return [
    ...(await tx.execute<CashOutRow>(sql`
      SELECT ${COLUMNS}
        FROM dk_fee_tally_cash_outs
       WHERE clinic_id = ${clinicId}::uuid AND paid_on = ${date}::date
       ORDER BY paid_at, id
    `)),
  ];
}

/** Cash that left the drawer. A cancelled entry never left it. */
export const cashPaidOutPaise = (rows: readonly CashOutRow[]): number =>
  rows.reduce((sum, row) => (row.cancelled_at === null ? sum + row.amount_paise : sum), 0);

/** Ids and the amount only: the purpose and the reason are free text. */
async function audit(tx: Tx, clinicId: string, userId: string, action: string, row: CashOutRow) {
  await tx.execute(sql`
    INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (
      ${clinicId}::uuid, ${userId}::uuid, ${action}, 'fee_tally_cash_out',
      ${row.id}::uuid, ${JSON.stringify({ amount_paise: row.amount_paise })}::text::jsonb
    )
  `);
}

export function registerCashOutRoutes(r: Parameters<DockApi['build']>[0]): void {
  r.post('/cash-outs', requireFrontDesk('owner', 'receptionist'), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const body = CashOutInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const { id, purpose, amount_paise: amount } = body.data;

    const run = clinicTx(c, async (tx) => {
      const saved = async () => {
        const [row] = await tx.execute<CashOutRow>(sql`
          SELECT ${COLUMNS} FROM dk_fee_tally_cash_outs
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${id}::uuid
        `);
        return row;
      };
      // Sent again: answer with what is saved, also when the day has been closed since.
      let row = await saved();
      if (!row) {
        [row] = await tx.execute<CashOutRow>(sql`
          INSERT INTO dk_fee_tally_cash_outs (id, clinic_id, amount_paise, purpose, paid_by)
          VALUES (${id}::uuid, ${ctx.clinicId}::uuid, ${amount}, ${purpose}, ${ctx.userId}::uuid)
          ON CONFLICT (id) DO NOTHING
          RETURNING ${COLUMNS}
        `);
        if (row) await audit(tx, ctx.clinicId, ctx.userId, 'fee_tally.cash_paid_out', row);
        else row = await saved();
      }
      if (!row || row.purpose !== purpose || row.amount_paise !== amount) {
        return { error: 'id_already_used' };
      }
      return { error: null, cashOut: row };
    });

    const outcome = await orRefusal(run);
    if ('cashOut' in outcome) return c.json({ ok: true, cash_out: outcome.cashOut }, 201);
    return c.json(outcome, 409);
  });

  r.post('/cash-outs/:id/cancel', requireFrontDesk('owner', 'receptionist'), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const id = UuidParamSchema.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_id' }, 400);
    const body = CancelCashOutInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);

    const run = clinicTx(c, async (tx) => {
      const [row] = await tx.execute<CashOutRow>(sql`
        UPDATE dk_fee_tally_cash_outs
           SET cancelled_by = ${ctx.userId}::uuid, cancelled_at = now(),
               cancel_reason = ${body.data.reason}
         WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${id.data}::uuid
        RETURNING ${COLUMNS}
      `);
      if (!row) return { error: 'cash_out_not_found' };
      await audit(tx, ctx.clinicId, ctx.userId, 'fee_tally.cash_out_cancelled', row);
      return { error: null, cashOut: row };
    });

    const outcome = await orRefusal(run);
    if ('cashOut' in outcome) return c.json({ ok: true, cash_out: outcome.cashOut });
    return c.json(outcome, outcome.error === 'cash_out_not_found' ? 404 : 409);
  });
}
