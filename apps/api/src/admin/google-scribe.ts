// One clinic's paid Google scribe (T-095): the switch, what the owner has confirmed, the monthly
// limit and what was used. Super Admin only. The database refuses what is not allowed (control
// 0031), so this file only words it. No key and no patient data is ever returned.
import { withUser, type Tx } from '@clinic-os/db/client';
import { clinicGoogleScribe } from '@clinic-os/db/schema';
import { AiError, createGoogleClinicProvider, readGoogleClinicConfig } from '@clinic-os/station/ai';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiEnvOf } from '../scribe/google';
import { writeAudit } from './audit';
import {
  failIntegration,
  handleIntegrationError,
  needIntegrationControlDb,
  type IntegrationContext,
  type IntegrationRouteOptions,
  type IntegrationRouter,
} from './integrations-shared';

export const GOOGLE_LIMIT = { min: 50, max: 20_000 } as const;

const SettingSchema = z.strictObject({
  enabled: z.boolean(),
  monthly_limit_inr: z.number().int().min(GOOGLE_LIMIT.min).max(GOOGLE_LIMIT.max).nullable(),
  agreement_in_use: z.boolean(),
  consent_in_use: z.boolean(),
  memory_copy_off: z.boolean(),
});
type Setting = z.infer<typeof SettingSchema>;

const OFF: Setting = {
  enabled: false,
  monthly_limit_inr: null,
  agreement_in_use: false,
  consent_in_use: false,
  memory_copy_off: false,
};

/** Why the switch may not go on: the names are the constraints of control 0031. */
const WHY_NOT: Record<string, string> = {
  google_agreement_missing:
    'Mark the clinic agreement as in use first. If the owner agreed online, they must also have allowed Google for voice.',
  google_consent_form_missing: 'Mark the patient notice as in use first.',
  google_memory_on: 'Mark Google’s temporary copy as switched off first.',
  google_test_missing: 'This clinic’s voice test has not passed with this model.',
  google_two_clinics: 'Two clinics use paid Google already. Switch one off first.',
};

function modelOf(c: IntegrationContext, opts: IntegrationRouteOptions): string | null {
  try {
    return readGoogleClinicConfig(aiEnvOf(opts.getEnv(c))).model;
  } catch {
    return null;
  }
}

const settingOf = (row: typeof clinicGoogleScribe.$inferSelect | undefined): Setting =>
  row
    ? {
        enabled: row.enabled,
        monthly_limit_inr: row.monthly_limit_inr,
        agreement_in_use: row.agreement_in_use,
        consent_in_use: row.consent_in_use,
        memory_copy_off: row.memory_copy_off,
      }
    : OFF;

