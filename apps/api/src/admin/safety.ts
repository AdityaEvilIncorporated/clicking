// The safety locks and their state now (T-070). Read only. The prescription checks can be switched
// off for one clinic (D-067, clinic-checks.ts); no route changes any other lock. A lock that the database holds is checked in the database; a lock
// that is part of the program's code says so instead of pretending to measure it.
import { withUser, type Db } from '@clinic-os/db/client';
import {
  clinics,
  clinicScribeSettings,
  scribeEvalRuns,
  systemSettings,
} from '@clinic-os/db/schema';
import { assertAdmin } from '@clinic-os/station/auth';
import { sql } from 'drizzle-orm';
import type { Env } from '../env';
import { evalRunSummary, scribeTestAllowed } from './eval-summary';
import {
  handleError,
  needControlDb,
  needDefaultPatientDb,
  type AdminRouter,
  type C,
} from './shared';

/** on: checked just now. some_off: switched off for a clinic. problem: the check failed. */
export type LockState = 'on' | 'some_off' | 'problem' | 'unknown';

export interface SafetyLock {
  key: string;
  title: string;
  state: LockState;
  detail: string;
}

interface Guards {
  triggers: Set<string>;
  constraints: Set<string>;
  /** Tables without row security switched on and forced. */
  open_tables: number;
}

