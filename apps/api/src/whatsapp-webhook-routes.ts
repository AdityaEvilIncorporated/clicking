// WhatsApp (T-053): Meta's callback, and the Super Admin's switch for each clinic.
//
// The callback is public. Every request that isn't proven to come from Meta gets the same empty
// 403, whatever was wrong with it. A proven one always gets 200, also when nothing matched, so it
// can't be used to ask which numbers are known. Repeats change nothing (patient migration 0023).
import { withUser } from '@clinic-os/db/client';
import { clinicWhatsapp } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import {
  DEFAULT_SNAPSHOT,
  type FetchLike,
  type IntegrationEnv,
} from '@clinic-os/station/integrations';
import { parseWebhook, sameSecret, verifySignature } from '@clinic-os/station/messaging';
import { eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { writeAudit } from './admin/audit';
import { fail, handleError, needControlDb, UuidSchema } from './admin/shared';
import { registerWhatsAppSetupRoutes } from './admin/whatsapp';
import type { SettingsRouteVariables } from './settings-routes';
import type { IntegrationRouteVariables } from './admin/integrations-shared';

type Variables = SettingsRouteVariables & IntegrationRouteVariables;
type C = Context<{ Variables: Variables }>;

/** Meta sends at most 3 MB. */
const MAX_BODY_BYTES = 3 * 1024 * 1024;

const SwitchSchema = z.strictObject({
  enabled: z.boolean(),
  monthly_limit: z.number().int().min(0).max(20_000),
});

export interface WhatsAppRouteOptions {
  getEnv: (c: C) => IntegrationEnv;
  fetch?: FetchLike;
}

export function registerWhatsAppRoutes<E extends { Variables: Variables }>(
  app: Hono<E>,
  { getEnv, fetch }: WhatsAppRouteOptions,
): void {
  const r = app as unknown as Hono<{ Variables: Variables }>;
  const refuse = () =>
    new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } });

  const webhookOf = async (c: C) => {
    try {
      const registry = c.get('integrationRegistry');
      const snapshot = c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
      return (await registry?.resolveWhatsAppWebhook(getEnv(c), snapshot)) ?? null;
    } catch {
      return null;
    }
  };

  // Meta calls this once, when the owner saves the address in Meta's webhook page.
  r.get('/api/public/whatsapp/webhook', async (c) => {
    const webhook = await webhookOf(c);
    const challenge = c.req.query('hub.challenge') ?? '';
    if (
      !webhook ||
      c.req.query('hub.mode') !== 'subscribe' ||
      !/^[\w-]{1,200}$/.test(challenge) ||
      !(await sameSecret(c.req.query('hub.verify_token') ?? '', webhook.verifyToken))
    ) {
      return refuse();
    }
    // The set-up list then shows this step as done. Meta gets its answer in any case.
    await c
      .get('dbs')
      ?.control.db.execute(sql`SELECT app.whatsapp_webhook_seen(${webhook.phoneNumberId})`)
      .catch(() => undefined);
    return c.text(challenge, 200, { 'cache-control': 'no-store' });
  });

  r.post('/api/public/whatsapp/webhook', async (c) => {
    const signature = c.req.header('x-hub-signature-256');
    if (!signature || Number(c.req.header('content-length') ?? 0) > MAX_BODY_BYTES) return refuse();
    const webhook = await webhookOf(c);
    const dbs = c.get('dbs');
    if (!webhook || !dbs) return refuse();
    const raw = new Uint8Array(await c.req.arrayBuffer());
    if (raw.byteLength > MAX_BODY_BYTES) return refuse();
    if (!(await verifySignature(webhook.appSecret, raw, signature))) return refuse();

    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return refuse();
    }
    const { statuses, replies } = parseWebhook(body, webhook.phoneNumberId);
    const db = dbs.getDefaultPatientDb();
    // A database failure becomes a 500, and Meta sends the same callback again later.
    for (const reply of replies) {
      await db.execute(
        sql`SELECT app.whatsapp_reply(${reply.phone}, ${reply.userId}, ${reply.stop}, ${reply.at.toISOString()}::timestamptz)`,
      );
    }
    for (const s of statuses) {
      const [row] = await db.execute<{ changed: boolean }>(
        sql`SELECT app.whatsapp_status(${s.messageId}::uuid, ${s.providerMessageId}, ${s.status}, ${s.reason}, ${s.userId}) AS changed`,
      );
      // Not a patient's message: it may be the admin's test message.
      if (!row?.changed && s.messageId) {
        await dbs.control.db.execute(
          sql`SELECT app.whatsapp_test_status(${s.messageId}::uuid, ${s.status}, ${s.reason})`,
        );
      }
    }
    return c.json({ ok: true }, 200, { 'cache-control': 'no-store' });
  });

  registerWhatsAppSetupRoutes(r, { getEnv, ...(fetch ? { fetch } : {}) });

  // ───────────── The switch for each clinic ─────────────

  r.get('/api/admin/clinics/:id/whatsapp', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const [row] = await withUser(needControlDb(c), { userId }, (tx) =>
        tx
          .select({ enabled: clinicWhatsapp.enabled, monthly_limit: clinicWhatsapp.monthly_limit })
          .from(clinicWhatsapp)
          .where(eq(clinicWhatsapp.clinic_id, clinicId.data)),
      );
      return c.json({ ok: true, whatsapp: row ?? { enabled: false, monthly_limit: 1000 } });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/admin/clinics/:id/whatsapp', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const input = SwitchSchema.parse(await c.req.json().catch(() => ({})));
      const whatsapp = await withUser(needControlDb(c), { userId }, async (tx) => {
        const columns = {
          enabled: clinicWhatsapp.enabled,
          monthly_limit: clinicWhatsapp.monthly_limit,
        };
        const [before] = await tx
          .select(columns)
          .from(clinicWhatsapp)
          .where(eq(clinicWhatsapp.clinic_id, clinicId.data))
          .for('update');
        const values = { ...input, updated_by: userId };
        const [after] = await tx
          .insert(clinicWhatsapp)
          .values({ clinic_id: clinicId.data, ...values })
          .onConflictDoUpdate({
            target: clinicWhatsapp.clinic_id,
            set: { ...values, updated_at: sql`now()` },
          })
          .returning(columns);
        await writeAudit(tx, {
          actorId: userId,
          action: 'clinic.whatsapp_updated',
          target: `clinic:${clinicId.data}`,
          before: before ?? { enabled: false },
          after: input,
        });
        return after;
      });
      // The sender picks the change up within 5 minutes.
      return c.json({ ok: true, whatsapp });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
