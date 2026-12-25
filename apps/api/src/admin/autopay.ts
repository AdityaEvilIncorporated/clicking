// Autopay of a clinic, from the Super Admin's side (T-113): propose terms from the clinic's deal,
// change the amount, pause, resume, end, and allow real money. Only the clinic can approve.
import { withUser, type Db, type Tx } from '@clinic-os/db/client';
import { currentDeals, dealPeriodPaise, istToday } from '@clinic-os/db/deals';
import {
  autopayLive,
  AUTOPAY_PERIODS,
  clinicAutopayCharges,
  clinicAutopayDifferences,
  clinicAutopays,
  clinics,
  providerConfigs,
} from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import type { AutopayProvider } from '@clinic-os/station/autopay';
import {
  DEFAULT_SNAPSHOT,
  IntegrationModeError,
  type FetchLike,
  type IntegrationEnv,
} from '@clinic-os/station/integrations';
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  addDays,
  isWith,
  NOTICE_DAYS,
  LEAD_DAYS,
  loadItem,
  syncItem,
  type Autopay,
} from '../autopay-job';
import type { Env } from '../env';
import { writeAudit } from './audit';
import type { IntegrationRouteVariables } from './integrations-shared';
import { clinicAccounts, lockClinic } from './payments';
import {
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
  type C,
} from './shared';

/**
 * none: nothing saved. practice and test move no money. live_off: live keys, waiting for a Super
 * Admin's yes. test_with_real: practice or test keys, which are not used next to real data.
 * problem: the saved keys can't be read.
 */
export type ConnectionState =
  'none' | 'practice' | 'test' | 'live_off' | 'live' | 'test_with_real' | 'problem';

/** The payment company in use, or why there is none. */
export async function autopayConnection(
  c: { get: (key: never) => unknown },
  db: Db,
  env: IntegrationEnv,
  fetch?: FetchLike,
): Promise<{ state: ConnectionState; provider: AutopayProvider | null }> {
  const get = <K extends keyof IntegrationRouteVariables>(key: K) =>
    c.get(key as never) as IntegrationRouteVariables[K];
  const registry = get('integrationRegistry');
  const snapshot = get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
  const saved = snapshot.configs.find((x) => x.kind === 'payments' && x.enabled);
  if (!registry || !saved) return { state: 'none', provider: null };
  const [row] = await db.execute<{ version: number | null }>(
    sql`SELECT app.autopay_live_version() AS version`,
  );
  try {
    const { provider } = await registry.resolveAutopayProvider(env, snapshot, {
      liveVersion: row?.version ?? null,
      ...(fetch ? { fetch } : {}),
    });
    const state = provider.live ? 'live' : provider.id === 'fake' ? 'practice' : 'test';
    return { state, provider };
  } catch (err) {
    if (!(err instanceof IntegrationModeError)) return { state: 'problem', provider: null };
    const live = saved.settings.environment === 'live';
    return { state: live ? 'live_off' : 'test_with_real', provider: null };
  }
}

/** The account that new terms are made for. While real money is off, terms wait for it. */
function accountOf(state: ConnectionState, provider: AutopayProvider | null) {
  if (provider) return { provider: provider.id, live: provider.live };
  return state === 'live_off' ? { provider: 'cashfree', live: true } : null;
}

/** The saved keys of a real payment company, if any. */
async function savedKeys(tx: Tx) {
  const [cfg] = await tx
    .select()
    .from(providerConfigs)
    .where(and(eq(providerConfigs.kind, 'payments'), eq(providerConfigs.enabled, true)));
  if (cfg?.provider_id !== 'cashfree') return null;
  const environment = cfg.settings.environment === 'live' ? 'live' : 'test';
  return { environment, version: cfg.version } as const;
}

/** What the company last said about exactly these keys. null = not asked yet. */
const keysStateOf = (
  live: typeof autopayLive.$inferSelect | undefined,
  keys: { version: number } | null,
) => (keys && live?.keys_version === keys.version ? live.keys_state : null);

