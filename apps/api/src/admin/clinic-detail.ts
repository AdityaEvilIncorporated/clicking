// One clinic: the full record behind the clinic detail page (Stitch B3).
import { withUser } from '@clinic-os/db/client';
import { currentDeals, dealMonthlyPaise } from '@clinic-os/db/deals';
import {
  clinicDockOverrides,
  clinicInvites,
  clinicMemberships,
  clinics,
  clinicScribeSettings,
  clinicSubscriptions,
  dockRequests,
  docks,
  plans,
  scribeEvalRuns,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { isBuiltInFeature } from '@clinic-os/schemas';
import { assertAdmin, assertSuperAdmin, evaluateClinicAccess } from '@clinic-os/station/auth';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { inviteMailer, startInviteEmail, type InviteEmail } from '../invite-email';
import { ChangeRoleSchema, InviteStaffSchema, staffRefusal } from '../settings-routes';
import { writeAudit } from './audit';
import { readClinicChecks } from './clinic-checks';
import { deliverFromAdmin } from './invite-email';
import { evalRunSummary, scribeTestAllowed } from './eval-summary';
import {
  currentPeriodStart,
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminRouter,
  type C,
} from './shared';

/** The clinic's own phone is not here: it lives with the clinic's records (Settings). */
const EditClinicSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(80).nullable(),
  address: z.string().trim().min(1).max(240).nullable(),
  slug: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
});

/** A refusal from the database's staff rules, in words; anything else goes to handleError. */
function staffError(c: C, err: unknown): Response {
  const refusal = staffRefusal(err);
  // The other rules need the clinic's own owner to act.
  if (refusal?.[1] === 'LAST_OWNER') return fail(c, 409, refusal[1], refusal[2]);
  if (refusal?.[1] === 'ADD_DOCTOR_OFF') {
    return fail(
      c,
      409,
      refusal[1],
      '“Multiple doctors” is off for this clinic, and it has a doctor. Switch it on first.',
    );
  }
  return handleError(c, err);
}

