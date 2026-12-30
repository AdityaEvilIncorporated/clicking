import { brand } from '@clinic-os/schemas';
import { createDb, type Db } from '@clinic-os/db/client';
import { istToday, type ClinicDeal } from '@clinic-os/db/deals';
import type { clinicAutopayCharges, clinicAutopays } from '@clinic-os/db/schema';
import {
  AutopayError,
  type AutopayProvider,
  type ChargeState,
  type MandateState,
} from '@clinic-os/station/autopay';
import {
  IntegrationRegistry,
  type FetchLike,
  type IntegrationEnv,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { safeLog } from '@clinic-os/station/observability';
import { sql } from 'drizzle-orm';
import { accountFor, addMonths, type Subscription } from './admin/payments';
import type { Env } from './env';
import { openPayments, syncPayment } from './online-payments';

/*
 * Autopay (T-113): what a clinic owes comes from its deal, the rules are in the control database
 * (0018), and this moves things along. The payment company is asked first, and what it answers is
 * what we write. Nothing here can charge a period twice: the database books the period before the
 * company hears of it, and the company knows each charge by our id.
 */

export const MONTHS_IN_AUTOPAY = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 } as const;
/** A charge is handed over this many days before its day, so that the notice has time. */
export const LEAD_DAYS = 3;
/** The database refuses anything earlier: less would not leave 24 hours for the notice. */
export const NOTICE_DAYS = 2;
/** Every hour, at this minute. Messages from the payment company come in between. */
const RUN_AT_MINUTE = 7;

export type Autopay = typeof clinicAutopays.$inferSelect;
type Charge = typeof clinicAutopayCharges.$inferSelect;

export interface AutopayItem {
  autopay: Autopay;
  charges: Charge[];
  /** Every charged period of the clinic, also under earlier terms. */
  periods: { from: string; to: string; open_paise: number }[];
  deals: ClinicDeal[];
  subscription: Subscription | null;
  payments: { paid_on: string; amount_paise: number }[];
}

