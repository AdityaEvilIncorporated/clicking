// Setting up automatic WhatsApp (T-133): what is done, a test message to the owner's own number,
// and a Super Admin's yes to real messages for exactly the saved keys. Super Admin only.
import { withUser, type Tx } from '@clinic-os/db/client';
import { providerConfigs, systemSettings, whatsappLive } from '@clinic-os/db/schema';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import {
  noticeNamesOutsideIndia,
  type FetchLike,
  type IntegrationEnv,
  type SendOutcome,
} from '@clinic-os/station/integrations';
import { buildMessage, MESSAGE_KINDS, TEMPLATES } from '@clinic-os/station/messaging';
import { and, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { SettingsRouteVariables } from '../settings-routes';
import { writeAudit } from './audit';
import { siteAddress } from './autopay';
import type { IntegrationRouteVariables } from './integrations-shared';
import { fail, handleError, needControlDb } from './shared';

type Variables = SettingsRouteVariables & IntegrationRouteVariables;
type C = Context<{ Variables: Variables }>;

export interface WhatsAppSetupOptions {
  getEnv: (c: C) => IntegrationEnv;
  fetch?: FetchLike;
  /** The consent text; only tests pass another one. */
  notices?: Parameters<typeof noticeNamesOutsideIndia>[0];
}

const SetupSchema = z.strictObject({
  step: z.enum(['business', 'storage', 'webhook', 'texts', 'arrived']),
  done: z.boolean(),
});
const LiveSchema = z.strictObject({ live: z.boolean(), confirm: z.literal(true) });

/** Why real messages can't be allowed yet, in the order to solve it. */
type Blocker = 'no_keys' | 'no_replies' | 'storage' | 'consent_text';
const BLOCKER_WORDS: Record<Blocker, string> = {
  no_keys: 'Save the WhatsApp keys first',
  no_replies: 'Save the app secret and the verify token first. Without them STOP can’t reach Soma',
  storage: 'Tick that the number’s messages are stored in India first',
  consent_text:
    'The consent text must first say that WhatsApp may handle a message outside India for a short time',
};

const TEST_PAUSE = sql`now() - interval '1 minute'`;

async function savedConnection(tx: Tx) {
  const [cfg] = await tx
    .select()
    .from(providerConfigs)
    .where(and(eq(providerConfigs.kind, 'whatsapp'), eq(providerConfigs.enabled, true)));
  if (cfg?.provider_id !== 'meta_cloud' || !cfg.secret_enc) return null;
  const has = (name: string) => Boolean(cfg.secret_hints[name]);
  return {
    version: cfg.version,
    phoneNumberId: String(cfg.settings.phoneNumberId ?? ''),
    replies: has('appSecret') && has('webhookVerifyToken'),
    testNumber: has('testNumbers'),
  };
}
type Connection = Awaited<ReturnType<typeof savedConnection>>;

export function registerWhatsAppSetupRoutes(
  r: Hono<{ Variables: Variables }>,
  opts: WhatsAppSetupOptions,
): void {
  /** What patients agree to says it, and the patient database counts agreements to that text. */
  const consentTextReady = async (c: C) => {
    if (!noticeNamesOutsideIndia(opts.notices)) return false;
    const [row] = await (c
      .get('dbs')
      ?.getDefaultPatientDb()
      .execute<{ version: string }>(sql`SELECT app.consent_notice_version() AS version`) ?? []);
    return row?.version === CONSENT_NOTICE_VERSION;
  };
  const blockersOf = (
    keys: Connection,
    live: typeof whatsappLive.$inferSelect | undefined,
    textReady: boolean,
  ): Blocker[] => [
    ...(keys ? [] : (['no_keys'] as const)),
    ...(keys && !keys.replies ? (['no_replies'] as const) : []),
    ...(keys && live?.india_storage_for === keys.phoneNumberId ? [] : (['storage'] as const)),
    ...(textReady ? [] : (['consent_text'] as const)),
  ];

  r.get('/api/admin/whatsapp', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const textReady = await consentTextReady(c);
      const env = opts.getEnv(c);
      const data = await withUser(needControlDb(c), { userId }, async (tx) => {
        const keys = await savedConnection(tx);
        const [live] = await tx.select().from(whatsappLive);
        const [system] = await tx.select().from(systemSettings);
        const [real] = await tx.execute<{ version: number | null }>(
          sql`SELECT app.whatsapp_real_version() AS version`,
        );
        const isFor = (number: string | null | undefined) =>
          keys !== null && number === keys.phoneNumberId;
        const arrivedNow =
          isFor(live?.test_for) && ['delivered', 'read'].includes(live?.test_status ?? '');
        return {
          real_data: system?.data_mode === 'real',
          connected: keys !== null,
          // Keys in the server's own settings win over the saved ones, and never send real messages.
          server_keys: Boolean(env.WA_PHONE_NUMBER_ID && env.WA_ACCESS_TOKEN),
          real_messages: real?.version != null && textReady,
          blockers: blockersOf(keys, live, textReady),
          setup: {
            webhook_url: siteAddress(c as never, '/api/public/whatsapp/webhook'),
            replies: keys?.replies ?? false,
            test_number: keys?.testNumber ?? false,
            business: live?.business_verified_at != null,
            storage: isFor(live?.india_storage_for),
            webhook: isFor(live?.webhook_seen_for)
              ? 'seen'
              : isFor(live?.webhook_set_for)
                ? 'ticked'
                : null,
            texts: isFor(live?.texts_approved_for),
            arrived: arrivedNow ? 'seen' : isFor(live?.arrived_for) ? 'ticked' : null,
          },
          test:
            live?.test_status && isFor(live.test_for)
              ? { state: live.test_status, reason: live.test_reason, at: live.test_at }
              : null,
        };
      });
      const texts = MESSAGE_KINDS.map((kind) => {
        const { name, blanks, buttonUrl, text } = TEMPLATES[kind];
        return { name, blanks, button_url: buttonUrl ?? null, text };
      });
      return c.json({ ok: true, ...data, texts });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // A step at Meta that Soma can't check. All but the first belong to the number saved now.
  r.put('/api/admin/whatsapp/setup', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { step, done } = SetupSchema.parse(await c.req.json().catch(() => ({})));
      const saved = await withUser(needControlDb(c), { userId }, async (tx) => {
        const keys = await savedConnection(tx);
        if (!keys && step !== 'business') return false;
        const number = keys?.phoneNumberId ?? null;
        const [before] = await tx.select().from(whatsappLive).for('update');
        const doneFor = done ? number : null;
        const change = {
          business: { business_verified_at: done ? sql`now()` : null },
          storage: { india_storage_for: doneFor },
          webhook: { webhook_set_for: doneFor },
          texts: { texts_approved_for: doneFor },
          arrived: { arrived_for: doneFor },
        }[step];
        await tx
          .update(whatsappLive)
          .set({ ...change, updated_by: userId, updated_at: sql`now()` })
          .where(eq(whatsappLive.id, 1));
        const was = {
          business: before?.business_verified_at != null,
          storage: number !== null && before?.india_storage_for === number,
          webhook: number !== null && before?.webhook_set_for === number,
          texts: number !== null && before?.texts_approved_for === number,
          arrived: number !== null && before?.arrived_for === number,
        }[step];
        await writeAudit(tx, {
          actorId: userId,
          action: 'whatsapp.setup_changed',
          target: 'system:whatsapp',
          before: { step, done: was },
          after: { step, done },
        });
        return true;
      });
      if (!saved) return fail(c, 409, 'NO_KEYS', 'Save the WhatsApp keys first');
      // Taking the storage tick away ends the yes, so the senders must not use an older copy.
      c.get('integrationRegistry')?.invalidate();
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // To the first saved test number only. The words are one of the approved texts.
  r.post('/api/admin/whatsapp/test', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const control = needControlDb(c);
      const registry = c.get('integrationRegistry');
      const testId = crypto.randomUUID();
      const started = await withUser(control, { userId }, async (tx) => {
        const keys = await savedConnection(tx);
        if (!keys || !registry) return 'NO_KEYS';
        if (!keys.testNumber) return 'NO_TEST_NUMBER';
        const claimed = await tx
          .update(whatsappLive)
          .set({
            test_id: testId,
            test_for: keys.phoneNumberId,
            test_status: 'waiting',
            test_reason: null,
            test_at: sql`now()`,
            updated_by: userId,
            updated_at: sql`now()`,
          })
          // Two clicks send one message.
          .where(
            sql`${whatsappLive.id} = 1 AND (${whatsappLive.test_status} IS DISTINCT FROM 'waiting' OR ${whatsappLive.test_at} < ${TEST_PAUSE})`,
          )
          .returning({ id: whatsappLive.id });
        if (claimed.length === 0) return 'TEST_RUNNING';
        await writeAudit(tx, {
          actorId: userId,
          action: 'whatsapp.test_sent',
          target: 'system:whatsapp',
          before: null,
          after: { template: TEMPLATES.lab_ready.name },
          details: { config_version: keys.version },
        });
        const [row] = await tx.execute<{ snapshot: never }>(
          sql`SELECT app.runtime_integrations_snapshot() AS snapshot`,
        );
        return row;
      });
      if (started === 'NO_KEYS') return fail(c, 409, started, 'Save the WhatsApp keys first');
      if (started === 'NO_TEST_NUMBER') {
        return fail(c, 409, started, 'Save your own number under Test numbers first');
      }
      if (started === 'TEST_RUNNING') {
        return fail(c, 409, started, 'A test message is on its way. Wait a minute');
      }
      let outcome: SendOutcome | null | undefined;
      try {
        outcome =
          started &&
          (await registry?.sendWhatsAppTest(
            opts.getEnv(c),
            started.snapshot,
            buildMessage({ kind: 'lab_ready', language: 'en', clinicName: 'Soma (test message)' }),
            testId,
            opts.fetch ? { fetch: opts.fetch } : {},
          ));
      } catch {
        outcome = null; // The saved keys can't be read.
      }
      const status = outcome?.ok ? 'sent' : 'failed';
      const reason = outcome?.ok ? null : (outcome?.reason ?? 'keys_unreadable');
      await control.execute(
        sql`SELECT app.whatsapp_test_status(${testId}::uuid, ${status}, ${reason})`,
      );
      return c.json({ ok: true, test: { state: status, reason } });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // The yes to real messages, for exactly the keys saved now. No is always possible.
  r.post('/api/admin/whatsapp/live', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { live } = LiveSchema.parse(await c.req.json().catch(() => ({})));
      const textReady = live && (await consentTextReady(c));
      const blocker = await withUser(needControlDb(c), { userId }, async (tx) => {
        // Holds off a save of other keys until this is written.
        await tx
          .select({ version: providerConfigs.version })
          .from(providerConfigs)
          .where(eq(providerConfigs.kind, 'whatsapp'))
          .for('update');
        const keys = await savedConnection(tx);
        const [before] = await tx.select().from(whatsappLive).for('update');
        const [blocked] = live ? blockersOf(keys, before, textReady) : [];
        if (blocked) return blocked;
        await tx
          .update(whatsappLive)
          .set({
            config_version: live && keys ? keys.version : null,
            updated_by: userId,
            updated_at: sql`now()`,
          })
          .where(eq(whatsappLive.id, 1));
        await writeAudit(tx, {
          actorId: userId,
          action: 'whatsapp.live_changed',
          target: 'system:whatsapp',
          before: { live: before?.config_version != null },
          after: { live },
          details: { config_version: keys?.version ?? null, notice: CONSENT_NOTICE_VERSION },
        });
        return null;
      });
      if (blocker) return fail(c, 409, blocker.toUpperCase(), BLOCKER_WORDS[blocker]);
      c.get('integrationRegistry')?.invalidate();
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
