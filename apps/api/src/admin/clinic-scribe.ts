// One clinic: turn the ambient scribe live, only when its latest eval run passes the gate.
import { withUser } from '@clinic-os/db/client';
import { clinicScribeSettings, scribeEvalRuns } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { evalRunSummary, scribeTestAllowed } from './eval-summary';
import {
  fail,
  handleError,
  needControlDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
} from './shared';

const UpdateScribeSchema = z.strictObject({
  live: z.boolean(),
});

export function registerClinicScribeRoutes(r: AdminRouter, { emit }: AdminDeps): void {
  r.put('/api/admin/clinics/:id/scribe', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const control = needControlDb(c);
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = UpdateScribeSchema.parse(raw);

      const updated = await withUser(control, { userId }, async (tx) => {
        const [latest] = await tx
          .select()
          .from(scribeEvalRuns)
          .where(eq(scribeEvalRuns.clinic_id, clinicId.data))
          .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
          .limit(1);

        if (input.live) {
          if (!latest) {
            return { error: 'no_eval' as const };
          }
          const summary = evalRunSummary(latest, await scribeTestAllowed(tx));
          if (!summary.passes_gate) {
            return { error: 'gate_failed' as const };
          }
        }

        const [before] = await tx
          .select({ live: clinicScribeSettings.live })
          .from(clinicScribeSettings)
          .where(eq(clinicScribeSettings.clinic_id, clinicId.data))
          .for('update');

        const [row] = await tx
          .insert(clinicScribeSettings)
          .values({
            clinic_id: clinicId.data,
            live: input.live,
            eval_run_id: latest?.id ?? null,
            changed_by: userId,
          })
          .onConflictDoUpdate({
            target: clinicScribeSettings.clinic_id,
            set: {
              live: input.live,
              eval_run_id: latest?.id ?? null,
              changed_by: userId,
              changed_at: sql`now()`,
            },
          })
          .returning();

        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.scribe_updated',
          target: `clinic:${clinicId.data}`,
          before: { live: before?.live ?? false },
          after: { live: input.live },
          details: { eval_run_id: latest?.id ?? null },
        });
        return { row };
      });

      if ('error' in updated) {
        return fail(
          c,
          409,
          'SCRIBE_GATE_FAILED',
          updated.error === 'no_eval'
            ? 'Record a passing eval run on owner clips before turning ambient scribe live'
            : 'Latest eval run does not pass the T-021 gate (owner clips, India pipeline, 0 hallucinated doses, F1 >= 92%)',
        );
      }

      await emit(c, clinicId.data, {
        type: 'scribe.updated',
        payload: { clinic_id: clinicId.data, live: input.live },
      });

      return c.json({ ok: true, scribe: updated.row });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
