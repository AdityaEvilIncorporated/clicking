import type { Tx } from '@clinic-os/db/client';
import { doctorLetterheads, type LetterheadSettings } from '@clinic-os/db/schema';
import { LetterheadConfigSchema, type LetterheadConfig } from '@clinic-os/station/auth';
import { sql } from 'drizzle-orm';

export const DEFAULT_LETTERHEAD: LetterheadSettings = {
  mode: 'blank',
  paper_size: 'A4',
  top_margin_mm: 28,
  bottom_margin_mm: 24,
  left_margin_mm: 16,
};

/**
 * Finds the letterhead one person's prescriptions print on (T-175): their own, or the clinic's
 * starting letterhead until they save one. Never another doctor's, nor the credentials line that
 * somebody else typed into the starting letterhead.
 */
export async function clinicLetterheads(
  tx: Tx,
  clinicId: string,
): Promise<(userId: string | null) => LetterheadConfig> {
  const [saved] = await tx.execute<{ own: Record<string, unknown> | null; start: unknown }>(sql`
    SELECT (SELECT jsonb_object_agg(d.user_id, d.letterhead)
              FROM doctor_letterheads d WHERE d.clinic_id = ${clinicId}::uuid) AS own,
           (SELECT c.letterhead
              FROM clinic_settings c WHERE c.clinic_id = ${clinicId}::uuid) AS start`);
  return (userId) => {
    const mine = userId ? saved?.own?.[userId] : undefined;
    if (mine) return LetterheadConfigSchema.parse(mine);
    const start = LetterheadConfigSchema.parse(saved?.start ?? DEFAULT_LETTERHEAD);
    delete start.doctor_credentials;
    return start;
  };
}

/** Saves the signed-in owner's or doctor's own letterhead. Row security refuses anyone else's. */
export async function saveOwnLetterhead(
  tx: Tx,
  ctx: { clinicId: string; userId: string; role: string },
  letterhead: LetterheadConfig,
): Promise<void> {
  await tx
    .insert(doctorLetterheads)
    .values({ clinic_id: ctx.clinicId, user_id: ctx.userId, letterhead })
    .onConflictDoUpdate({
      target: [doctorLetterheads.clinic_id, doctorLetterheads.user_id],
      set: { letterhead, updated_at: sql`now()` },
    });
  if (ctx.role !== 'owner') return;
  // While the owner is the only prescriber, the next doctor to join starts from the owner's look.
  // After that nobody's changes reach anybody else.
  await tx.execute(sql`
    UPDATE clinic_settings
       SET letterhead = ${JSON.stringify(letterhead)}::text::jsonb, updated_at = now()
     WHERE clinic_id = ${ctx.clinicId}::uuid
       AND NOT EXISTS (
         SELECT 1 FROM app.current_clinic_members() m
          WHERE m.role IN ('owner', 'doctor') AND m.user_id <> ${ctx.userId}::uuid
       )`);
}
