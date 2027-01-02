// Clinics list and onboarding (Stitch B3a).
import { withUser } from '@clinic-os/db/client';
import { currentDeals, dealMonthlyPaise } from '@clinic-os/db/deals';
import {
  clinicDockOverrides,
  clinicInvites,
  clinicMemberships,
  clinics,
  clinicScribeSettings,
  clinicSubscriptions,
  docks,
  planDocks,
  plans,
  scribeEvalRuns,
  usageMeters,
  users,
} from '@clinic-os/db/schema';
import { featureRefusal, isBuiltInFeature } from '@clinic-os/schemas';
import { assertAdmin, assertSuperAdmin, evaluateClinicAccess } from '@clinic-os/station/auth';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { inviteMailer, startInviteEmail } from '../invite-email';
import { writeAudit } from './audit';
import { clinicsWaiting } from '../agreements';
import { resolveClinicEnabledDocks } from './enabled-docks';
import { evalRunSummary } from './eval-summary';
import { deliverFromAdmin } from './invite-email';
import {
  currentPeriodStart,
  DockIdSchema,
  fail,
  handleError,
  needControlDb,
  type AdminRouter,
} from './shared';
import { ONBOARD_REASON, startingSwitches } from './billing-pair';

const OnboardClinicSchema = z.strictObject({
  name: z.string().trim().min(1, 'Clinic name is required').max(120),
  city: z.string().trim().min(1).max(80).nullable().optional(),
  state: z.string().trim().min(1).max(80).nullable().optional(),
  data_region: z.enum(['ap-mumbai-1', 'ap-hyderabad-1']).default('ap-mumbai-1'),
  owner_email: z.email().transform((s) => s.trim().toLowerCase()),
  /** Used on the invitation when the owner has no account yet. */
  owner_name: z.string().trim().min(1).max(120).optional(),
  plan_id: z.uuid().optional(),
  starting_docks: z.array(DockIdSchema).max(30).default([]),
});

function makeSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6);
  return `${base || 'clinic'}-${suffix}`;
}

