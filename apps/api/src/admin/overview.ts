// Overview: headline numbers, open requests and quota alerts (Stitch B2).
import { withUser } from '@clinic-os/db/client';
import { currentDeals, dealMonthlyPaise } from '@clinic-os/db/deals';
import {
  clinics,
  clinicScribeSettings,
  clinicSubscriptions,
  dockRequests,
  plans,
  scribeEvalRuns,
  usageMeters,
} from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq } from 'drizzle-orm';
import { clinicAccounts } from './payments';
import { currentPeriodStart, handleError, needControlDb, type AdminRouter } from './shared';

export function registerOverviewRoutes(r: AdminRouter): void {
  r.get('/api/admin/overview', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const periodStart = currentPeriodStart();

      const data = await withUser(control, { userId }, async (tx) => {
        const [clinicRows, subRows, planRows, reqRows, meterRows, scribeRows, evalRows, deals] =
          await Promise.all([
            tx
              .select({
                id: clinics.id,
                name: clinics.name,
                city: clinics.city,
                created_at: clinics.created_at,
              })
              .from(clinics),
            tx
              .select({
                clinic_id: clinicSubscriptions.clinic_id,
                status: clinicSubscriptions.status,
              })
              .from(clinicSubscriptions),
            tx.select().from(plans),
            tx
              .select({
                id: dockRequests.id,
                clinic_id: dockRequests.clinic_id,
                dock_id: dockRequests.dock_id,
                note: dockRequests.note,
                status: dockRequests.status,
                created_at: dockRequests.created_at,
              })
              .from(dockRequests)
              .orderBy(desc(dockRequests.created_at))
              .limit(50),
            tx.select().from(usageMeters).where(eq(usageMeters.period_start, periodStart)),
            tx.select().from(clinicScribeSettings),
            tx
              .select()
              .from(scribeEvalRuns)
              .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
              .limit(25),
            currentDeals(tx),
          ]);

        const clinicById = new Map(clinicRows.map((cl) => [cl.id, cl]));
        const activeSubs = subRows.filter((s) => s.status === 'active' || s.status === 'trialing');
        const mrrPaise = activeSubs.reduce((sum, s) => {
          if (s.status !== 'active') return sum;
          const deal = deals.get(s.clinic_id);
          return sum + (deal ? dealMonthlyPaise(deal) : 0);
        }, 0);

        const openRequests = reqRows.filter((q) => q.status === 'open');
        const scribeConsults = meterRows
          .filter((m) => m.dock_id === 'ambient-scribe')
          .reduce((sum, m) => sum + m.used, 0);
        const waMessages = meterRows
          .filter((m) => m.dock_id === 'whatsapp-delivery')
          .reduce((sum, m) => sum + m.used, 0);
        // Conservative India unit estimate: ₹1.20 / AI consult + ₹0.40 / WhatsApp message.
        const monthlyCogsPaise = scribeConsults * 120 + waMessages * 40;
        const scribeLiveCount = scribeRows.filter((s) => s.live).length;

        const quotaAlerts = meterRows
          .map((m) => {
            const limits = deals.get(m.clinic_id)?.features[m.dock_id]?.limits;
            const limit = limits?.[m.meter_key] ?? null;
            if (limit === null || limit <= 0) return null;
            const pct = Math.round((m.used / limit) * 100);
            if (pct < 80) return null;
            return {
              clinic_id: m.clinic_id,
              clinic_name: clinicById.get(m.clinic_id)?.name ?? 'Clinic',
              dock_id: m.dock_id,
              meter_key: m.meter_key,
              used: m.used,
              limit,
              percent: pct,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.percent - a.percent)
          .slice(0, 8);

        const dues = (await clinicAccounts(tx)).filter((a) => a.overdue_paise > 0 || a.due_soon);

        return {
          dues,
          kpis: {
            total_clinics: clinicRows.length,
            active_clinics: activeSubs.length,
            mrr_paise: mrrPaise,
            pending_requests: openRequests.length,
            monthly_cogs_paise: monthlyCogsPaise,
            cogs_guardrail_paise: 100_000,
            scribe_live_clinics: scribeLiveCount,
            eval_runs_count: evalRows.length,
          },
          pending_requests: openRequests.slice(0, 8).map((q) => ({
            ...q,
            clinic_name: clinicById.get(q.clinic_id)?.name ?? 'Clinic',
            clinic_city: clinicById.get(q.clinic_id)?.city ?? null,
          })),
          quota_alerts: quotaAlerts,
          plans: planRows,
        };
      });

      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