export function registerClinicDetailRoutes(r: AdminRouter): void {
  r.get('/api/admin/clinics/:id', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'clinics.view');
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const detail = await withUser(control, { userId }, async (tx) => {
        const [clinic] = await tx
          .select({
            id: clinics.id,
            name: clinics.name,
            slug: clinics.slug,
            city: clinics.city,
            state: clinics.state,
            address: clinics.address,
            timezone: clinics.timezone,
            data_region: clinics.data_region,
            created_at: clinics.created_at,
          })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data));
        if (!clinic) return null;

        const [
          allDocks,
          allPlans,
          subRows,
          overrideRows,
          meterRows,
          memberRows,
          reqRows,
          scribeRows,
          evalRows,
          deals,
        ] = await Promise.all([
          tx.select().from(docks).orderBy(docks.tier, docks.id),
          tx.select().from(plans).orderBy(plans.monthly_price_paise),
          tx
            .select()
            .from(clinicSubscriptions)
            .where(eq(clinicSubscriptions.clinic_id, clinicId.data))
            .orderBy(desc(clinicSubscriptions.created_at), desc(clinicSubscriptions.id))
            .limit(1),
          tx
            .select()
            .from(clinicDockOverrides)
            .where(eq(clinicDockOverrides.clinic_id, clinicId.data)),
          tx
            .select()
            .from(usageMeters)
            .where(
              and(
                eq(usageMeters.clinic_id, clinicId.data),
                eq(usageMeters.period_start, periodStart),
              ),
            ),
          tx
            .select({
              id: clinicMemberships.id,
              user_id: clinicMemberships.user_id,
              role: clinicMemberships.role,
              active: clinicMemberships.active,
              created_at: clinicMemberships.created_at,
              full_name: users.full_name,
              email: users.email,
            })
            .from(clinicMemberships)
            .innerJoin(users, eq(users.id, clinicMemberships.user_id))
            .where(eq(clinicMemberships.clinic_id, clinicId.data)),
          tx
            .select()
            .from(dockRequests)
            .where(eq(dockRequests.clinic_id, clinicId.data))
            .orderBy(desc(dockRequests.created_at)),
          tx
            .select()
            .from(clinicScribeSettings)
            .where(eq(clinicScribeSettings.clinic_id, clinicId.data))
            .limit(1),
          tx
            .select()
            .from(scribeEvalRuns)
            .where(eq(scribeEvalRuns.clinic_id, clinicId.data))
            .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
            .limit(5),
          currentDeals(tx, [clinicId.data]),
        ]);
        const invites = await tx
          .select({
            id: clinicInvites.id,
            email: clinicInvites.email,
            full_name: clinicInvites.full_name,
            role: clinicInvites.role,
            status: clinicInvites.status,
            created_at: clinicInvites.created_at,
            emailed_at: clinicInvites.emailed_at,
          })
          .from(clinicInvites)
          .where(eq(clinicInvites.clinic_id, clinicId.data))
          .orderBy(desc(clinicInvites.created_at));

        const sub = subRows[0] ?? null;
        const deal = deals.get(clinicId.data) ?? null;
        const overrideByDock = new Map(overrideRows.map((o) => [o.dock_id, o]));
        const metersByDock = new Map<string, { meter_key: string; used: number }[]>();
        for (const m of meterRows) {
          const list = metersByDock.get(m.dock_id) ?? [];
          list.push({ meter_key: m.meter_key, used: m.used });
          metersByDock.set(m.dock_id, list);
        }

        const now = new Date();
        const subStopped = sub ? evaluateClinicAccess(sub, now).kind === 'blocked' : false;
        const subLive = Boolean(
          sub &&
          (sub.status === 'active' ||
            sub.status === 'trialing' ||
            (sub.status === 'past_due' && sub.ends_at !== null && new Date(sub.ends_at) > now)),
        );
        const switchboard = allDocks
          .filter((d) => !isBuiltInFeature(d.id))
          .map((d) => {
            const ov = overrideByDock.get(d.id);
            const ovActive = ov && (!ov.expires_at || new Date(ov.expires_at) > now);
            const feature = deal?.features[d.id];
            const inPlan = Boolean(subLive && feature);
            const enabled = subStopped ? false : ovActive ? ov.enabled : inPlan;
            const source = subStopped ? 'off' : ovActive ? ov.source : inPlan ? 'plan' : 'off';
            const limits = feature?.limits ?? {};
            const usedList = metersByDock.get(d.id) ?? [];
            const primaryUsage = usedList[0] ?? null;
            const primaryLimit = primaryUsage ? (limits[primaryUsage.meter_key] ?? null) : null;

            return {
              id: d.id,
              name: d.name,
              tier: d.tier,
              description: d.description,
              enabled,
              source,
              expires_at: ovActive ? ov.expires_at : null,
              reason: ovActive ? ov.reason : null,
              meter_used: primaryUsage?.used ?? 0,
              meter_limit: primaryLimit,
            };
          });

        const testAllowed = await scribeTestAllowed(tx);
        const recentEvals = evalRows.map((run) => evalRunSummary(run, testAllowed));
        const scribeSetting = scribeRows[0] ?? null;

        return {
          clinic,
          subscription: sub,
          deal: deal && { ...deal, monthly_price_paise: dealMonthlyPaise(deal) },
          plans: allPlans,
          docks: switchboard,
          members: memberRows,
          invites,
          requests: reqRows,
          checks: await readClinicChecks(tx, clinicId.data),
          scribe: {
            live: scribeSetting?.live ?? false,
            eval_run_id: scribeSetting?.eval_run_id ?? null,
            changed_at: scribeSetting?.changed_at ?? null,
            latest_eval: recentEvals[0] ?? null,
            recent_evals: recentEvals,
          },
        };
      });

      if (!detail) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true, ...detail });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.patch('/api/admin/clinics/:id', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const input = EditClinicSchema.parse(await c.req.json().catch(() => ({})));

      const found = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [before] = await tx
          .select({
            name: clinics.name,
            city: clinics.city,
            address: clinics.address,
            slug: clinics.slug,
          })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data));
        if (!before) return false;
        await tx.update(clinics).set(input).where(eq(clinics.id, clinicId.data));
        // The address is free text, so History only says that it changed.
        const addressChanged = before.address !== input.address;
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.updated',
          target: `clinic:${clinicId.data}`,
          before: { name: before.name, city: before.city, web_address: before.slug },
          after: {
            name: input.name,
            city: input.city,
            web_address: input.slug,
            ...(addressChanged ? { address: 'changed' } : {}),
          },
        });
        return true;
      });
      if (!found) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/staff', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const input = InviteStaffSchema.parse(await c.req.json().catch(() => ({})));

      const control = needControlDb(c);
      const mailer = await inviteMailer(c, 'admin');

      const { outcome, to, email } = await withUser(control, { userId }, async (tx) => {
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, input.email))
          .limit(1);
        const profile = input.doctor_profile;
        let inviteId: string | null = null;
        if (user) {
          await tx.execute(sql`SELECT app.name_new_user(${user.id}::uuid, ${input.full_name})`);
          await tx
            .insert(clinicMemberships)
            .values({
              clinic_id: clinicId.data,
              user_id: user.id,
              role: input.role,
              doctor_profile: profile,
              active: true,
            })
            .onConflictDoUpdate({
              target: [clinicMemberships.clinic_id, clinicMemberships.user_id],
              set: { role: input.role, doctor_profile: profile, active: true },
            });
          await tx
            .update(clinicInvites)
            .set({ status: 'accepted', accepted_at: sql`now()` })
            .where(
              and(
                eq(clinicInvites.clinic_id, clinicId.data),
                eq(clinicInvites.email, input.email),
                eq(clinicInvites.status, 'pending'),
              ),
            );
        } else {
          const invite = {
            full_name: input.full_name,
            role: input.role,
            doctor_profile: profile,
            invited_by: userId,
          };
          const [saved] = await tx
            .insert(clinicInvites)
            .values({ clinic_id: clinicId.data, email: input.email, ...invite })
            .onConflictDoUpdate({
              target: [clinicInvites.clinic_id, clinicInvites.email],
              targetWhere: sql`status = 'pending'`,
              set: invite,
            })
            .returning({ id: clinicInvites.id });
          inviteId = saved?.id ?? null;
        }
        const to = { invite_id: inviteId, member_user_id: user?.id ?? null };
        const email = await startInviteEmail(tx, mailer, clinicId.data, to);
        const result = user ? 'member' : 'invited';
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.staff_invited',
          target: `clinic:${clinicId.data}`,
          before: null,
          after: { role: input.role, outcome: result, mail: email.state },
        });
        return { outcome: result, to, email };
      });
      const mail = await deliverFromAdmin(control, userId, clinicId.data, email, to.invite_id);
      return c.json({ ok: true, outcome, mail }, 201);
    } catch (err) {
      return staffError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/invites/:inviteId/send', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const inviteId = UuidSchema.safeParse(c.req.param('inviteId'));
      if (!clinicId.success || !inviteId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      }
      const control = needControlDb(c);
      const mailer = await inviteMailer(c, 'admin');
      const email = await withUser(control, { userId }, async (tx): Promise<InviteEmail> => {
        const started = await startInviteEmail(tx, mailer, clinicId.data, {
          invite_id: inviteId.data,
          member_user_id: null,
        });
        if (started.state === 'sending') {
          await writeAudit(tx, {
            actorId: userId,
            action: 'clinic.staff_invite_emailed',
            target: `clinic:${clinicId.data}`,
            before: null,
            after: { role: started.role },
          });
        }
        return started;
      });
      if (email.state === 'not_found') {
        return fail(c, 404, 'NOT_FOUND', 'This invitation is not waiting any more');
      }
      const mail = await deliverFromAdmin(control, userId, clinicId.data, email, inviteId.data);
      return c.json({ ok: true, mail });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.delete('/api/admin/clinics/:id/invites/:inviteId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const inviteId = UuidSchema.safeParse(c.req.param('inviteId'));
      if (!clinicId.success || !inviteId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      }
      const revoked = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [row] = await tx
          .update(clinicInvites)
          .set({ status: 'revoked' })
          .where(
            and(
              eq(clinicInvites.id, inviteId.data),
              eq(clinicInvites.clinic_id, clinicId.data),
              eq(clinicInvites.status, 'pending'),
            ),
          )
          .returning({ role: clinicInvites.role });
        if (!row) return false;
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.staff_invite_revoked',
          target: `clinic:${clinicId.data}`,
          before: { role: row.role },
          after: null,
        });
        return true;
      });
      if (!revoked) return fail(c, 404, 'NOT_FOUND', 'Pending invite not found');
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.patch('/api/admin/clinics/:id/staff/:memberId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const memberId = UuidSchema.safeParse(c.req.param('memberId'));
      if (!clinicId.success || !memberId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      }
      const input = ChangeRoleSchema.parse(await c.req.json().catch(() => ({})));
      const found = await changeMember(
        needControlDb(c),
        userId,
        clinicId.data,
        memberId.data,
        input,
      );
      if (!found) return fail(c, 404, 'NOT_FOUND', 'Staff member not found');
      return c.json({ ok: true });
    } catch (err) {
      return staffError(c, err);
    }
  });

  r.delete('/api/admin/clinics/:id/staff/:memberId', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const memberId = UuidSchema.safeParse(c.req.param('memberId'));
      if (!clinicId.success || !memberId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid id');
      }
      const found = await changeMember(
        needControlDb(c),
        userId,
        clinicId.data,
        memberId.data,
        null,
      );
      if (!found) return fail(c, 404, 'NOT_FOUND', 'Staff member not found');
      return c.json({ ok: true });
    } catch (err) {
      return staffError(c, err);
    }
  });
}