export function registerClinicsRoutes(r: AdminRouter): void {
  r.get('/api/admin/clinics', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'clinics.view');
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const rows = await withUser(control, { userId }, async (tx) => {
        const [
          clinicRows,
          subRows,
          deals,
          overrideRows,
          memberRows,
          meterRows,
          scribeRows,
          evalRows,
        ] = await Promise.all([
          tx
            .select({
              id: clinics.id,
              name: clinics.name,
              slug: clinics.slug,
              city: clinics.city,
              state: clinics.state,
              data_region: clinics.data_region,
              created_at: clinics.created_at,
            })
            .from(clinics)
            .orderBy(desc(clinics.created_at)),
          tx
            .select()
            .from(clinicSubscriptions)
            .orderBy(desc(clinicSubscriptions.created_at), desc(clinicSubscriptions.id)),
          currentDeals(tx),
          tx.select().from(clinicDockOverrides),
          tx
            .select({
              clinic_id: clinicMemberships.clinic_id,
              role: clinicMemberships.role,
              active: clinicMemberships.active,
            })
            .from(clinicMemberships),
          tx.select().from(usageMeters).where(eq(usageMeters.period_start, periodStart)),
          tx.select().from(clinicScribeSettings),
          tx
            .select()
            .from(scribeEvalRuns)
            .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id)),
        ]);

        const subByClinic = new Map<string, (typeof subRows)[number]>();
        for (const s of subRows) {
          if (!subByClinic.has(s.clinic_id)) subByClinic.set(s.clinic_id, s);
        }
        const scribeByClinic = new Map(scribeRows.map((s) => [s.clinic_id, s]));
        const latestEvalByClinic = new Map<string, ReturnType<typeof evalRunSummary>>();
        for (const e of evalRows) {
          if (!latestEvalByClinic.has(e.clinic_id)) {
            latestEvalByClinic.set(e.clinic_id, evalRunSummary(e));
          }
        }

        const waiting = await clinicsWaiting(tx);
        const now = new Date();
        return clinicRows.map((cl) => {
          const sub = subByClinic.get(cl.id);
          const deal = deals.get(cl.id);
          const activeMembers = memberRows.filter((m) => m.clinic_id === cl.id && m.active);
          const doctorCount = activeMembers.filter((m) => m.role === 'doctor').length;
          const subStopped = sub ? evaluateClinicAccess(sub, now).kind === 'blocked' : false;
          const subLive = Boolean(
            sub &&
            (sub.status === 'active' ||
              sub.status === 'trialing' ||
              (sub.status === 'past_due' && sub.ends_at !== null && new Date(sub.ends_at) > now)),
          );
          const baseDocks =
            !subStopped && subLive ? new Set(Object.keys(deal?.features ?? {})) : new Set<string>();
          if (!subStopped) {
            for (const ov of overrideRows.filter((o) => o.clinic_id === cl.id)) {
              if (ov.expires_at && new Date(ov.expires_at) <= now) continue;
              if (ov.enabled) baseDocks.add(ov.dock_id);
              else baseDocks.delete(ov.dock_id);
            }
          }
          const monthConsults = meterRows
            .filter((m) => m.clinic_id === cl.id && m.dock_id === 'ambient-scribe')
            .reduce((sum, m) => sum + m.used, 0);

          return {
            ...cl,
            subscription_status: sub?.status ?? 'none',
            /** Closed until its price is set, its owner has agreed, or its first payment is in. */
            waiting_for: waiting.get(cl.id) ?? null,
            subscription_ends_at: sub?.ends_at ?? null,
            notice_sent_at: sub?.notice_sent_at ?? null,
            plan_id: deal?.template_plan_id ?? null,
            plan_name: deal?.name ?? 'No plan',
            monthly_price_paise: deal ? dealMonthlyPaise(deal) : 0,
            active_docks_count: [...baseDocks].filter((id) => !isBuiltInFeature(id)).length,
            doctor_count: doctorCount,
            staff_count: activeMembers.length,
            month_consults: monthConsults,
            scribe_live: scribeByClinic.get(cl.id)?.live ?? false,
            latest_eval: latestEvalByClinic.get(cl.id) ?? null,
          };
        });
      });

      return c.json({ ok: true, clinics: rows });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = OnboardClinicSchema.parse(raw);
      const refused = input.starting_docks.map(featureRefusal).find((r) => r !== null);
      if (refused) return fail(c, 409, refused.code, refused.message);

      const mailer = await inviteMailer(c, 'admin');

      const { email, ...created } = await withUser(control, { userId }, async (tx) => {
        // Explicit column list respects 0003_rls.sql column-level INSERT grants (excludes patient_db_*; see L-046).
        const clinicRows = (await tx.execute(sql`
          INSERT INTO public.clinics (name, slug, city, state, data_region)
          VALUES (${input.name}, ${makeSlug(input.name)}, ${input.city ?? null}, ${input.state ?? null}, ${input.data_region})
          RETURNING id, name, slug, city, state, data_region, created_at
        `)) as unknown as Array<{
          id: string;
          name: string;
          slug: string;
          city: string | null;
          state: string | null;
          data_region: string;
          created_at: string;
        }>;
        const clinic = clinicRows[0];
        if (!clinic) throw new Error('clinic insert returned no row');
        await tx.execute(sql`SELECT app.new_clinic_pays_first(${clinic.id}::uuid)`);

        const selectedPlan = input.plan_id
          ? (await tx.select().from(plans).where(eq(plans.id, input.plan_id)))[0]
          : (await tx.select().from(plans).where(eq(plans.active, true)).limit(1))[0];

        if (selectedPlan) {
          await tx.insert(clinicSubscriptions).values({
            clinic_id: clinic.id,
            plan_id: selectedPlan.id,
            status: 'active',
          });
        }

        const [owner] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, input.owner_email))
          .limit(1);

        let inviteId: string | null = null;
        if (owner) {
          if (input.owner_name) {
            await tx.execute(sql`SELECT app.name_new_user(${owner.id}::uuid, ${input.owner_name})`);
          }
          await tx.insert(clinicMemberships).values({
            clinic_id: clinic.id,
            user_id: owner.id,
            role: 'owner',
            active: true,
          });
        } else {
          // Accepted by app.accept_clinic_invites() when they first sign in with this address.
          const [invite] = await tx
            .insert(clinicInvites)
            .values({
              clinic_id: clinic.id,
              email: input.owner_email,
              full_name: input.owner_name ?? input.owner_email.replace(/@.*$/, ''),
              role: 'owner',
              invited_by: userId,
            })
            .returning({ id: clinicInvites.id });
          inviteId = invite?.id ?? null;
        }
        const email = await startInviteEmail(tx, mailer, clinic.id, {
          invite_id: inviteId,
          member_user_id: owner?.id ?? null,
        });

        const inPlan = selectedPlan
          ? await tx
              .select({ id: planDocks.dock_id })
              .from(planDocks)
              .where(eq(planDocks.plan_id, selectedPlan.id))
          : [];
        const starting = startingSwitches(
          input.starting_docks,
          inPlan.map((p) => p.id),
        );
        if (starting.length > 0) {
          const validDocks = await tx
            .select({ id: docks.id })
            .from(docks)
            .where(inArray(docks.id, starting));
          for (const d of validDocks) {
            await tx
              .insert(clinicDockOverrides)
              .values({
                clinic_id: clinic.id,
                dock_id: d.id,
                enabled: true,
                source: 'override',
                reason: ONBOARD_REASON,
                created_by: userId,
              })
              .onConflictDoUpdate({
                target: [clinicDockOverrides.clinic_id, clinicDockOverrides.dock_id],
                set: { enabled: true, source: 'override', reason: ONBOARD_REASON },
              });
          }
        }

        const enabledDocks = await resolveClinicEnabledDocks(tx, clinic.id);
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.created',
          target: `clinic:${clinic.id}`,
          before: null,
          after: {
            name: clinic.name,
            city: clinic.city,
            state: clinic.state,
            plan: selectedPlan?.name ?? null,
            owner_linked: Boolean(owner),
            features: enabledDocks,
            mail: email.state,
          },
        });
        return {
          clinic,
          plan: selectedPlan ?? null,
          owner_linked: Boolean(owner),
          enabled_docks: enabledDocks,
          invite_id: inviteId,
          email,
        };
      });

      const { clinic, invite_id } = created;
      const mail = await deliverFromAdmin(control, userId, clinic.id, email, invite_id);
      return c.json({ ok: true, ...created, mail }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });
}
