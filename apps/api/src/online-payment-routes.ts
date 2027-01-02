// A clinic pays AnAtom itself, by UPI or card, on the payment company's page (T-180). What it owes
// is worked out here from its deal, never taken from the browser. The company is always asked
// before anything is written, as with autopay.
import { withClinic } from '@clinic-os/db/client';
import { istToday } from '@clinic-os/db/deals';
import { clinicAutopays, clinicOnlinePayments } from '@clinic-os/db/schema';
import { brand } from '@clinic-os/schemas';
import { assertClinicRole } from '@clinic-os/station/auth';
import { AutopayError } from '@clinic-os/station/autopay';
import type { FetchLike, IntegrationEnv } from '@clinic-os/station/integrations';
import { desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { autopayConnection } from './admin/autopay';
import type { IntegrationRouteVariables } from './admin/integrations-shared';
import { fail, handleError, needControlDb } from './admin/shared';
import { billsOf } from './bills';
import {
  amountToPay,
  firstToPay,
  isWith,
  savePayment,
  syncPayment,
  type OnlinePayment,
  type OwnAccount,
} from './online-payments';
import type { SettingsRouteVariables } from './settings-routes';

type Variables = SettingsRouteVariables & IntegrationRouteVariables;
type C = Context<{ Variables: Variables }>;

/** The amount the owner saw. If it has changed since, they are shown the new one first. */
const PaySchema = z.strictObject({ amount_paise: z.number().int().positive() });

export function registerOnlinePaymentRoutes<E extends { Variables: Variables }>(
  app: Hono<E>,
  options: { getEnv: (c: C) => IntegrationEnv & { WEB_ORIGIN?: string }; fetch?: FetchLike },
): void {
  const r = app as unknown as Hono<{ Variables: Variables }>;
  const connection = (c: C) =>
    autopayConnection(c, needControlDb(c), options.getEnv(c), options.fetch);

  const read = (c: C, ctx: ReturnType<typeof assertClinicRole>) =>
    withClinic(needControlDb(c), ctx, async (tx) => {
      const [row] = await tx.execute<{ account: OwnAccount | null; waiting: boolean | null }>(
        sql`SELECT app.online_payment_account() AS account,
                   app.agreement_state(${ctx.clinicId}::uuid) = 'payment' AS waiting`,
      );
      // A new clinic that is closed until its first payment (T-188).
      const waiting = row?.waiting === true;
      const recent = await tx
        .select()
        .from(clinicOnlinePayments)
        .orderBy(desc(clinicOnlinePayments.created_at))
        .limit(5);
      const [autopay] = await tx
        .select({ id: clinicAutopays.id })
        .from(clinicAutopays)
        .where(eq(clinicAutopays.status, 'active'))
        .limit(1);
      const due = row?.account
        ? (waiting ? firstToPay : amountToPay)(row.account, istToday())
        : null;
      // Autopay takes what falls due next. Only what is late is asked for beside it.
      return { due: autopay && !due?.late && !waiting ? null : due, recent, waiting };
    });

  r.get('/api/owner/pay', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const { provider } = await connection(c);
      let data = await read(c, ctx);
      const open = data.recent.find((p) => p.status === 'open');
      if (open && provider) {
        // The owner has probably just come back from the payment page.
        await syncPayment(needControlDb(c), provider, open).catch(() => undefined);
        data = await read(c, ctx);
      }
      const paid = data.recent.find((p) => p.status === 'paid');
      return c.json({
        ok: true,
        // Without a connection there is nothing to press, so nothing is shown.
        due: provider ? data.due : null,
        /** The ledger decides, after the payment company was asked. Not the way back to this page. */
        waiting: data.waiting,
        started: data.recent.some((p) => p.status === 'open'),
        practice: provider ? !provider.live : false,
        last_paid: paid
          ? { amount_paise: paid.amount_paise, on: istToday(new Date(paid.updated_at)) }
          : null,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Every bill of the clinic, for its owner to download (T-183). */
  r.get('/api/owner/bills', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const all = await withClinic(needControlDb(c), ctx, (tx) => billsOf(tx, ctx.clinicId));
      // Nothing about emails, and not a bill that AnAtom's details are still missing from.
      const bills = all
        .filter((b) => b.seller !== null)
        .map(({ mail: _mail, mail_tries: _tries, mailed_at: _mailed, ...bill }) => bill);
      return c.json({ ok: true, bills });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/owner/pay', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const seen = PaySchema.parse(await c.req.json().catch(() => ({})));
      const db = needControlDb(c);
      const { provider } = await connection(c);
      if (!provider) {
        return fail(c, 409, 'NOT_CONNECTED', 'Online payment is off. Contact us to pay.');
      }
      const site = options.getEnv(c).WEB_ORIGIN?.split(',')[0]?.trim() || new URL(c.req.url).origin;
      // An old payment is settled or put away first, so that only one can ever be paid.
      for (let i = 0; i < 3; i += 1) {
        const { due } = await read(c, ctx);
        if (due?.amount_paise !== seen.amount_paise) break;
        const [row] = await withClinic(db, ctx, (tx) =>
          tx.execute<{ payment: OnlinePayment | null }>(
            sql`SELECT app.online_payment_start(${crypto.randomUUID()}::uuid, ${due.amount_paise},
                  ${provider.id}, ${provider.live}) AS payment`,
          ),
        );
        const payment = row?.payment;
        if (!payment) break;
        if (!isWith(provider, payment)) {
          // Real money may have come in that these keys can't show. It waits for the live keys.
          if (payment.live) {
            return fail(c, 409, 'NOT_CONNECTED', 'Online payment is off. Contact us to pay.');
          }
          // A practice payment: no money was in it.
          await savePayment(db, payment.id, {
            status: 'closed',
            amountPaise: payment.amount_paise,
            url: '',
            reference: null,
            paidOn: null,
          });
          continue;
        }
        if (payment.amount_paise === due.amount_paise) {
          const made = await provider.createPayment({
            id: payment.id,
            amountPaise: payment.amount_paise,
            title: `${brand.productLine}, payment to AnAtom`,
            returnUrl: `${site}/api/public/autopay/return`,
          });
          if (made.status !== 'open') await savePayment(db, payment.id, made);
          if (made.status !== 'closed') return c.json({ ok: true, url: made.url });
          continue;
        }
        await provider.cancelPayment(payment.id);
        const after = await provider.getPayment(payment.id);
        // Never sent to the company, or put away there: another one can take its place.
        await savePayment(
          db,
          payment.id,
          after ?? {
            status: 'closed',
            amountPaise: payment.amount_paise,
            url: '',
            reference: null,
            paidOn: null,
          },
        );
      }
      return fail(c, 409, 'CHANGED', 'What you owe has changed. Load the page again.');
    } catch (err) {
      if (err instanceof AutopayError) {
        return fail(c, 503, 'PAYMENT_COMPANY', 'The payment page did not open. Try again.');
      }
      return handleError(c, err);
    }
  });
}
