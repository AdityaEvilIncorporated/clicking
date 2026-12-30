// Emails each new bill to the clinic's owners (T-183), beside the other jobs of every minute. The
// database says which are due and counts each try first, so none goes out twice.
import { createDb } from '@clinic-os/db/client';
import type { EmailOtpProvider } from '@clinic-os/station/auth';
import type { ClinicBill } from '@clinic-os/station/bills';
import {
  IntegrationRegistry,
  type FetchLike,
  type IntegrationEnv,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { safeLog } from '@clinic-os/station/observability';
import { sql } from 'drizzle-orm';
import { billMail } from './bills';
import type { Env } from './env';

/** Returns how many bills went out. Never rejects, and logs codes only. */
export async function runBillMailJob(
  env: Env & IntegrationEnv,
  deps: { provider?: EmailOtpProvider; fetch?: FetchLike } = {},
): Promise<number> {
  const url = env.CONTROL_DATABASE_URL;
  const signInAt = env.WEB_ORIGIN?.split(',')[0]?.trim();
  if (!url || !signInAt) return 0;
  const handle = createDb(url, { max: 1 });
  let sent = 0;
  try {
    const { db } = handle;
    const [work] = await db.execute<{ snapshot: RuntimeIntegrationsSnapshot | null }>(
      sql`SELECT app.bill_mail_work() AS snapshot`,
    );
    if (!work?.snapshot) return 0;
    // Not set up yet: no try is used up, and the bills wait. The admin says so beside each one.
    const provider =
      deps.provider ??
      (await new IntegrationRegistry()
        .resolveEmailOtpProvider(env, work.snapshot, deps.fetch ? { fetch: deps.fetch } : {})
        .then(({ provider: found }) => found)
        .catch(() => null));
    if (!provider?.isConfigured()) return 0;
    const [taken] = await db.execute<{ bills: (ClinicBill & { to: string[] })[] }>(
      sql`SELECT app.bill_mail_take() AS bills`,
    );
    for (const { to, ...bill } of taken?.bills ?? []) {
      const answers = await Promise.allSettled(
        to.map((address) => provider.sendPlain(billMail(bill, address, signInAt))),
      );
      // One owner has it: a second try would send it to that one again. It is in Soma for the others.
      if (answers.some((a) => a.status === 'fulfilled')) {
        await db.execute(sql`SELECT app.bill_mail_sent(${bill.id}::uuid, ${bill.mail})`);
        sent += 1;
      } else {
        safeLog('error', { code: 'BILL_EMAIL_FAILED' });
      }
    }
  } catch {
    // Database and email errors can repeat values, so only the fact is logged (T-080).
    safeLog('error', { code: 'BILL_EMAIL_FAILED' });
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
  return sent;
}