async function readRow(tx: Tx, clinicId: string, lock = false) {
  const query = tx
    .select()
    .from(clinicGoogleScribe)
    .where(eq(clinicGoogleScribe.clinic_id, clinicId));
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

async function view(tx: Tx, clinicId: string, model: string | null) {
  const row = await readRow(tx, clinicId);
  const [used] = (await tx.execute(sql`
    SELECT app.google_scribe_test_passed(${clinicId}::uuid, ${model}::text) AS test_passed,
           app.google_scribe_spent_paise(${clinicId}::uuid)::int AS spent_paise,
           (SELECT coalesce(sum(k.seconds), 0)::int FROM google_scribe_calls k
             WHERE k.clinic_id = ${clinicId}::uuid
               AND k.started_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')
                                   AT TIME ZONE 'Asia/Kolkata') AS seconds`)) as unknown as {
    test_passed: boolean;
    spent_paise: number;
    seconds: number;
  }[];
  return {
    ...settingOf(row),
    /** The account's settings are on this server and complete. It says nothing about the key. */
    connected: model !== null,
    model,
    /** On, but the server now uses another model than the one that was tested. */
    model_changed: row?.enabled === true && model !== null && row.model_id !== model,
    test_passed: used?.test_passed === true,
    minutes_this_month: Math.round((used?.seconds ?? 0) / 60),
    spent_inr_this_month: Math.ceil((used?.spent_paise ?? 0) / 100),
  };
}

export function registerGoogleScribeRoutes(
  r: IntegrationRouter,
  opts: IntegrationRouteOptions,
): void {
  const path = '/api/admin/clinics/:id/google-scribe';

  r.get(path, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = z.uuid().parse(c.req.param('id'));
      const model = modelOf(c, opts);
      const google = await withUser(needIntegrationControlDb(c), { userId }, (tx) =>
        view(tx, clinicId, model),
      );
      return c.json({ ok: true, google });
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });

  r.put(path, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = z.uuid().parse(c.req.param('id'));
      const asked = SettingSchema.parse(await c.req.json().catch(() => null));
      const model = modelOf(c, opts);
      const google = await withUser(needIntegrationControlDb(c), { userId }, async (tx) => {
        const row = await readRow(tx, clinicId, true);
        const before = settingOf(row);
        // Taking a tick away switches the clinic off too: the two must never disagree.
        const complete = asked.agreement_in_use && asked.consent_in_use && asked.memory_copy_off;
        const enabled = asked.enabled && (complete || !before.enabled);
        if (enabled && !before.enabled) {
          if (!model) return { refused: 'Save the paid Google account’s settings first.' };
          if (asked.monthly_limit_inr === null) return { refused: 'Set a monthly limit first.' };
        }
        if (enabled && asked.monthly_limit_inr === null) {
          return { refused: 'A clinic that is on needs a monthly limit.' };
        }
        const values = {
          ...asked,
          enabled,
          // A clinic that is on keeps the model it was tested with.
          model_id: before.enabled ? (row?.model_id ?? null) : (model ?? row?.model_id ?? null),
          updated_by: userId,
        };
        // Not an upsert: the database would check it as a new row, and refuse a new limit for a
        // clinic whose test has stopped passing.
        if (row) {
          await tx
            .update(clinicGoogleScribe)
            .set(values)
            .where(eq(clinicGoogleScribe.clinic_id, clinicId));
        } else {
          await tx.insert(clinicGoogleScribe).values({ clinic_id: clinicId, ...values });
        }
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.google_scribe_updated',
          target: `clinic:${clinicId}`,
          before,
          after: { ...asked, enabled },
          details: { model: values.model_id },
        });
        return { saved: await view(tx, clinicId, model) };
      });
      if ('refused' in google) {
        return failIntegration(c, 409, 'GOOGLE_NOT_READY', google.refused);
      }
      return c.json({ ok: true, google: google.saved });
    } catch (err) {
      const pg = (err as { cause?: { code?: string; constraint_name?: string } } | null)?.cause;
      if (pg?.code === '23514') {
        const why = WHY_NOT[pg.constraint_name ?? ''];
        return failIntegration(c, 409, 'GOOGLE_NOT_READY', why ?? 'This change is not allowed.');
      }
      if (pg?.code === '23503') return failIntegration(c, 404, 'NOT_FOUND', 'Clinic not found');
      return handleIntegrationError(c, err);
    }
  });

  // Does Google accept the key and the model? One made-up sentence, never sound.
  r.post('/api/admin/google-scribe/check', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needIntegrationControlDb(c);
      const problem = await checkGoogle(c, opts);
      await withUser(control, { userId }, (tx) =>
        writeAudit(tx, {
          actorId: userId,
          action: 'integration.tested',
          target: 'integration:google_scribe',
          before: null,
          after: { accepted: problem === null },
        }),
      );
      return c.json({ ok: true, accepted: problem === null, problem });
    } catch (err) {
      return handleIntegrationError(c, err);
    }
  });
}

/** null = Google answered. */
async function checkGoogle(
  c: IntegrationContext,
  opts: IntegrationRouteOptions,
): Promise<string | null> {
  try {
    const provider = createGoogleClinicProvider(aiEnvOf(opts.getEnv(c)), {
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    await provider.extract({ text: 'DOCTOR: Made-up connection check. No medicines today.' });
    return null;
  } catch (err) {
    // The other messages name a setting, never its value.
    return err instanceof AiError && err.code !== 'provider'
      ? `Not connected: ${err.message}.`
      : 'Google did not accept the check. Look at the key, its role, billing and the model name.';
  }
}
