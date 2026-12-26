// One clinic: its own deal (price, features, limits; T-094) and its subscription status.
import { withUser, type Tx } from '@clinic-os/db/client';
import { dealMonthlyPaise, istToday, type ClinicDeal } from '@clinic-os/db/deals';
import {
  clinicDealNotes,
  clinicDeals,
  clinicDockOverrides,
  clinicMemberships,
  clinics,
  clinicSubscriptions,
  DEAL_BILLING_PERIODS,
  DEAL_GST,
  docks,
  planDocks,
  plans,
  users,
} from '@clinic-os/db/schema';
import { brand, featureRefusal, isBuiltInFeature, isSwitchableFeature } from '@clinic-os/schemas';
import {
  assertSuperAdmin,
  evaluateClinicAccess,
  istDayOf,
  istEndOfDayAfterDays,
} from '@clinic-os/station/auth';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { serverDocks } from '../docks.gen';
import { inviteMailer, plainName } from '../invite-email';
import { writeAudit } from './audit';
import { BILLING_PAIR, ONBOARD_REASON } from './billing-pair';
import { resolveClinicEnabledDocks } from './enabled-docks';
import { switchSender } from './push-switches';
import {
  DockIdSchema,
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
} from './shared';

const UpdateSubscriptionSchema = z
  .strictObject({
    status: z.enum(['trialing', 'active', 'past_due', 'paused', 'cancelled']),
    ends_at: z.string().datetime().nullable().optional(),
    grace_days: z.number().int().min(1).max(90).optional(),
    notice_note: z.string().trim().max(240).nullable().optional(),
    send_notice: z.boolean().optional(),
  })
  .refine((d) => !(d.grace_days !== undefined && d.ends_at !== undefined), {
    path: ['grace_days'],
    message: 'Send either grace_days or ends_at, not both',
  });

type NoticeMailResult = 'sent' | 'failed' | 'not_set_up' | 'not_requested';

function subscriptionNoticeMail(params: {
  to: string;
  ownerName: string;
  clinicName: string;
  status: 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled';
  endsAt: string | null;
  note: string | null;
  signInAt: string;
}): { to: string; subject: string; text: string } {
  const clinic = plainName(params.clinicName);
  const name = plainName(params.ownerName || 'Clinic owner');
  const noteLine = params.note
    ? `\nNote from ${brand.productName}: ${plainName(params.note)}\n`
    : '';
  const endsOn = params.endsAt ? istDayOf(params.endsAt) : null;

  if (params.status === 'paused') {
    return {
      to: params.to,
      subject: `Access paused for ${clinic}`,
      text:
        `Hello ${name},\n\n` +
        `Access to ${brand.productName} for ${clinic} has been paused.\n` +
        `${noteLine}\n` +
        `You can still sign in as the clinic owner to download your clinic's records at ${params.signInAt}.\n\n` +
        `Please reply to this email or contact ${brand.productName} support to resume access.`,
    };
  }
  if (params.status === 'cancelled') {
    return {
      to: params.to,
      subject: endsOn ? `Access for ${clinic} ends on ${endsOn}` : `Access ended for ${clinic}`,
      text:
        `Hello ${name},\n\n` +
        (endsOn
          ? `Access to ${brand.productName} for ${clinic} will stop at the end of ${endsOn} (IST).\n`
          : `Access to ${brand.productName} for ${clinic} has been cancelled.\n`) +
        `${noteLine}\n` +
        `You can still sign in as the clinic owner to download your clinic's records at ${params.signInAt}.\n\n` +
        `Contact ${brand.productName} support if you need help.`,
    };
  }
  if (params.status === 'past_due') {
    return {
      to: params.to,
      subject: endsOn
        ? `Payment due notice for ${clinic} (access stops after ${endsOn})`
        : `Payment due notice for ${clinic}`,
      text:
        `Hello ${name},\n\n` +
        (endsOn
          ? `Payment for ${clinic} is due. Access to ${brand.productName} will continue normally until the end of ${endsOn} (IST), after which access will stop automatically until payment is settled.\n`
          : `Payment for ${clinic} is due. Please contact ${brand.productName} support to settle your balance.\n`) +
        `${noteLine}\n` +
        `Owner data export remains available at ${params.signInAt}.`,
    };
  }
  return {
    to: params.to,
    subject: `Access resumed for ${clinic}`,
    text:
      `Hello ${name},\n\n` +
      `Access to ${brand.productName} for ${clinic} is active again.\n\n` +
      `Sign in at ${params.signInAt}.`,
  };
}

const Paise = z.number().int().min(0).max(1_000_000_000);
const Day = z.iso.date();

