// AI operations: scribe eval runs and system health counts (T-039, Stitch b6).
import { withUser } from '@clinic-os/db/client';
import {
  clinics,
  clinicScribeSettings,
  dockRequests,
  platformAuditEvents,
  scribeEvalRuns,
  systemSettings,
} from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { count, desc, eq } from 'drizzle-orm';
import { evalRunSummary } from './eval-summary';
import { handleError, needControlDb, type AdminRouter } from './shared';

export function registerAiOpsRoutes(r: AdminRouter): void {
  r.get('/api/admin/system/ai-ops', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);

      const data = await withUser(control, { userId }, async (tx) => {
        const [evalRows, scribeRows, clinicRows, openReqRows, sysRows, auditCountRows] =
          await Promise.all([
            tx
              .select({
                id: scribeEvalRuns.id,
                clinic_id: scribeEvalRuns.clinic_id,
                dataset: scribeEvalRuns.dataset,
                provider: scribeEvalRuns.provider,
                ai_mode: scribeEvalRuns.ai_mode,
                cases: scribeEvalRuns.cases,
                tp: scribeEvalRuns.tp,
                fp: scribeEvalRuns.fp,
                fn: scribeEvalRuns.fn,
                predicted_rows: scribeEvalRuns.predicted_rows,
                hallucinated_rows: scribeEvalRuns.hallucinated_rows,
                pipeline_version: scribeEvalRuns.pipeline_version,
                report_sha256: scribeEvalRuns.report_sha256,
                recorded_at: scribeEvalRuns.recorded_at,
              })
              .from(scribeEvalRuns)
              .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
              .limit(50),
            tx.select({ live: clinicScribeSettings.live }).from(clinicScribeSettings),
            tx.select({ id: clinics.id, name: clinics.name }).from(clinics),
            tx.select({ total: count() }).from(dockRequests).where(eq(dockRequests.status, 'open')),
            tx
              .select({ data_mode: systemSettings.data_mode })
              .from(systemSettings)
              .where(eq(systemSettings.id, 1))
              .limit(1),
            tx.select({ total: count() }).from(platformAuditEvents),
          ]);

        const clinicNameById = new Map(clinicRows.map((cl) => [cl.id, cl.name]));
        const runs = evalRows.map((row) => {
          const summary = evalRunSummary(row);
          return {
            id: summary.id,
            clinic_id: row.clinic_id,
            clinic_name: clinicNameById.get(row.clinic_id) ?? 'Clinic',
            dataset: summary.dataset,
            provider: summary.provider,
            ai_mode: summary.ai_mode,
            cases: summary.cases,
            tp: summary.tp,
            fp: summary.fp,
            fn: summary.fn,
            predicted_rows: summary.predicted_rows,
            hallucinated_rows: summary.hallucinated_rows,
            pipeline_version: summary.pipeline_version,
            has_report_hash: Boolean(row.report_sha256 && /^[0-9a-f]{64}$/.test(row.report_sha256)),
            recorded_at: summary.recorded_at,
            f1: summary.f1,
            passes_gate: summary.passes_gate,
          };
        });

        const passingRuns = runs.filter((r) => r.passes_gate);
        const totalHallucinatedRows = runs.reduce((sum, r) => sum + r.hallucinated_rows, 0);
        const bestF1 = runs.length > 0 ? Math.max(...runs.map((r) => r.f1)) : null;
        const latestF1 = runs[0]?.f1 ?? null;
        const scribeLiveClinics = scribeRows.filter((s) => s.live).length;

        return {
          summary: {
            total_runs: runs.length,
            passing_runs: passingRuns.length,
            latest_f1: latestF1,
            best_f1: bestF1,
            total_hallucinated_rows: totalHallucinatedRows,
            latest_passing_run: passingRuns[0] ?? null,
            scribe_live_clinics: scribeLiveClinics,
            gate_threshold: {
              min_f1: 0.92,
              max_hallucinated_rows: 0,
            },
          },
          runs,
          health: {
            data_mode: sysRows[0]?.data_mode ?? 'synthetic',
            scribe_live_clinics: scribeLiveClinics,
            total_clinics: clinicRows.length,
            pending_requests: Number(openReqRows[0]?.total ?? 0),
            audit_events_count: Number(auditCountRows[0]?.total ?? 0),
          },
        };
      });

      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