/** Tells the payment company now. false = it could not be reached, and the hourly job goes on. */
export async function syncNow(db: Db, provider: AutopayProvider | null, ref: string | null) {
  if (!ref) return true;
  if (!provider) return false;
  try {
    const item = await loadItem(db, ref);
    if (!item || !isWith(provider, item.autopay)) return false;
    await syncItem(db, provider, item, istToday());
    return true;
  } catch {
    return false;
  }
}

const Day = z.iso.date();
const Paise = z.number().int().min(100).max(100_000_000);
const TermsSchema = z
  .strictObject({
    amount_paise: Paise,
    max_paise: Paise,
    billing_period: z.enum(AUTOPAY_PERIODS),
    first_charge_on: Day,
    ends_on: Day.nullable(),
    /** From the button beside the deal's terms: only for a clinic that has no autopay yet. */
    first_only: z.boolean().optional(),
  })
  .refine((t) => t.max_paise >= t.amount_paise, { path: ['max_paise'] })
  .refine((t) => !t.ends_on || t.ends_on >= t.first_charge_on, { path: ['ends_on'] });
const ActionSchema = z.strictObject({ action: z.enum(['pause', 'resume', 'cancel']) });
const SetupSchema = z.strictObject({
  step: z.enum(['webhook', 'upi', 'upi_high', 'tried']),
  done: z.boolean(),
});
const LiveSchema = z.strictObject({ live: z.boolean(), confirm: z.literal(true) });

const termsOf = (a: Autopay) => ({
  amount_paise: a.amount_paise,
  max_paise: a.max_paise,
  billing_period: a.billing_period,
  first_charge_on: a.first_charge_on,
  ends_on: a.ends_on,
});

const sameTerms = (a: Autopay, terms: ReturnType<typeof termsOf>) =>
  a.status !== 'active' &&
  a.status !== 'paused' &&
  (Object.keys(terms) as (keyof typeof terms)[]).every((key) => a[key] === terms[key]);

/** Where the payment company sends its messages: through the clinics' site, like every call. */
export const siteAddress = (c: C, path: string) => {
  const site = (c.env as Env | undefined)?.WEB_ORIGIN?.split(',')[0]?.trim();
  return `${site || new URL(c.req.url).origin}${path}`;
};

/** The end of the last period that already has a charge. Later terms start there or after. */
async function chargedUntil(tx: Tx, clinicId: string): Promise<string | null> {
  const [row] = await tx
    .select({ day: sql<string | null>`max(${clinicAutopayCharges.period_to})::text` })
    .from(clinicAutopayCharges)
    .where(
      and(eq(clinicAutopayCharges.clinic_id, clinicId), ne(clinicAutopayCharges.status, 'skipped')),
    );
  return row?.day ?? null;
}

const max = (...days: (string | null)[]) =>
  days
    .filter((d) => d !== null)
    .sort()
    .at(-1) as string;