interface Work {
  snapshot: RuntimeIntegrationsSnapshot;
  live_version: number | null;
  last_check_on: string | null;
  items: AutopayItem[];
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const latest = (a: string, b: string) => (a > b ? a : b);
const isOpen = (c: Charge) => c.status === 'planned' || c.status === 'scheduled';

export interface PlannedCharge {
  from: string;
  to: string;
  chargeOn: string;
  /** 0 = nothing is owed for this period. */
  amountPaise: number;
}

/** The periods to book today: the running one if it has no charge yet, and one about to start. */
export function chargesToPlan(item: AutopayItem, today: string): PlannedCharge[] {
  const { autopay } = item;
  if (autopay.status !== 'active') return [];
  const months = MONTHS_IN_AUTOPAY[autopay.billing_period];
  const booked = [...item.periods];
  const out: PlannedCharge[] = [];
  for (let i = 0; i < 1200; i += 1) {
    const from = addMonths(autopay.first_charge_on, i * months);
    const to = addMonths(autopay.first_charge_on, (i + 1) * months);
    if (from > addDays(today, LEAD_DAYS)) break;
    const chargeOn = latest(from, addDays(today, NOTICE_DAYS));
    if (chargeOn >= to || (autopay.ends_on && chargeOn > autopay.ends_on)) continue;
    if (booked.some((p) => p.from < to && from < p.to)) continue;
    // What the clinic owes up to the end of the period, once the charges under way have come in.
    // So cash that was already paid is not taken again.
    const underWay = booked.reduce((sum, p) => sum + p.open_paise, 0);
    const paid = [
      ...item.payments,
      ...(underWay ? [{ paid_on: today, amount_paise: underWay }] : []),
    ];
    const owed = accountFor(item.deals, item.subscription ?? undefined, paid, to).overdue_paise;
    const amountPaise = Math.min(autopay.amount_paise, owed);
    booked.push({ from, to, open_paise: amountPaise });
    out.push({ from, to, chargeOn, amountPaise });
  }
  return out;
}

const setMandate = (db: Db, ref: string, state: MandateState | 'closed' | 'finished') =>
  db.execute(sql`SELECT app.autopay_set_mandate(${ref}, ${state})`);

async function saveCharge(db: Db, chargeId: string, c: ChargeState): Promise<string | null> {
  const [row] = await db.execute<{ status: string | null }>(
    sql`SELECT app.autopay_charge_result(${chargeId}::uuid, ${c.status}, ${c.amountPaise}, ${c.paidOn}::date, ${c.reference}, ${c.reason}) AS status`,
  );
  return row?.status ?? null;
}

const dropped = (status: 'failed' | 'cancelled', c: Charge, reason: ChargeState['reason']) => ({
  status,
  amountPaise: c.amount_paise,
  reference: null,
  paidOn: null,
  reason,
});

export async function loadItem(db: Db, ref: string): Promise<AutopayItem | null> {
  const [row] = await db.execute<{ item: AutopayItem | null }>(
    sql`SELECT app.autopay_by_ref(${ref}) AS item`,
  );
  return row?.item ?? null;
}

/** Was it made with the connection in use now? If not, only that connection may touch it. */
export const isWith = (provider: AutopayProvider, a: Pick<Autopay, 'provider' | 'live'>) =>
  a.provider === provider.id && a.live === provider.live;

const reasonFor = (from: string) => `${brand.productLine}, period from ${from}`;

/** Hands a booked charge to the company. An unclear answer leaves it for the next run. */
async function raise(db: Db, provider: AutopayProvider, ref: string, c: Charge): Promise<void> {
  try {
    await provider.raiseCharge({
      ref,
      chargeId: c.id,
      amountPaise: c.amount_paise,
      chargeOn: c.charge_on,
      reason: reasonFor(c.period_from),
    });
    await saveCharge(db, c.id, { ...dropped('failed', c, null), status: 'scheduled' });
  } catch (err) {
    if (!(err instanceof AutopayError) || err.code !== 'refused') throw err;
    // Refused, unless it was a repeat of a charge the company already has.
    const known = await provider.getCharge(ref, c.id);
    await saveCharge(db, c.id, known ?? dropped('failed', c, 'refused'));
  }
}

/** Brings one autopay in line with the payment company. Throws if the company can't be reached. */
export async function syncItem(
  db: Db,
  provider: AutopayProvider,
  item: AutopayItem,
  today: string,
  /** Only the hourly job takes money, because only one of it runs at a time. */
  options: { collect?: boolean } = {},
): Promise<void> {
  const ref = item.autopay.mandate_ref;
  if (!ref) return;
  const state = await provider.getMandate(ref);
  if (state !== 'waiting' && state !== 'missing') await setMandate(db, ref, state);
  // Read again: the answer, or a person, may have changed it.
  let now = (await loadItem(db, ref)) ?? item;
  const stopped =
    now.autopay.status === 'ended' ||
    (now.autopay.status === 'paused' && now.autopay.paused_by === 'admin');
  // New terms took over: a charge already announced under the old ones still runs.
  const letRun = now.autopay.end_reason === 'replaced' || now.autopay.end_reason === 'finished';

  for (const c of now.charges.filter(isOpen)) {
    let known = await provider.getCharge(ref, c.id);
    const unwanted = !letRun && (stopped || isPaidAnyway(now, c));
    if (known?.status === 'scheduled' && unwanted) {
      await provider.cancelCharge(ref, c.id).catch(() => undefined);
      known = await provider.getCharge(ref, c.id);
    }
    // Could not be called off just now? Then it waits for the next run, and is never taken.
    if (known?.status === 'scheduled' && !unwanted && options.collect && provider.collectCharge) {
      try {
        await provider.collectCharge(ref, c.id);
        known = (await provider.getCharge(ref, c.id)) ?? known;
      } catch (err) {
        if (!(err instanceof AutopayError) || err.code !== 'refused') throw err;
        await provider.cancelCharge(ref, c.id);
        known = dropped('failed', c, 'refused');
      }
    }
    if (known) await saveCharge(db, c.id, known);
    else if (stopped) await saveCharge(db, c.id, dropped('cancelled', c, null));
    else if (c.charge_on < addDays(today, NOTICE_DAYS)) {
      await saveCharge(db, c.id, dropped('failed', c, 'notice_not_sent'));
    } else await raise(db, provider, ref, c);
  }

  now = (await loadItem(db, ref)) ?? now;
  if (now.autopay.status === 'ended') {
    if (now.autopay.provider_closed_at) return;
    if (letRun && now.charges.some(isOpen)) return;
    if (state === 'missing' || state === 'ended') {
      await setMandate(db, ref, 'closed');
      return;
    }
    await provider.cancelMandate(ref);
    const after = await provider.getMandate(ref);
    if (after === 'ended' || after === 'missing') await setMandate(db, ref, 'closed');
    return;
  }
  if (now.autopay.ends_on && now.autopay.ends_on < today && !now.charges.some(isOpen)) {
    await setMandate(db, ref, 'finished');
    return;
  }
  if (state !== 'active') return;
  for (const p of chargesToPlan(now, today)) {
    const [row] = await db.execute<{ id: string | null }>(
      sql`SELECT app.autopay_plan(${now.autopay.id}::uuid, ${p.from}::date, ${p.to}::date, ${p.chargeOn}::date,
                                  ${p.amountPaise || now.autopay.amount_paise}, ${p.amountPaise === 0}) AS id`,
    );
    if (!row?.id || p.amountPaise === 0) continue;
    const booked = (await loadItem(db, ref))?.charges.find((c) => c.id === row.id);
    if (booked) await raise(db, provider, ref, booked);
  }
}

/** Paid another way after the charge was announced? Then it must not run. */
function isPaidAnyway(item: AutopayItem, c: Charge): boolean {
  const others = item.periods.reduce(
    (sum, p) => sum + (p.from === c.period_from ? 0 : p.open_paise),
    0,
  );
  const paid = [
    ...item.payments,
    ...(others ? [{ paid_on: c.charge_on, amount_paise: others }] : []),
  ];
  const owed = accountFor(item.deals, item.subscription ?? undefined, paid, c.period_to);
  return owed.overdue_paise < c.amount_paise;
}

interface Difference {
  charge_id: string | null;
  kind:
    'approval_missing' | 'paid_only_there' | 'paid_only_here' | 'amount_differs' | 'unknown_charge';
  ours_paise: number | null;
  theirs_paise: number | null;
}

/** Our records next to the company's, for one autopay. */
export function compare(
  charges: readonly Charge[],
  theirs: readonly (ChargeState & { chargeId: string })[],
  mandate: MandateState,
): Difference[] {
  const out: Difference[] = [];
  if (mandate === 'missing') {
    out.push({ charge_id: null, kind: 'approval_missing', ours_paise: null, theirs_paise: null });
  }
  const mine = new Map(charges.map((c) => [c.id, c]));
  for (const t of theirs) {
    const c = mine.get(t.chargeId);
    const theirs_paise = t.amountPaise;
    if (!c) {
      if (t.status === 'paid' || t.status === 'scheduled') {
        out.push({ charge_id: null, kind: 'unknown_charge', ours_paise: null, theirs_paise });
      }
      continue;
    }
    const row = { charge_id: c.id, ours_paise: c.amount_paise, theirs_paise };
    if (t.amountPaise !== c.amount_paise) out.push({ ...row, kind: 'amount_differs' });
    else if (t.status === 'paid' && c.status !== 'paid')
      out.push({ ...row, kind: 'paid_only_there' });
    else if (t.status !== 'paid' && c.status === 'paid')
      out.push({ ...row, kind: 'paid_only_here' });
  }
  const listed = new Set(theirs.map((t) => t.chargeId));
  for (const c of charges) {
    if (c.status !== 'paid' || listed.has(c.id)) continue;
    out.push({
      charge_id: c.id,
      kind: 'paid_only_here',
      ours_paise: c.amount_paise,
      theirs_paise: null,
    });
  }
  return out;
}

async function check(db: Db, provider: AutopayProvider, ref: string): Promise<void> {
  const mandate = await provider.getMandate(ref);
  const ours = (await loadItem(db, ref))?.charges ?? [];
  const theirs = await provider.listCharges(
    ref,
    // A period that needed nothing never got a charge there.
    ours.filter((c) => c.status !== 'skipped').map((c) => c.id),
  );
  // Money that a lost message never told us about is written now; only what is left is listed.
  for (const t of theirs) {
    if (t.status !== 'paid') continue;
    const c = (await loadItem(db, ref))?.charges.find((x) => x.id === t.chargeId);
    if (c && c.status !== 'paid') await saveCharge(db, c.id, t);
  }
  const item = await loadItem(db, ref);
  if (!item) return;
  const found = compare(item.charges, theirs, mandate);
  await db.execute(
    sql`SELECT app.autopay_save_check(${item.autopay.id}::uuid, ${JSON.stringify(found)}::text::jsonb)`,
  );
}

/** Notes whether the company still accepts the keys. The Payments page shows it. */
async function checkKeys(
  db: Db,
  env: IntegrationEnv,
  snapshot: RuntimeIntegrationsSnapshot,
  fetch?: FetchLike,
): Promise<void> {
  const saved = snapshot.configs.find((c) => c.kind === 'payments' && c.enabled);
  if (!saved) return;
  const state = await new IntegrationRegistry().checkAutopayKeys(env, snapshot, fetch);
  if (state) await db.execute(sql`SELECT app.autopay_save_keys_state(${saved.version}, ${state})`);
}

export interface AutopayJobDeps {
  /** Tests play the payment company. */
  provider?: AutopayProvider;
  fetch?: FetchLike;
}

/** One pass over every autopay. Returns false if the job did not run. Never rejects. */
export async function runAutopayJob(
  env: Env & IntegrationEnv,
  now: number,
  deps: AutopayJobDeps = {},
): Promise<boolean> {
  const url = env.CONTROL_DATABASE_URL;
  if (new Date(now).getUTCMinutes() !== RUN_AT_MINUTE || !url) return false;
  const today = istToday(new Date(now));
  const handle = createDb(url, { max: 1 });
  try {
    const db = handle.db;
    const [row] = await db.execute<{ work: Work }>(sql`SELECT app.autopay_work() AS work`);
    const work = row?.work;
    if (!work) return true;
    // Two of these at once could ask for the same money twice. The lock ends with the connection.
    const [lock] = await db.execute<{ mine: boolean }>(
      sql`SELECT pg_try_advisory_lock(hashtextextended('autopay-job', 0)) AS mine`,
    );
    if (!lock?.mine) return true;
    await checkKeys(db, env, work.snapshot, deps.fetch);
    const open = await openPayments(db);
    if (work.items.length === 0 && open.length === 0) return true;
    let provider = deps.provider;
    if (!provider) {
      try {
        provider = (
          await new IntegrationRegistry().resolveAutopayProvider(env, work.snapshot, {
            liveVersion: work.live_version,
            ...(deps.fetch ? { fetch: deps.fetch } : {}),
          })
        ).provider;
      } catch {
        // Approved clinics, but no working connection: nothing is charged, and the admin says so.
        safeLog('error', { code: 'AUTOPAY_NOT_CONNECTED' });
        return false;
      }
    }
    /** Clinics that may just have paid by themselves: nothing is taken until we know. */
    const unclear = new Set<string>();
    for (const payment of open) {
      try {
        await syncPayment(db, provider, payment);
      } catch {
        unclear.add(payment.clinic_id);
        safeLog('error', { code: 'AUTOPAY_CLINIC_FAILED' });
      }
    }
    const [first] = await db.execute<{ yes: boolean }>(
      sql`SELECT app.autopay_start_check() AS yes`,
    );
    for (const item of work.items) {
      if (!isWith(provider, item.autopay)) continue;
      try {
        await syncItem(db, provider, item, today, {
          collect: !unclear.has(item.autopay.clinic_id),
        });
        if (first?.yes && item.autopay.mandate_ref) {
          await check(db, provider, item.autopay.mandate_ref);
        }
      } catch {
        // One clinic's trouble must not hold up the others. The next run tries again.
        safeLog('error', { code: 'AUTOPAY_CLINIC_FAILED' });
      }
    }
    return true;
  } catch {
    // Database errors can repeat values, so only the fact is logged (T-080).
    safeLog('error', { code: 'AUTOPAY_RUN_FAILED' });
    return false;
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
}