/** Strict on purpose: a safety check or the scribe gate has no field here, so it is refused. */
const SaveDealSchema = z
  .strictObject({
    /** The newest version the admin was looking at (0 = none), so two admins cannot overwrite each other. */
    based_on_version: z.number().int().min(0),
    /** The day it starts, in India. null = now. */
    effective_on: Day.nullable(),
    template_plan_id: z.uuid().nullable(),
    name: z.string().trim().min(1).max(80),
    billing_period: z.enum(DEAL_BILLING_PERIODS),
    amount_paise: Paise,
    gst: z.enum(DEAL_GST),
    setup_fee_paise: Paise,
    discount_paise: Paise,
    discount_ends_on: Day.nullable(),
    features: z.record(
      DockIdSchema,
      z.strictObject({
        addon_price_paise: Paise.nullable(),
        limits: z.record(z.string().min(1).max(64), z.number().int().min(0).nullable()),
      }),
    ),
    trial_ends_on: Day.nullable(),
    starts_on: Day,
    renews_on: Day.nullable(),
    notes: z.string().trim().max(4000).nullable(),
  })
  .refine((d) => d.discount_paise <= d.amount_paise, { path: ['discount_paise'] })
  .refine((d) => d.discount_paise > 0 === (d.discount_ends_on !== null), {
    path: ['discount_ends_on'],
  })
  .refine((d) => d.renews_on === null || d.renews_on >= d.starts_on, { path: ['renews_on'] })
  .refine((d) => d.effective_on === null || d.effective_on > istToday(), {
    path: ['effective_on'],
  });

/** The start of a day in India. */
const istMidnight = (day: string) => new Date(`${day}T00:00:00+05:30`).toISOString();

/** What History keeps of a deal. Private notes are free text, so only that they exist is kept. */
function auditValues(deal: ClinicDeal, notes: string | null) {
  const elsewhere = ['id', 'clinic_id', 'created_by', 'created_at'];
  const terms = Object.entries(deal).filter(([key]) => !elsewhere.includes(key));
  return { ...Object.fromEntries(terms), has_notes: notes !== null };
}

/** All versions, newest first. */
async function dealVersions(tx: Tx, clinicId: string) {
  const rows = await tx
    .select({ deal: clinicDeals, notes: clinicDealNotes.notes })
    .from(clinicDeals)
    .leftJoin(clinicDealNotes, eq(clinicDealNotes.deal_id, clinicDeals.id))
    .where(eq(clinicDeals.clinic_id, clinicId))
    .orderBy(desc(clinicDeals.version));
  return rows;
}