/** Reads the database's own list of rules, so a dropped or disabled one shows up. */
async function readGuards(db: Db, userId: string): Promise<Guards> {
  return withUser(db, { userId }, async (tx) => {
    const rows = await tx.execute<{ kind: string; name: string }>(sql`
      SELECT 'trigger' AS kind, t.tgname::text AS name
        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
      UNION ALL
      SELECT 'constraint', k.conname::text
        FROM pg_constraint k JOIN pg_namespace n ON n.oid = k.connamespace
       WHERE n.nspname = 'public' AND k.contype = 'c' AND k.convalidated
      UNION ALL
      SELECT 'open_table', c.relname::text
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
         AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    const named = (kind: string) => rows.filter((row) => row.kind === kind).map((row) => row.name);
    return {
      triggers: new Set(named('trigger')),
      constraints: new Set(named('constraint')),
      open_tables: named('open_table').length,
    };
  });
}

function checked(ok: boolean | null, detail: string, problem: string) {
  if (ok === null) {
    return { state: 'unknown' as const, detail: 'The patient database could not be reached.' };
  }
  return ok ? { state: 'on' as const, detail } : { state: 'problem' as const, detail: problem };
}

/** A lock that holds, except at the clinics where a Super Admin switched it off. */
function withSomeOff(
  lock: Pick<SafetyLock, 'state' | 'detail'>,
  clinicNames: readonly string[],
  lead: string,
): Pick<SafetyLock, 'state' | 'detail'> {
  return lock.state === 'on' && clinicNames.length > 0
    ? { state: 'some_off', detail: `${lead} ${clinicNames.join(', ')}.` }
    : lock;
}

async function readClinicFacts(c: C, userId: string) {
  return withUser(needControlDb(c), { userId }, async (tx) => {
    const [settings] = await tx
      .select({ data_mode: systemSettings.data_mode })
      .from(systemSettings);
    const regions = await tx.selectDistinct({ region: clinics.data_region }).from(clinics);
    const voice = await tx.select().from(clinicScribeSettings);
    const runs = await tx
      .selectDistinctOn([scribeEvalRuns.clinic_id])
      .from(scribeEvalRuns)
      .orderBy(
        scribeEvalRuns.clinic_id,
        sql`${scribeEvalRuns.recorded_at} DESC`,
        sql`${scribeEvalRuns.id} DESC`,
      );
    const testAllowed = await scribeTestAllowed(tx);
    const passed = new Set(
      runs
        .filter((run) => evalRunSummary(run, testAllowed).passes_gate)
        .map((run) => run.clinic_id),
    );
    const live = voice.filter((v) => v.live).map((v) => v.clinic_id);
    const off = await tx.execute<{
      name: string;
      missing_dose: boolean;
      voice_test: boolean;
      others: boolean;
    }>(sql`
      SELECT c.name, bool_or(k.check_id = 'missing_dose') AS missing_dose,
             bool_or(k.check_id = 'voice_test') AS voice_test,
             bool_or(k.check_id NOT IN ('missing_dose', 'voice_test')) AS others
        FROM (SELECT DISTINCT ON (clinic_id, check_id) clinic_id, check_id, off
                FROM clinic_check_changes
               ORDER BY clinic_id, check_id, changed_at DESC, id DESC) k
        JOIN clinics c ON c.id = k.clinic_id
       WHERE k.off GROUP BY c.id, c.name ORDER BY c.name`);
    return {
      missing_dose_off: off.filter((row) => row.missing_dose).map((row) => row.name),
      voice_test_off: off.filter((row) => row.voice_test).map((row) => row.name),
      medicine_checks_off: off.filter((row) => row.others).map((row) => row.name),
      data_mode: settings?.data_mode ?? null,
      in_india: regions.every(({ region }) => ['ap-mumbai-1', 'ap-hyderabad-1'].includes(region)),
      live: live.length,
      live_without_pass: live.filter((id) => !passed.has(id)).length,
    };
  });
}

export function registerSafetyRoutes(r: AdminRouter): void {
  r.get('/api/admin/safety', async (c) => {
    try {
      const { userId } = assertAdmin(c.get('session') ?? null, 'safety.view');
      const facts = await readClinicFacts(c, userId);
      const control = await readGuards(needControlDb(c), userId);
      let patient: Guards | null = null;
      try {
        patient = await readGuards(needDefaultPatientDb(c), userId);
      } catch {
        // Shown as "could not check" on the locks that need it.
      }
      const env = c.env as Env | undefined;
      // The same condition as the clean-up job itself (cron.ts).
      const sweeperReady = Boolean(
        (env?.STORAGE_SWEEPER_DATABASE_URL && env.CLINIC_DB_ENCRYPTION_KEY) ||
        (env?.GCS_BUCKET && env.GCP_SA_KEY_JSON),
      );

      const locks: SafetyLock[] = [
        {
          key: 'scribe_gate',
          title: 'Voice only after its accuracy test',
          ...withSomeOff(
            checked(
              control.triggers.has('clinic_scribe_settings_gate') && facts.live_without_pass === 0,
              `A clinic gets voice only with no made-up doses and 92% or more of medicines right. Clinics with voice on now: ${facts.live}.`,
              'Voice is on somewhere without a passed test, or the rule is missing from the database.',
            ),
            facts.voice_test_off,
            'The test is switched off, so voice through paid Google can be on without it, at:',
          ),
        },
        {
          key: 'unspoken_doses',
          title: 'A dose nobody said stays empty',
          ...withSomeOff(
            checked(
              patient && patient.constraints.has('prescriptions_approved_rx_complete'),
              'Soma never fills it in, and the prescription cannot be approved until the doctor does.',
              'The rule is missing from the database.',
            ),
            facts.missing_dose_off,
            'Soma never fills it in, but the doctor can approve without it at:',
          ),
        },
        {
          key: 'medicine_checks',
          title: 'Allergy, duplicate, schedule and dose checks',
          ...withSomeOff(
            { state: 'on', detail: 'They run on every prescription, at every clinic.' },
            facts.medicine_checks_off,
            'At least one of them is switched off at:',
          ),
        },
        {
          key: 'doctor_approval',
          title: 'A doctor approves every prescription',
          ...checked(
            patient && patient.triggers.has('prescriptions_freeze_approved'),
            'Only an approved prescription can be shared, and it cannot be edited afterwards.',
            'Approved prescriptions are not protected in the database.',
          ),
        },
        {
          key: 'audio_deletion',
          title: 'Recordings are deleted within 5 minutes',
          ...(sweeperReady
            ? {
                state: 'on' as const,
                detail:
                  'The clean-up job is set up and runs every minute. It does not reach a clinic that keeps its data in its own database.',
              }
            : {
                state: 'problem' as const,
                detail: 'The clean-up job is not set up. Do not record real visits until it is.',
              }),
        },
        {
          key: 'india_only',
          title: 'Data stays in India',
          ...checked(
            facts.in_india,
            facts.data_mode === 'real'
              ? 'Every clinic is set to an India region, and voice may use India services only.'
              : 'Every clinic is set to an India region. Soma is in test mode, for made-up data only.',
            'A clinic is set to a region outside India.',
          ),
        },
        {
          key: 'clinic_separation',
          title: 'One clinic never sees another',
          ...checked(
            patient && patient.open_tables === 0 && control.open_tables === 0,
            'Row security is on for every table in both shared databases.',
            'At least one table has no row security.',
          ),
        },
        {
          key: 'consent_records',
          title: 'Consent records cannot be changed',
          ...checked(
            patient && patient.triggers.has('consents_append_only'),
            'New answers are added. Old ones stay as they were.',
            'The rule is missing from the database.',
          ),
        },
        {
          key: 'audit_trail',
          title: 'History cannot be changed',
          ...checked(
            patient &&
              patient.triggers.has('audit_logs_append_only') &&
              control.triggers.has('platform_audit_events_append_only'),
            'Nobody can edit or delete a history row, in the admin or in a clinic.',
            'The rule is missing from the database.',
          ),
        },
      ];
      return c.json({ ok: true, locks });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
