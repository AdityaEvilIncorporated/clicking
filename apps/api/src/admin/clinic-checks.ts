// One clinic: switch a prescription check off or on again (T-190, D-067). Super Admin only, and off
// needs a reason. Every change is a new row that nobody can edit, so the reason stays readable.
import { withUser, type Tx } from '@clinic-os/db/client';
import { clinicCheckChanges, clinics, users } from '@clinic-os/db/schema';
import { SWITCHABLE_CHECKS, SwitchableCheckSchema, type SwitchableCheck } from '@clinic-os/schemas';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter } from './shared';

const ChangeSchema = z.discriminatedUnion('off', [
  z.strictObject({ off: z.literal(true), reason: z.string().trim().min(5).max(300) }),
  z.strictObject({ off: z.literal(false) }),
]);

export interface ClinicCheck {
  id: SwitchableCheck;
  off: boolean;
  /** The latest change, or null when nobody ever changed it. */
  reason: string | null;
  changed_at: string | null;
  changed_by: string | null;
}

/** Every check with its state now. A check without a row is on. */
export async function readClinicChecks(tx: Tx, clinicId: string): Promise<ClinicCheck[]> {
  const rows = await tx
    .selectDistinctOn([clinicCheckChanges.check_id], {
      id: clinicCheckChanges.check_id,
      off: clinicCheckChanges.off,
      reason: clinicCheckChanges.reason,
      changed_at: clinicCheckChanges.changed_at,
      changed_by: users.full_name,
    })
    .from(clinicCheckChanges)
    .leftJoin(users, eq(users.id, clinicCheckChanges.changed_by))
    .where(eq(clinicCheckChanges.clinic_id, clinicId))
    .orderBy(
      clinicCheckChanges.check_id,
      desc(clinicCheckChanges.changed_at),
      desc(clinicCheckChanges.id),
    );
  return SWITCHABLE_CHECKS.map(
    (id) =>
      rows.find((row) => row.id === id) ?? {
        id,
        off: false,
        reason: null,
        changed_at: null,
        changed_by: null,
      },
  );
}

export function registerClinicChecksRoutes(r: AdminRouter): void {
  r.put('/api/admin/clinics/:id/checks/:check', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const check = SwitchableCheckSchema.safeParse(c.req.param('check'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      if (!check.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'This check cannot be switched off');
      }
      const input = ChangeSchema.parse(await c.req.json().catch(() => null));

      const checks = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [clinic] = await tx
          .select({ id: clinics.id })
          .from(clinics)
          .where(eq(clinics.id, clinicId.data));
        if (!clinic) return null;
        // Two changes at once: the second sees what the first saved.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`checks:${clinicId.data}`}, 0))`,
        );
        const before = (await readClinicChecks(tx, clinicId.data)).find((x) => x.id === check.data);
        // Asked twice: the first reason stays.
        if (before?.off !== input.off) {
          await tx.insert(clinicCheckChanges).values({
            clinic_id: clinicId.data,
            check_id: check.data,
            off: input.off,
            reason: input.off ? input.reason : null,
            changed_by: userId,
          });
          // The reason is typed freely, so History only says that there is one (audit.ts).
          await writeAudit(tx, {
            actorId: userId,
            action: input.off ? 'clinic.check_switched_off' : 'clinic.check_switched_on',
            target: `clinic:${clinicId.data}`,
            before: { [check.data]: before?.off ? 'off' : 'on' },
            after: { [check.data]: input.off ? 'off' : 'on' },
          });
        }
        return readClinicChecks(tx, clinicId.data);
      });
      if (!checks) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true, checks });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