export function registerClinicSubscriptionRoutes(r: AdminRouter, deps: AdminDeps): void {
  const { emit } = deps;
  r.get('/api/admin/clinics/:id/deals', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);

      const data = await withUser(control, { userId }, async (tx) => {
        const versions = await dealVersions(tx, clinicId.data);
        const planRows = await tx
          .select()
          .from(plans)
          .where(eq(plans.active, true))
          .orderBy(asc(plans.monthly_price_paise), asc(plans.name));
        const planDockRows = await tx.select().from(planDocks);
        const dockRows = await tx.select().from(docks).orderBy(asc(docks.name));
        const metersOf = new Map(serverDocks.map((d) => [d.manifest.id, d.manifest.meters]));

        const now = Date.now();
        const started = (d: ClinicDeal) => new Date(d.effective_from).getTime() <= now;
        const current = versions.find((v) => started(v.deal))?.deal.version ?? 0;
        // The newest version wins from the day it starts, so it replaces older ones still waiting.
        const replaced = (d: ClinicDeal) =>
          versions.some(
            (v) =>
              v.deal.version > d.version &&
              new Date(v.deal.effective_from) <= new Date(d.effective_from),
          );
        return {
          versions: versions.map(({ deal, notes }) => ({
            ...deal,
            monthly_price_paise: dealMonthlyPaise(deal),
            notes,
            state:
              deal.version === current
                ? 'current'
                : replaced(deal)
                  ? 'replaced'
                  : started(deal)
                    ? 'past'
                    : 'planned',
          })),
          features: dockRows
            .filter((d) => !isBuiltInFeature(d.id))
            .map((d) => ({
              id: d.id,
              name: d.name,
              meters: (metersOf.get(d.id) ?? []).map((m) => ({ key: m.key, label: m.label })),
            })),
          templates: planRows.map((p) => ({
            id: p.id,
            name: p.name,
            monthly_price_paise: p.monthly_price_paise,
            features: Object.fromEntries(
              planDockRows
                .filter((pd) => pd.plan_id === p.id && isSwitchableFeature(pd.dock_id))
                .map((pd) => [pd.dock_id, { addon_price_paise: null, limits: pd.meter_limits }]),
            ),
          })),
        };
      });
      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/deals', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = SaveDealSchema.parse(raw);

      const send = await switchSender(c, deps, clinicId.data);

      const saved = await withUser(control, { userId }, async (tx) => {
        // The lock makes two saves for one clinic wait for each other.
        const [clinic] = await tx
          .select({ id: clinics.id })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data))
          .for('update');
        if (!clinic) return { error: 'not_found' as const };

        const versions = await dealVersions(tx, clinicId.data);
        const newest = versions[0]?.deal.version ?? 0;
        if (newest !== input.based_on_version) return { error: 'changed' as const };

        const known = new Set((await tx.select({ id: docks.id }).from(docks)).map((d) => d.id));
        if (Object.keys(input.features).some((id) => !known.has(id))) {
          return { error: 'unknown_feature' as const };
        }

        // A feature that is no longer offered may stay as the last deal had it, never be added or
        // newly priced.
        for (const [id, feature] of Object.entries(input.features)) {
          const refused = featureRefusal(id);
          if (!refused) continue;
          const saved = versions[0]?.deal.features[id];
          const sameTerms =
            saved !== undefined &&
            (feature.addon_price_paise === null ||
              feature.addon_price_paise === saved.addon_price_paise);
          if (!sameTerms) return { error: 'refused' as const, refused };
        }

        const notes = input.notes || null;
        const [deal] = await tx
          .insert(clinicDeals)
          .values({
            clinic_id: clinicId.data,
            version: newest + 1,
            ...(input.effective_on ? { effective_from: istMidnight(input.effective_on) } : {}),
            template_plan_id: input.template_plan_id,
            name: input.name,
            billing_period: input.billing_period,
            amount_paise: input.amount_paise,
            gst: input.gst,
            setup_fee_paise: input.setup_fee_paise,
            discount_paise: input.discount_paise,
            discount_ends_on: input.discount_ends_on,
            features: input.features,
            trial_ends_on: input.trial_ends_on,
            starts_on: input.starts_on,
            renews_on: input.renews_on,
            created_by: userId,
          })
          .returning();
        if (!deal) throw new Error('deal insert returned no row');
        if (notes) await tx.insert(clinicDealNotes).values({ deal_id: deal.id, notes });

        // A clinic that was added without a plan has nothing to switch on or off yet.
        const [sub] = await tx
          .select({ id: clinicSubscriptions.id })
          .from(clinicSubscriptions)
          .where(eq(clinicSubscriptions.clinic_id, clinicId.data))
          .limit(1);
        if (!sub) {
          await tx
            .insert(clinicSubscriptions)
            .values({ clinic_id: clinicId.data, status: 'active' });
        }

        // The deal now says which billing feature this clinic has: what was ticked when the clinic
        // was added ends on the deal's first day (T-143).
        if (BILLING_PAIR.some((id) => id in input.features)) {
          const standIn = and(
            eq(clinicDockOverrides.clinic_id, clinicId.data),
            inArray(clinicDockOverrides.dock_id, [...BILLING_PAIR]),
            eq(clinicDockOverrides.reason, ONBOARD_REASON),
          );
          if (input.effective_on) {
            await tx
              .update(clinicDockOverrides)
              .set({ expires_at: deal.effective_from })
              .where(standIn);
          } else {
            await tx.delete(clinicDockOverrides).where(standIn);
          }
        }

        // The old value is the version this one replaces: the one in force on its first day.
        const before = versions.find(
          (v) => new Date(v.deal.effective_from) <= new Date(deal.effective_from),
        );
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.deal_saved',
          target: `clinic:${clinicId.data}`,
          before: before ? auditValues(before.deal, before.notes) : null,
          after: auditValues(deal, notes),
          details: { deal_id: deal.id },
        });
        await send(tx);
        return { deal, enabledDocks: await resolveClinicEnabledDocks(tx, clinicId.data) };
      });

      if ('error' in saved) {
        if (saved.error === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
        if (saved.error === 'changed') {
          return fail(
            c,
            409,
            'DEAL_CHANGED',
            'Someone else changed this deal. Open the clinic again and repeat your change.',
          );
        }
        if (saved.error === 'refused') {
          return fail(c, 409, saved.refused.code, saved.refused.message);
        }
        return fail(c, 400, 'VALIDATION_ERROR', 'Unknown feature in the deal');
      }

      await emit(c, clinicId.data, {
        type: 'docks.updated',
        payload: { clinic_id: clinicId.data, enabled_docks: saved.enabledDocks },
      });
      return c.json(
        { ok: true, version: saved.deal.version, enabled_docks: saved.enabledDocks },
        201,
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/clinics/:id/subscription', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateSubscriptionSchema.parse(raw);

      const send = await switchSender(c, deps, clinicId.data);
      const mailer = input.send_notice ? await inviteMailer(c, 'admin') : null;
      const now = new Date();
      const resuming = input.status === 'active' || input.status === 'trialing';

      const result = await withUser(control, { userId }, async (tx) => {
        const [existing] = await tx
          .select({
            id: clinicSubscriptions.id,
            status: clinicSubscriptions.status,
            starts_at: clinicSubscriptions.starts_at,
            ends_at: clinicSubscriptions.ends_at,
            notice_sent_at: clinicSubscriptions.notice_sent_at,
            notice_note: clinicSubscriptions.notice_note,
          })
          .from(clinicSubscriptions)
          .where(eq(clinicSubscriptions.clinic_id, clinicId.data))
          .orderBy(desc(clinicSubscriptions.created_at), desc(clinicSubscriptions.id))
          .limit(1)
          .for('update');

        const [clinicRow] = await tx
          .select({ name: clinics.name })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data))
          .limit(1);
        if (!clinicRow) return null;

        const endsAt =
          input.grace_days !== undefined
            ? istEndOfDayAfterDays(input.grace_days, now)
            : input.ends_at !== undefined
              ? input.ends_at
              : null;
        const noticeNote = resuming
          ? null
          : input.notice_note !== undefined
            ? input.notice_note || null
            : (existing?.notice_note ?? null);
        const noticeSentAt = resuming
          ? null
          : input.send_notice || input.grace_days !== undefined
            ? now.toISOString()
            : (existing?.notice_sent_at ?? null);

        // clinic_subscriptions CHECK (ends_at IS NULL OR ends_at > starts_at)
        const baseStartsAt = existing?.starts_at ?? now.toISOString();
        const clampedStartsAt =
          endsAt && Date.parse(baseStartsAt) >= Date.parse(endsAt)
            ? new Date(Date.parse(endsAt) - 1000).toISOString()
            : baseStartsAt;

        const after = {
          status: input.status,
          starts_at: clampedStartsAt,
          ends_at: endsAt,
          notice_sent_at: noticeSentAt,
          notice_note: noticeNote,
        };
        if (existing) {
          await tx
            .update(clinicSubscriptions)
            .set(after)
            .where(eq(clinicSubscriptions.id, existing.id));
        } else {
          await tx.insert(clinicSubscriptions).values({ clinic_id: clinicId.data, ...after });
        }

        const owners = input.send_notice
          ? await tx
              .select({ email: users.email, full_name: users.full_name })
              .from(clinicMemberships)
              .innerJoin(users, eq(users.id, clinicMemberships.user_id))
              .where(
                and(
                  eq(clinicMemberships.clinic_id, clinicId.data),
                  eq(clinicMemberships.role, 'owner'),
                  eq(clinicMemberships.active, true),
                ),
              )
          : [];

        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.subscription_updated',
          target: `clinic:${clinicId.data}`,
          before: existing
            ? {
                status: existing.status,
                ends_at: existing.ends_at,
                notice_sent_at: existing.notice_sent_at,
                notice_note: existing.notice_note,
              }
            : null,
          after: {
            status: after.status,
            ends_at: after.ends_at,
            notice_sent_at: after.notice_sent_at,
            has_notice_note: after.notice_note !== null,
            ...(input.grace_days !== undefined ? { grace_days: input.grace_days } : {}),
            ...(input.send_notice ? { send_notice: true } : {}),
          },
        });
        await send(tx);
        return {
          clinicName: clinicRow.name,
          owners,
          enabledDocks: await resolveClinicEnabledDocks(tx, clinicId.data),
          subscription: {
            status: after.status,
            ends_at: after.ends_at,
            notice_sent_at: after.notice_sent_at,
            notice_note: after.notice_note,
            access: evaluateClinicAccess(after, now),
          },
        };
      });

      if (!result) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');

      let mail: NoticeMailResult = 'not_requested';
      if (input.send_notice) {
        if (!mailer) {
          mail = 'not_set_up';
        } else if (result.owners.length === 0) {
          mail = 'failed';
        } else {
          let sentCount = 0;
          for (const owner of result.owners) {
            try {
              await mailer.provider.sendPlain(
                subscriptionNoticeMail({
                  to: owner.email,
                  ownerName: owner.full_name,
                  clinicName: result.clinicName,
                  status: result.subscription.status,
                  endsAt: result.subscription.ends_at,
                  note: result.subscription.notice_note,
                  signInAt: mailer.signInAt,
                }),
              );
              sentCount += 1;
            } catch {
              // Report failed mail without undoing the saved subscription change.
            }
          }
          mail = sentCount === result.owners.length ? 'sent' : 'failed';
        }
      }

      await emit(c, clinicId.data, {
        type: 'docks.updated',
        payload: { clinic_id: clinicId.data, enabled_docks: result.enabledDocks },
      });

      return c.json({
        ok: true,
        enabled_docks: result.enabledDocks,
        subscription: result.subscription,
        mail,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