export function registerAutopayRoutes(r: AdminRouter, deps: AdminDeps): void {
  const connection = (c: C) => {
    const key = deps.getEncryptionKey(c);
    return autopayConnection(c, needControlDb(c), key ? { CLINIC_DB_ENCRYPTION_KEY: key } : {});
  };

  /**
   * Asks the company about the saved keys, if it has not said yes to them yet. So a saved or
   * mended key shows at once; a key that stops working is noticed by the hourly job.
   */
  const askAboutKeys = async (c: C, userId: string) => {
    const db = needControlDb(c);
    const { keys, live } = await withUser(db, { userId }, async (tx) => ({
      keys: await savedKeys(tx),
      live: (await tx.select().from(autopayLive))[0],
    }));
    const registry = c.get('integrationRegistry' as never) as
      IntegrationRouteVariables['integrationRegistry'] | undefined;
    const snapshot = c.get('integrationsSnapshot' as never) as
      IntegrationRouteVariables['integrationsSnapshot'] | undefined;
    const version = snapshot?.configs.find((x) => x.kind === 'payments')?.version;
    if (!registry || !snapshot || !keys || version !== keys.version) return;
    if (keysStateOf(live, keys) === 'ok') return;
    const key = deps.getEncryptionKey(c);
    const state = await registry.checkAutopayKeys(
      key ? { CLINIC_DB_ENCRYPTION_KEY: key } : {},
      snapshot,
    );
    if (state) await db.execute(sql`SELECT app.autopay_save_keys_state(${version}, ${state})`);
  };

  // The connection, and the clinics whose autopay needs a person.
  r.get('/api/admin/autopay', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { state } = await connection(c);
      await askAboutKeys(c, userId);
      const data = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [live] = await tx.select().from(autopayLive);
        const keys = await savedKeys(tx);
        const doneFor = (env: 'test' | 'live' | null | undefined) =>
          keys !== null && env === keys.environment;
        const [tried] = await tx
          .select({ id: clinicAutopayCharges.id })
          .from(clinicAutopayCharges)
          .innerJoin(clinicAutopays, eq(clinicAutopays.id, clinicAutopayCharges.autopay_id))
          .where(
            and(
              eq(clinicAutopayCharges.status, 'paid'),
              eq(clinicAutopays.provider, 'cashfree'),
              eq(clinicAutopays.live, false),
            ),
          )
          .limit(1);
        const differences = await tx
          .select({
            clinic_id: clinicAutopayDifferences.clinic_id,
            clinic_name: clinics.name,
            count: sql<number>`count(*)::int`,
          })
          .from(clinicAutopayDifferences)
          .innerJoin(clinics, eq(clinics.id, clinicAutopayDifferences.clinic_id))
          .groupBy(clinicAutopayDifferences.clinic_id, clinics.name)
          .orderBy(clinics.name);
        // Terms the clinic can't see any more, because their first charge is too near.
        const late = await tx
          .select({ clinic_id: clinicAutopays.clinic_id, clinic_name: clinics.name })
          .from(clinicAutopays)
          .innerJoin(clinics, eq(clinics.id, clinicAutopays.clinic_id))
          .where(
            and(
              eq(clinicAutopays.status, 'awaiting_approval'),
              lt(clinicAutopays.first_charge_on, addDays(istToday(), NOTICE_DAYS)),
            ),
          )
          .orderBy(clinics.name);
        return {
          last_check_on: live?.last_check_on ?? null,
          differences,
          late,
          keys_state: keysStateOf(live, keys),
          setup: {
            environment: keys?.environment ?? null,
            webhook_url: siteAddress(c, '/api/public/autopay/webhook'),
            webhook: doneFor(live?.webhook_set_for),
            upi: doneFor(live?.upi_on_for),
            upi_high: doneFor(live?.upi_high_on_for),
            // Soma saw a test charge go through, or a Super Admin says that one did.
            tried: tried ? 'seen' : live?.tried_at ? 'ticked' : null,
          },
        };
      });
      return c.json({ ok: true, connection: state, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // The steps at the payment company, which Soma can't check itself.
  r.put('/api/admin/autopay/setup', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { step, done } = SetupSchema.parse(await c.req.json().catch(() => ({})));
      const saved = await withUser(needControlDb(c), { userId }, async (tx) => {
        const keys = await savedKeys(tx);
        if (!keys && step !== 'tried') return false;
        const [before] = await tx.select().from(autopayLive).for('update');
        const doneFor = done ? (keys?.environment ?? null) : null;
        const change = {
          webhook: { webhook_set_for: doneFor },
          upi: { upi_on_for: doneFor },
          upi_high: { upi_high_on_for: doneFor },
          tried: { tried_at: done ? sql`now()` : null },
        }[step];
        await tx
          .update(autopayLive)
          .set({ ...change, updated_by: userId, updated_at: sql`now()` })
          .where(eq(autopayLive.id, 1));
        const was = {
          webhook: before?.webhook_set_for,
          upi: before?.upi_on_for,
          upi_high: before?.upi_high_on_for,
        };
        await writeAudit(tx, {
          actorId: userId,
          action: 'autopay.setup_changed',
          target: 'system:autopay',
          before: {
            step,
            done:
              step === 'tried'
                ? before?.tried_at != null
                : keys !== null && was[step] === keys.environment,
          },
          after: { step, done },
          details: { account: keys?.environment ?? null },
        });
        return true;
      });
      if (!saved) return fail(c, 409, 'NO_KEYS', 'Save the account keys first');
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/autopay/live', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { live } = LiveSchema.parse(await c.req.json().catch(() => ({})));
      const saved = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [cfg] = await tx
          .select()
          .from(providerConfigs)
          .where(eq(providerConfigs.kind, 'payments'))
          .for('update');
        const ready = cfg?.enabled && cfg.settings.environment === 'live' && cfg.secret_enc;
        if (live && !ready) return false;
        const [before] = await tx.select().from(autopayLive).for('update');
        await tx
          .update(autopayLive)
          .set({
            config_version: live && cfg ? cfg.version : null,
            updated_by: userId,
            updated_at: sql`now()`,
          })
          .where(eq(autopayLive.id, 1));
        await writeAudit(tx, {
          actorId: userId,
          action: 'autopay.live_changed',
          target: 'system:autopay',
          before: { live: before?.config_version != null },
          after: { live },
          details: { config_version: cfg?.version ?? null },
        });
        return true;
      });
      if (!saved) {
        return fail(c, 409, 'NO_LIVE_KEYS', 'Save the live keys under AI and connections first');
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/clinics/:id/autopay', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const id = UuidSchema.safeParse(c.req.param('id'));
      if (!id.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const { state, provider } = await connection(c);
      const account = accountOf(state, provider);
      const data = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [live] = await tx.select().from(autopayLive);
        const rows = await tx
          .select()
          .from(clinicAutopays)
          .where(eq(clinicAutopays.clinic_id, id.data))
          .orderBy(desc(clinicAutopays.created_at));
        const deal = (await currentDeals(tx, [id.data])).get(id.data);
        const owes = (await clinicAccounts(tx)).find((a) => a.clinic_id === id.data);
        const today = istToday();
        const amount = deal ? dealPeriodPaise(deal, today) : 0;
        // The price once a running discount is over, so that it needs no second approval.
        const full = deal ? Math.max(amount, dealPeriodPaise(deal, '9999-12-31')) : 0;
        const usesAccount = (a: Autopay) =>
          account?.provider === a.provider && account.live === a.live;
        const view = (a: Autopay | undefined) =>
          a && {
            id: a.id,
            ...termsOf(a),
            status: a.status,
            paused_by: a.paused_by,
            approved_at: a.approved_at,
            live: a.live,
            // Made with another account: only that account can charge it or end it.
            connected: usesAccount(a),
          };
        const waiting = rows.find(
          (a) => a.status === 'awaiting_approval' || a.status === 'approving',
        );
        // What keeps the clinic from seeing waiting terms: the rules of the database (0028).
        const offer = (a: Autopay) => {
          if (!usesAccount(a)) return 'other_account';
          const soonest = addDays(today, NOTICE_DAYS);
          if (a.status === 'awaiting_approval' && a.first_charge_on < soonest) return 'late';
          return a.live && state !== 'live' ? 'held' : 'offered';
        };
        return {
          current: view(rows.find((a) => a.status === 'active' || a.status === 'paused')) ?? null,
          waiting: waiting ? { ...view(waiting), offer: offer(waiting) } : null,
          keys_state: keysStateOf(live, await savedKeys(tx)),
          last_end:
            rows
              .filter((a) => a.status === 'ended' && a.end_reason !== 'replaced')
              .map((a) => ({ reason: a.end_reason, at: a.ended_at }))[0] ?? null,
          deal: deal
            ? {
                amount_paise: amount,
                max_paise: full,
                billing_period: deal.billing_period,
                first_charge_on: max(
                  owes?.next_due_on ?? null,
                  addDays(today, LEAD_DAYS),
                  await chargedUntil(tx, id.data),
                ),
              }
            : null,
          charges: await tx
            .select({
              id: clinicAutopayCharges.id,
              period_from: clinicAutopayCharges.period_from,
              period_to: clinicAutopayCharges.period_to,
              charge_on: clinicAutopayCharges.charge_on,
              amount_paise: clinicAutopayCharges.amount_paise,
              status: clinicAutopayCharges.status,
              reason: clinicAutopayCharges.reason,
            })
            .from(clinicAutopayCharges)
            .where(eq(clinicAutopayCharges.clinic_id, id.data))
            .orderBy(desc(clinicAutopayCharges.period_from))
            .limit(24),
          differences: await tx
            .select({
              id: clinicAutopayDifferences.id,
              kind: clinicAutopayDifferences.kind,
              ours_paise: clinicAutopayDifferences.ours_paise,
              theirs_paise: clinicAutopayDifferences.theirs_paise,
              found_at: clinicAutopayDifferences.found_at,
            })
            .from(clinicAutopayDifferences)
            .where(eq(clinicAutopayDifferences.clinic_id, id.data)),
        };
      });
      return c.json({ ok: true, connection: state, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // New terms. They wait for the clinic; what is in use stays in use until then.
  r.post('/api/admin/clinics/:id/autopay', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const id = UuidSchema.safeParse(c.req.param('id'));
      if (!id.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const { first_only, ...terms } = TermsSchema.parse(await c.req.json().catch(() => ({})));
      const db = needControlDb(c);
      const { state, provider } = await connection(c);
      const account = accountOf(state, provider);
      if (!account) {
        return fail(c, 409, 'NOT_CONNECTED', 'Connect a payment company for autopay first');
      }
      const result = await withUser(db, { userId }, async (tx) => {
        if (!(await lockClinic(tx, id.data))) return { problem: 'not_found' as const };
        if (first_only) {
          const [open] = await tx
            .select()
            .from(clinicAutopays)
            .where(and(eq(clinicAutopays.clinic_id, id.data), ne(clinicAutopays.status, 'ended')))
            .orderBy(desc(clinicAutopays.created_at));
          // The second of two clicks finds the terms of the first one.
          if (open) return sameTerms(open, terms) ? { refs: [] } : { problem: 'has_one' as const };
        }
        const earliest = max(addDays(istToday(), LEAD_DAYS), await chargedUntil(tx, id.data));
        if (terms.first_charge_on < earliest) return { problem: 'too_early' as const, earliest };
        const old = await tx
          .select()
          .from(clinicAutopays)
          .where(
            and(
              eq(clinicAutopays.clinic_id, id.data),
              inArray(clinicAutopays.status, ['awaiting_approval', 'approving']),
            ),
          )
          .for('update');
        for (const a of old) {
          await tx
            .update(clinicAutopays)
            .set({ status: 'ended', end_reason: 'replaced', ended_at: sql`now()` })
            .where(eq(clinicAutopays.id, a.id));
        }
        const [made] = await tx
          .insert(clinicAutopays)
          .values({
            ...terms,
            clinic_id: id.data,
            ...account,
            created_by: userId,
          })
          .returning();
        if (!made) throw new Error('autopay insert returned no row');
        await writeAudit(tx, {
          actorId: userId,
          action: 'autopay.created',
          target: `clinic:${id.data}`,
          before: old[0] ? termsOf(old[0]) : null,
          after: termsOf(made),
          details: { autopay_id: made.id },
        });
        return { refs: old.map((a) => a.mandate_ref) };
      });
      if (result.problem === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      if (result.problem === 'has_one') {
        return fail(c, 409, 'NOT_POSSIBLE', 'Autopay has changed. Load the page again.');
      }
      if (result.problem === 'too_early') {
        return c.json(
          {
            ok: false,
            code: 'TOO_EARLY',
            error: `The first charge can be on ${result.earliest} or later`,
            earliest: result.earliest,
          },
          409,
        );
      }
      for (const ref of result.refs) await syncNow(db, provider, ref);
      return c.json({ ok: true }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Another amount, up to the highest one the clinic approved.
  r.put('/api/admin/clinics/:id/autopay/:autopayId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const id = UuidSchema.safeParse(c.req.param('id'));
      const autopayId = UuidSchema.safeParse(c.req.param('autopayId'));
      if (!id.success || !autopayId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      const { amount_paise } = z
        .strictObject({ amount_paise: Paise })
        .parse(await c.req.json().catch(() => ({})));
      const problem = await withUser(needControlDb(c), { userId }, async (tx) => {
        const a = await find(tx, id.data, autopayId.data);
        if (!a || (a.status !== 'active' && a.status !== 'paused')) return 'not_found' as const;
        if (amount_paise > a.max_paise) return 'needs_approval' as const;
        await tx.update(clinicAutopays).set({ amount_paise }).where(eq(clinicAutopays.id, a.id));
        await writeAudit(tx, {
          actorId: userId,
          action: 'autopay.changed',
          target: `clinic:${id.data}`,
          before: { amount_paise: a.amount_paise },
          after: { amount_paise },
          details: { autopay_id: a.id },
        });
        return null;
      });
      if (problem === 'not_found') return fail(c, 404, 'NOT_FOUND', 'No approved autopay found');
      if (problem === 'needs_approval') {
        return fail(c, 409, 'NEEDS_APPROVAL', 'More than the clinic approved: propose new terms');
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/autopay/:autopayId/status', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const id = UuidSchema.safeParse(c.req.param('id'));
      const autopayId = UuidSchema.safeParse(c.req.param('autopayId'));
      if (!id.success || !autopayId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      const { action } = ActionSchema.parse(await c.req.json().catch(() => ({})));
      const db = needControlDb(c);
      const done = await withUser(db, { userId }, async (tx) => {
        const a = await find(tx, id.data, autopayId.data);
        if (!a) return null;
        const allowed =
          action === 'pause'
            ? a.status === 'active'
            : action === 'resume'
              ? a.status === 'paused' && a.paused_by === 'admin'
              : a.status !== 'ended';
        if (!allowed) return null;
        const next = {
          pause: { status: 'paused', paused_by: 'admin' },
          resume: { status: 'active', paused_by: null },
          cancel: { status: 'ended', paused_by: null, end_reason: 'admin', ended_at: sql`now()` },
        } as const;
        await tx.update(clinicAutopays).set(next[action]).where(eq(clinicAutopays.id, a.id));
        await writeAudit(tx, {
          actorId: userId,
          action: {
            pause: 'autopay.paused',
            resume: 'autopay.resumed',
            cancel: 'autopay.cancelled',
          }[action],
          target: `clinic:${id.data}`,
          before: { status: a.status },
          after: { status: next[action].status },
          details: { autopay_id: a.id },
        });
        return a;
      });
      if (!done) return fail(c, 409, 'NOT_POSSIBLE', 'Autopay has changed. Load the page again.');
      const { provider } = await connection(c);
      // false: saved here, but the payment company has not confirmed yet. The job keeps trying.
      const confirmed = await syncNow(db, provider, done.mandate_ref);
      return c.json({ ok: true, confirmed });
    } catch (err) {
      return handleError(c, err);
    }
  });
}

async function find(tx: Tx, clinicId: string, autopayId: string): Promise<Autopay | undefined> {
  // The clinic first, then its autopay: the same order as when terms are added.
  await lockClinic(tx, clinicId);
  const [a] = await tx
    .select()
    .from(clinicAutopays)
    .where(and(eq(clinicAutopays.id, autopayId), eq(clinicAutopays.clinic_id, clinicId)))
    .for('update');
  return a;
}
