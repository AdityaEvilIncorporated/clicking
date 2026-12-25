import { brand } from '@clinic-os/schemas';
// Autopay (T-113): the payment company's messages, and the clinic owner's own side.
//
// A message is only a hint to look: a proven one makes us ask the company itself, so repeats, old
// messages and wrong amounts change nothing. Every unproven one gets the same empty 403.
import { withClinic } from '@clinic-os/db/client';
import { istToday } from '@clinic-os/db/deals';
import { clinicAutopayCharges, clinicAutopays, clinics } from '@clinic-os/db/schema';
import { assertClinicRole } from '@clinic-os/station/auth';
import { AutopayError, type ApprovalStep, type AutopayProvider } from '@clinic-os/station/autopay';
import type { FetchLike, IntegrationEnv } from '@clinic-os/station/integrations';
import { desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { autopayConnection, syncNow } from './admin/autopay';
import { addMonths } from './admin/payments';
import { fail, handleError, needControlDb } from './admin/shared';
import type { IntegrationRouteVariables } from './admin/integrations-shared';
import { isWith, loadItem, MONTHS_IN_AUTOPAY, syncItem, type Autopay } from './autopay-job';
import type { SettingsRouteVariables } from './settings-routes';

type Variables = SettingsRouteVariables & IntegrationRouteVariables;
type C = Context<{ Variables: Variables }>;

const MAX_BODY_BYTES = 256 * 1024;

const ApproveSchema = z.strictObject({
  autopay_id: z.uuid(),
  /** For the payment company, which needs it to reach the owner. Passed on, never stored. */
  phone: z.string().regex(/^[6-9]\d{9}$/),
});

const PERIOD_WORDS = {
  monthly: 'monthly',
  quarterly: 'every 3 months',
  half_yearly: 'every 6 months',
  yearly: 'yearly',
} as const;

export interface AutopayRouteOptions {
  getEnv: (c: C) => IntegrationEnv & { WEB_ORIGIN?: string };
  fetch?: FetchLike;
}

/** The first day of the next period that has no charge yet. */
function nextStart(a: Autopay, periods: readonly { period_to: string }[], today: string) {
  const from =
    periods
      .map((p) => p.period_to)
      .concat(today)
      .sort()
      .at(-1) ?? today;
  for (let i = 0; i < 1200; i += 1) {
    const day = addMonths(a.first_charge_on, i * MONTHS_IN_AUTOPAY[a.billing_period]);
    if (a.ends_on && day > a.ends_on) return null;
    if (day >= from) return day;
  }
  return null;
}

export function registerAutopayPublicRoutes<E extends { Variables: Variables }>(
  app: Hono<E>,
  options: AutopayRouteOptions,
): void {
  const r = app as unknown as Hono<{ Variables: Variables }>;
  const connection = (c: C) =>
    autopayConnection(c, needControlDb(c), options.getEnv(c), options.fetch);
  const refuse = () =>
    new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } });
  const webOrigin = (c: C) =>
    options.getEnv(c).WEB_ORIGIN?.split(',')[0]?.trim() || new URL(c.req.url).origin;

  r.post('/api/public/autopay/webhook', async (c) => {
    if (!c.get('dbs') || Number(c.req.header('content-length') ?? 0) > MAX_BODY_BYTES) {
      return refuse();
    }
    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return refuse();
    const { provider } = await connection(c);
    const message = await provider?.readWebhook(c.req.raw.headers, raw);
    if (!provider || !message) return refuse();
    const db = needControlDb(c);
    const item = message.ref ? await loadItem(db, message.ref) : null;
    // If the company or the database can't be reached this fails, and the company sends it again.
    if (item && isWith(provider, item.autopay)) await syncItem(db, provider, item, istToday());
    return c.json({ ok: true }, 200, { 'cache-control': 'no-store' });
  });

  // Where the payment company sends the owner back to. Some send a form, which a static page
  // can't take; what they send is ignored.
  r.on(['GET', 'POST'], '/api/public/autopay/return', (c) =>
    c.redirect(`${webOrigin(c)}/docks`, 303),
  );

  r.get('/api/owner/autopay', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const db = needControlDb(c);
      const read = () =>
        withClinic(db, ctx, async (tx) => ({
          rows: await tx
            .select()
            .from(clinicAutopays)
            .where(eq(clinicAutopays.clinic_id, ctx.clinicId))
            .orderBy(desc(clinicAutopays.created_at)),
          charges: await tx
            .select()
            .from(clinicAutopayCharges)
            .where(eq(clinicAutopayCharges.clinic_id, ctx.clinicId))
            .orderBy(desc(clinicAutopayCharges.period_from))
            .limit(12),
        }));
      let data = await read();
      const approving = data.rows.find((a) => a.status === 'approving');
      if (approving) {
        // The owner has probably just come back from the UPI app.
        const { provider } = await connection(c);
        await syncNow(db, provider, approving.mandate_ref);
        data = await read();
      }
      const { rows, charges } = data;
      const terms = (a: Autopay | undefined) =>
        a
          ? {
              id: a.id,
              status: a.status,
              paused_by: a.paused_by,
              amount_paise: a.amount_paise,
              max_paise: a.max_paise,
              billing_period: a.billing_period,
              first_charge_on: a.first_charge_on,
              ends_on: a.ends_on,
              practice: !a.live,
            }
          : null;
      const current = rows.find((a) => a.status === 'active' || a.status === 'paused');
      const open = charges.find((x) => x.status === 'scheduled');
      return c.json({
        ok: true,
        current: terms(current),
        waiting: terms(
          rows.find((a) => a.status === 'awaiting_approval' || a.status === 'approving'),
        ),
        stopped_by: current ? null : (rows.find((a) => a.status === 'ended')?.end_reason ?? null),
        /** Announced and on its way: exact amount and day. */
        upcoming: open
          ? {
              charge_on: open.charge_on,
              amount_paise: open.amount_paise,
              period_from: open.period_from,
            }
          : null,
        next_on:
          current?.status === 'active'
            ? nextStart(
                current,
                charges.filter((x) => x.status !== 'skipped'),
                istToday(),
              )
            : null,
        charges: charges
          .filter((x) => x.status === 'paid' || x.status === 'failed')
          .map((x) => ({
            id: x.id,
            charge_on: x.charge_on,
            amount_paise: x.amount_paise,
            status: x.status,
          })),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/owner/autopay/approve', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const input = ApproveSchema.parse(await c.req.json().catch(() => ({})));
      const email = c.get('session')?.user.email ?? '';
      const db = needControlDb(c);
      const { provider } = await connection(c);
      const start = () =>
        withClinic(db, ctx, async (tx) => {
          const [a] = await tx
            .select()
            .from(clinicAutopays)
            .where(eq(clinicAutopays.id, input.autopay_id));
          if (!a || !provider || !isWith(provider, a)) return null;
          const [clinic] = await tx
            .select({ name: clinics.name })
            .from(clinics)
            .where(eq(clinics.id, ctx.clinicId));
          const [row] = await tx.execute<{ ref: string | null }>(
            sql`SELECT app.autopay_start_approval(${a.id}::uuid, ${`soma-${crypto.randomUUID()}`}) AS ref`,
          );
          return row?.ref ? { ref: row.ref, a, clinicName: clinic?.name ?? '' } : null;
        });

      const step = async (p: AutopayProvider): Promise<ApprovalStep | null> => {
        // Twice at most: an approval that ran out is put away, and a new one is made.
        for (let i = 0; i < 2; i += 1) {
          const found = await start();
          if (!found) return null;
          const state = await p.getMandate(found.ref);
          if (state === 'waiting') return p.resumeApproval(found.ref);
          if (state === 'missing') {
            const made = await p.createMandate({
              ref: found.ref,
              maxPaise: found.a.max_paise,
              endsOn: found.a.ends_on,
              title: `${brand.productLine}, ${PERIOD_WORDS[found.a.billing_period]}`,
              payer: { name: found.clinicName, email, phone: input.phone },
              returnUrl: `${webOrigin(c)}/api/public/autopay/return`,
            });
            if (made.kind === 'done') await syncNow(db, p, found.ref);
            return made;
          }
          await syncNow(db, p, found.ref);
          if (state !== 'ended') return { kind: 'done' };
        }
        return null;
      };
      const next = provider ? await step(provider) : null;
      if (!next || !provider) {
        return fail(
          c,
          409,
          'NOT_WAITING',
          'These terms can’t be approved now. Load the page again.',
        );
      }
      return c.json({
        ok: true,
        checkout:
          next.kind === 'checkout'
            ? `/api/owner/autopay/checkout#${provider.live ? 'production' : 'sandbox'}.${next.session}`
            : null,
      });
    } catch (err) {
      if (err instanceof AutopayError) {
        return fail(c, 503, 'PAYMENT_COMPANY', 'The payment company did not answer. Try again.');
      }
      return handleError(c, err);
    }
  });

  // Opens Cashfree's own page. Its script never runs inside Soma: `sandbox` without
  // allow-same-origin gives this page no cookies and no access to anything of ours. The session is
  // behind the #, so it is in no log.
  r.get('/api/owner/autopay/checkout', (c) => {
    const nonce = crypto.randomUUID();
    return c.html(
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Approve autopay</title>
<p id="m">Opening the payment page.</p>
<script nonce="${nonce}" src="https://sdk.cashfree.com/js/v3/cashfree.js"></script>
<script nonce="${nonce}">
const [mode, ...rest] = location.hash.slice(1).split('.');
const failed = () => { document.getElementById('m').textContent = 'The payment page did not open. Go back and try again.'; };
try {
  Cashfree({ mode }).subscriptionsCheckout({ subsSessionId: rest.join('.'), redirectTarget: '_self' })
    .then((r) => { if (r && r.error) failed(); }, failed);
} catch { failed(); }
</script></html>`,
      200,
      {
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': `sandbox allow-scripts allow-forms allow-popups allow-top-navigation; default-src 'none'; script-src 'nonce-${nonce}' https://sdk.cashfree.com; style-src 'unsafe-inline'; img-src https://*.cashfree.com data:; connect-src https://*.cashfree.com; frame-src https://*.cashfree.com; form-action https://*.cashfree.com; frame-ancestors 'none'`,
      },
    );
  });

  r.post('/api/owner/autopay/stop', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const db = needControlDb(c);
      const [row] = await withClinic(db, ctx, (tx) =>
        tx.execute<{ refs: string[] | null }>(sql`SELECT to_jsonb(app.autopay_stop()) AS refs`),
      );
      const { provider } = await connection(c);
      let confirmed = true;
      for (const ref of row?.refs ?? []) {
        confirmed = (await syncNow(db, provider, ref)) && confirmed;
      }
      return c.json({ ok: true, confirmed });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
