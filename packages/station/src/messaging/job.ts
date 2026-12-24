import { createDb, type Db } from '@clinic-os/db/client';
import { sql } from 'drizzle-orm';
import type { FetchLike } from '../integrations/email-adapters';
import {
  IntegrationRegistry,
  type IntegrationEnv,
  type RuntimeIntegrationsSnapshot,
} from '../integrations/registry';
import type { WhatsAppProvider } from '../integrations/whatsapp';
import { safeLog } from '../observability';
import { finishMessage } from './queue';
import {
  buildMessage,
  type MessageDetails,
  type MessageKind,
  type MessageLanguage,
} from './templates';

/*
 * The sender. The every-minute cron calls it; it works on every fifth minute, to keep the number
 * of database queries low (docs/HOSTING.md). One message at a time: the database hands it over
 * after checking consent, STOP, the clinic's switch and its limit, and it is sent at once.
 *
 * It serves the shared patient database. A clinic with its own patient database gets no automatic
 * messages: its switch is never copied there, and no switch means off.
 */

export const RUN_EVERY_MINUTES = 5;
/** A Worker may make 50 outside calls per run on the free plan. */
export const MAX_PER_RUN = 25;
/** Reminders are added between these hours in India. */
const REMINDER_HOURS = { from: 9, to: 19 };

export interface WhatsAppJobEnv extends IntegrationEnv {
  CONTROL_DATABASE_URL?: string;
  STORAGE_SWEEPER_DATABASE_URL?: string;
}

interface Runtime {
  snapshot: RuntimeIntegrationsSnapshot;
  clinics: { id: string; name: string; enabled: boolean; monthly_limit: number }[];
}

async function withDb<T>(url: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const handle = createDb(url, { max: 1 });
  try {
    return await fn(handle.db);
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
}

/** Sends what is waiting and returns how many were handed to WhatsApp. Never rejects. */
export async function runWhatsAppJob(
  env: WhatsAppJobEnv,
  now: number,
  deps: { fetch?: FetchLike } = {},
): Promise<number> {
  const at = new Date(now);
  const controlUrl = env.CONTROL_DATABASE_URL;
  const patientUrl = env.STORAGE_SWEEPER_DATABASE_URL;
  if (at.getUTCMinutes() % RUN_EVERY_MINUTES !== 0 || !controlUrl || !patientUrl) return 0;
  const indiaHour = new Date(now + 330 * 60_000).getUTCHours();
  let sent = 0;
  try {
    const runtime = await withDb(controlUrl, async (db) => {
      const [row] = await db.execute<{ runtime: Runtime }>(
        sql`SELECT app.whatsapp_runtime() AS runtime`,
      );
      if (!row) throw new Error('app.whatsapp_runtime returned no row');
      return row.runtime;
    });

    let provider: WhatsAppProvider | null = null;
    try {
      const resolved = await new IntegrationRegistry().resolveWhatsAppProvider(
        env,
        runtime.snapshot,
        deps,
      );
      provider = resolved.provider;
    } catch {
      safeLog('error', { code: 'INTEGRATION_CONFIG_ERROR' });
    }
    const send = provider?.sendTemplate?.bind(provider);
    // Without a connection that can send, every clinic counts as off, so staff send by hand.
    const clinics = runtime.clinics.map((c) => ({ ...c, enabled: c.enabled && Boolean(send) }));

    await withDb(patientUrl, async (db) => {
      const [sync] = await db.execute<{ ready: number }>(
        sql`SELECT app.whatsapp_sync(${JSON.stringify(clinics)}::text::jsonb) AS ready`,
      );
      let ready = sync?.ready ?? 0;
      if (
        clinics.some((c) => c.enabled) &&
        indiaHour >= REMINDER_HOURS.from &&
        indiaHour < REMINDER_HOURS.to
      ) {
        const [plan] = await db.execute<{ added: number }>(
          sql`SELECT app.whatsapp_plan() AS added`,
        );
        ready += plan?.added ?? 0;
      }
      for (let i = 0; ready > 0 && i < MAX_PER_RUN; i += 1) {
        const [m] = await db.execute<{
          message_id: string;
          clinic_name: string;
          phone: string;
          kind: MessageKind;
          language: MessageLanguage;
          details: MessageDetails;
        }>(sql`SELECT * FROM app.whatsapp_claim()`);
        if (!m || !send) break;
        const message = buildMessage({
          kind: m.kind,
          language: m.language,
          clinicName: m.clinic_name,
          details: m.details,
        });
        const outcome = await send(m.phone, message, m.message_id);
        await finishMessage(db, m.message_id, outcome);
        if (outcome.ok) sent += 1;
        // Meta asked us to slow down.
        else if (outcome.retry) break;
      }
    });
  } catch {
    // Database errors can repeat values, so only the fact is logged (T-080).
    safeLog('error', { code: 'WHATSAPP_RUN_FAILED' });
  }
  return sent;
}