/**
 * Changes a role, or removes (null). The row stays, inactive, so past prescriptions still find
 * the doctor's name. The database refuses to leave a clinic without an owner (control 0013).
 */
async function changeMember(
  db: ReturnType<typeof needControlDb>,
  userId: string,
  clinicId: string,
  membershipId: string,
  change: z.infer<typeof ChangeRoleSchema> | null,
): Promise<boolean> {
  return withUser(db, { userId }, async (tx) => {
    const mine = and(
      eq(clinicMemberships.id, membershipId),
      eq(clinicMemberships.clinic_id, clinicId),
      eq(clinicMemberships.active, true),
    );
    const [member] = await tx
      .select({ role: clinicMemberships.role, user_id: clinicMemberships.user_id })
      .from(clinicMemberships)
      .where(mine)
      .for('update');
    if (!member) return false;
    if (change && change.role === member.role) return true;
    await tx
      .update(clinicMemberships)
      .set(
        change ? { role: change.role, doctor_profile: change.doctor_profile } : { active: false },
      )
      .where(mine);
    if (!change) await tx.execute(sql`SELECT app.sign_out_without_clinic(${member.user_id}::uuid)`);
    await writeAudit(tx, {
      actorId: userId,
      action: change ? 'clinic.staff_role_changed' : 'clinic.staff_removed',
      target: `clinic:${clinicId}`,
      before: { role: member.role },
      after: change ? { role: change.role } : null,
      details: { membership_id: membershipId },
    });
    return true;
  });
}
