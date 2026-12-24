import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicSettings,
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import type { OutboxEvent } from '@clinic-os/schemas';
import {
  createMetaCloudWhatsAppProvider,
  createWaMeProvider,
  WhatsAppError,
  type WhatsAppProvider,
} from '@clinic-os/station/integrations';
import type { Context } from 'hono';
import { manifest, settings } from '../manifest';
import {
  addDaysToIsoDate,
  buildReminderMessage,
  CreateReminderInputSchema,
  DispatchReminderInputSchema,
  IdParamSchema,
  maskPhoneNumber,
  QueueFilterSchema,
  resolveFollowUpDueDate,
  sanitizeClinicDisplayName,
  todayIstDate,
  UpdateReminderInputSchema,
  type QueueCounts,
  type ReminderChannel,
  type ReminderLanguage,
  type ReminderQueueItem,
  type ReminderStatus,
} from './schemas';

export type ClinicTxForClinic = <T>(
  clinicId: string,
  actorUserId: string,
  fn: (tx: Tx) => Promise<T>,
) => Promise<T>;

export interface FollowupRemindersApiDeps {
  /** Override WhatsApp transport resolution (defaults to env-based Meta Cloud or `wa.me`). */
  resolveWhatsAppProvider?: (c: Context<DockEnv>) => Promise<WhatsAppProvider>;
  /** Override current clock for deterministic IST date boundary tests. */
  now?: () => Date;
  /** Default display name for reminder messages (non-PHI). */
  clinicDisplayName?: string;
}

interface ReminderDbRow {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  patient_id: string;
  patient_name: string;
  patient_phone: string | null;
  encounter_id: string | null;
  prescription_id: string | null;
  due_date: string;
  language: ReminderLanguage;
  status: ReminderStatus;
  channel: ReminderChannel;
  consent_granted: boolean;
  sent_at: string | null;
  sent_by: string | null;
  created_at: string;
}

interface CountRow {
  [key: string]: unknown;
  due: number;
  upcoming: number;
  sent: number;
  skipped: number;
  all: number;
}

interface PrescriptionLookupRow {
  [key: string]: unknown;
  id: string;
  encounter_id: string;
  structured_rx: unknown;
  approved_at: string | null;
  created_at: string;
}

interface ConsentLookupRow {
  [key: string]: unknown;
  granted: boolean;
  language: ReminderLanguage;
}

function readEnvString(c: Context<DockEnv>, key: string): string {
  const rawEnv = c.env as Record<string, unknown> | undefined;
  const val = rawEnv?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

function defaultResolveWhatsAppProvider(c: Context<DockEnv>): Promise<WhatsAppProvider> {
  const phoneNumberId = readEnvString(c, 'WA_PHONE_NUMBER_ID');
  const accessToken = readEnvString(c, 'WA_ACCESS_TOKEN');
  if (phoneNumberId && accessToken) {
    return Promise.resolve(createMetaCloudWhatsAppProvider({ phoneNumberId, accessToken }));
  }
  return Promise.resolve(createWaMeProvider('91'));
}

function toQueueItem(row: ReminderDbRow, today: string, clinicName: string): ReminderQueueItem {
  const dueDate = String(row.due_date).slice(0, 10);
  const language: ReminderLanguage = row.language === 'hi' ? 'hi' : 'en';
  const isOverdue = row.status === 'pending' && dueDate < today;
  return {
    id: row.id,
    clinic_id: row.clinic_id,
    patient_id: row.patient_id,
    patient_name: row.patient_name,
    patient_phone_masked: maskPhoneNumber(row.patient_phone),
    encounter_id: row.encounter_id,
    prescription_id: row.prescription_id,
    due_date: dueDate,
    language,
    status: row.status,
    channel: row.channel,
    consent_granted: row.consent_granted,
    is_overdue: isOverdue,
    message_preview: buildReminderMessage({ language, dueDate, clinicName }),
    sent_at: row.sent_at,
    sent_by: row.sent_by,
    created_at: row.created_at,
  };
}

async function fetchLatestWhatsappConsent(
  tx: Tx,
  clinicId: string,
  patientId: string,
): Promise<{ granted: boolean; language: ReminderLanguage }> {
  const [row] = await tx.execute<ConsentLookupRow>(sql`
    SELECT granted, language
      FROM consents
     WHERE clinic_id = ${clinicId}::uuid
       AND patient_id = ${patientId}::uuid
       AND purpose = 'whatsapp_rx'
     ORDER BY recorded_at DESC, id DESC
     LIMIT 1
  `);
  return {
    granted: row?.granted === true,
    language: row?.language === 'hi' ? 'hi' : 'en',
  };
}

async function fetchReminderRow(
  tx: Tx,
  clinicId: string,
  reminderId: string,
): Promise<ReminderDbRow | null> {
  const [row] = await tx.execute<ReminderDbRow>(sql`
    SELECT i.id,
           i.clinic_id,
           i.patient_id,
           p.full_name AS patient_name,
           p.phone AS patient_phone,
           i.encounter_id,
           i.prescription_id,
           i.due_date::text AS due_date,
           i.language,
           i.status,
           i.channel,
           COALESCE(
             (
               SELECT c.granted
                 FROM consents c
                WHERE c.clinic_id = i.clinic_id
                  AND c.patient_id = i.patient_id
                  AND c.purpose = 'whatsapp_rx'
                ORDER BY c.recorded_at DESC, c.id DESC
                LIMIT 1
             ),
             i.consent_granted
           ) AS consent_granted,
           i.sent_at::text AS sent_at,
           i.sent_by,
           i.created_at::text AS created_at
      FROM dk_followup_reminders_items i
      JOIN patients p
        ON p.clinic_id = i.clinic_id
       AND p.id = i.patient_id
     WHERE i.clinic_id = ${clinicId}::uuid
       AND i.id = ${reminderId}::uuid
     LIMIT 1
  `);
  return row ?? null;
}

export interface IngestRxApprovedResult {
  enqueued: boolean;
  inserted: boolean;
  id: string | null;
  dueDate: string | null;
  consentGranted: boolean;
  language: ReminderLanguage;
}

/**
 * Port 1 `rx.approved` handler executed inside the clinic's RLS transaction:
 * inspects `prescriptions.structured_rx.follow_up` + latest `whatsapp_rx` consent,
 * and idempotently upserts `dk_followup_reminders_items` when a follow-up date/offset exists.
 */
export async function ingestRxApprovedEvent(
  tx: Tx,
  event: Extract<OutboxEvent, { type: 'rx.approved' }>,
): Promise<IngestRxApprovedResult> {
  const [rx] = await tx.execute<PrescriptionLookupRow>(sql`
    SELECT id, encounter_id, structured_rx, approved_at::text AS approved_at, created_at::text AS created_at
      FROM prescriptions
     WHERE clinic_id = ${event.clinic_id}::uuid
       AND id = ${event.payload.prescription_id}::uuid
     LIMIT 1
  `);
  if (!rx) {
    return {
      enqueued: false,
      inserted: false,
      id: null,
      dueDate: null,
      consentGranted: false,
      language: 'en',
    };
  }

  const dueDate = resolveFollowUpDueDate(rx.structured_rx, rx.approved_at ?? event.occurred_at);
  if (!dueDate) {
    return {
      enqueued: false,
      inserted: false,
      id: null,
      dueDate: null,
      consentGranted: false,
      language: 'en',
    };
  }

  const consent = await fetchLatestWhatsappConsent(tx, event.clinic_id, event.payload.patient_id);

  const [upserted] = await tx.execute<{ id: string; inserted: boolean }>(sql`
    INSERT INTO dk_followup_reminders_items (
      clinic_id,
      patient_id,
      encounter_id,
      prescription_id,
      due_date,
      language,
      status,
      channel,
      consent_granted
    )
    VALUES (
      ${event.clinic_id}::uuid,
      ${event.payload.patient_id}::uuid,
      ${event.payload.encounter_id}::uuid,
      ${event.payload.prescription_id}::uuid,
      ${dueDate}::date,
      ${consent.language},
      'pending',
      'wa_me',
      ${consent.granted}
    )
    ON CONFLICT (clinic_id, prescription_id) WHERE prescription_id IS NOT NULL DO UPDATE
      SET due_date = CASE
            WHEN dk_followup_reminders_items.status = 'pending' THEN EXCLUDED.due_date
            ELSE dk_followup_reminders_items.due_date
          END,
          consent_granted = EXCLUDED.consent_granted
    RETURNING id, (xmax = 0) AS inserted
  `);

  if (!upserted) {
    return {
      enqueued: false,
      inserted: false,
      id: null,
      dueDate: null,
      consentGranted: consent.granted,
      language: consent.language,
    };
  }

  if (upserted.inserted) {
    await tx.execute(sql`
      INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
      VALUES (
        ${event.clinic_id}::uuid,
        coalesce(app.current_user_id(), ${event.payload.approved_by}::uuid),
        'followup_reminder.enqueued',
        'prescription',
        ${event.payload.prescription_id}::uuid,
        ${JSON.stringify({
          reminder_id: upserted.id,
          due_date: dueDate,
          language: consent.language,
          consent_granted: consent.granted,
        })}::text::jsonb
      )
    `);
  }

  return {
    enqueued: true,
    inserted: upserted.inserted,
    id: upserted.id,
    dueDate,
    consentGranted: consent.granted,
    language: consent.language,
  };
}

export function createFollowupRemindersApi(deps: FollowupRemindersApiDeps = {}) {
  const configOf = async (tx: Tx, clinicId: string) => {
    const cfg = await clinicSettings(tx, clinicId, manifest.id, settings);
    return {
      clinicName: sanitizeClinicDisplayName(deps.clinicDisplayName ?? cfg.clinic_display_name),
      followUpDays: cfg.default_follow_up_days,
    };
  };
  const resolveWa = deps.resolveWhatsAppProvider ?? defaultResolveWhatsAppProvider;
  const nowFn = deps.now ?? (() => new Date());

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/queue', requireRole('owner', 'doctor', 'receptionist', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const rawFilter = c.req.query('filter') ?? 'due';
      const parsedFilter = QueueFilterSchema.safeParse(rawFilter);
      if (!parsedFilter.success) return c.json({ error: 'invalid_filter' }, 400);

      const rawPatientId = c.req.query('patient_id');
      let patientId: string | null = null;
      if (rawPatientId !== undefined && rawPatientId !== '') {
        const parsedPatient = IdParamSchema.safeParse(rawPatientId);
        if (!parsedPatient.success) return c.json({ error: 'invalid_patient_id' }, 400);
        patientId = parsedPatient.data;
      }

      const filter = parsedFilter.data;
      const today = todayIstDate(nowFn());

      const { counts, rows, config } = await clinicTx(c, async (tx) => {
        const [agg] = await tx.execute<CountRow>(sql`
            SELECT count(*) FILTER (WHERE status = 'pending' AND due_date <= ${today}::date)::int AS due,
                   count(*) FILTER (WHERE status = 'pending' AND due_date > ${today}::date)::int AS upcoming,
                   count(*) FILTER (WHERE status = 'sent')::int AS sent,
                   count(*) FILTER (WHERE status IN ('dismissed', 'completed'))::int AS skipped,
                   count(*)::int AS all
              FROM dk_followup_reminders_items
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND (${patientId}::uuid IS NULL OR patient_id = ${patientId}::uuid)
          `);

        const statusClause =
          filter === 'due'
            ? sql`i.status = 'pending' AND i.due_date <= ${today}::date`
            : filter === 'upcoming'
              ? sql`i.status = 'pending' AND i.due_date > ${today}::date`
              : filter === 'sent'
                ? sql`i.status = 'sent'`
                : filter === 'skipped'
                  ? sql`i.status IN ('dismissed', 'completed')`
                  : sql`true`;

        const list = await tx.execute<ReminderDbRow>(sql`
            SELECT i.id,
                   i.clinic_id,
                   i.patient_id,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   i.encounter_id,
                   i.prescription_id,
                   i.due_date::text AS due_date,
                   i.language,
                   i.status,
                   i.channel,
                   COALESCE(
                     (
                       SELECT c.granted
                         FROM consents c
                        WHERE c.clinic_id = i.clinic_id
                          AND c.patient_id = i.patient_id
                          AND c.purpose = 'whatsapp_rx'
                        ORDER BY c.recorded_at DESC, c.id DESC
                        LIMIT 1
                     ),
                     i.consent_granted
                   ) AS consent_granted,
                   i.sent_at::text AS sent_at,
                   i.sent_by,
                   i.created_at::text AS created_at
              FROM dk_followup_reminders_items i
              JOIN patients p
                ON p.clinic_id = i.clinic_id
               AND p.id = i.patient_id
             WHERE i.clinic_id = ${ctx.clinicId}::uuid
               AND (${patientId}::uuid IS NULL OR i.patient_id = ${patientId}::uuid)
               AND ${statusClause}
             ORDER BY
               CASE WHEN i.status = 'pending' THEN 0 ELSE 1 END ASC,
               i.due_date ASC,
               i.created_at DESC
             LIMIT 100
          `);

        const computedCounts: QueueCounts = {
          due: agg?.due ?? 0,
          upcoming: agg?.upcoming ?? 0,
          sent: agg?.sent ?? 0,
          skipped: agg?.skipped ?? 0,
          all: agg?.all ?? 0,
        };

        const config = await configOf(tx, ctx.clinicId);
        return { counts: computedCounts, rows: list, config };
      });

      return c.json({
        ok: true,
        today,
        filter,
        counts,
        default_due_date: addDaysToIsoDate(today, config.followUpDays),
        items: rows.map((row) => toQueueItem(row, today, config.clinicName)),
      });
    });

    r.post('/items', requireRole('owner', 'doctor', 'receptionist', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const body = CreateReminderInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const today = todayIstDate(nowFn());
      const input = body.data;

      const created = await clinicTx(c, async (tx) => {
        const [pat] = await tx.execute<{ id: string }>(sql`
            SELECT id
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${input.patient_id}::uuid
             LIMIT 1
          `);
        if (!pat) return { kind: 'patient_not_found' as const };

        if (input.encounter_id) {
          const [enc] = await tx.execute<{ id: string }>(sql`
              SELECT id
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${input.encounter_id}::uuid
                 AND patient_id = ${input.patient_id}::uuid
               LIMIT 1
            `);
          if (!enc) return { kind: 'encounter_not_found' as const };
        }

        if (input.prescription_id) {
          const [rx] = await tx.execute<{ id: string }>(sql`
              SELECT id
                FROM prescriptions
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${input.prescription_id}::uuid
               LIMIT 1
            `);
          if (!rx) return { kind: 'prescription_not_found' as const };
        }

        const consent = await fetchLatestWhatsappConsent(tx, ctx.clinicId, input.patient_id);

        const [inserted] = await tx.execute<{ id: string }>(sql`
            INSERT INTO dk_followup_reminders_items (
              clinic_id,
              patient_id,
              encounter_id,
              prescription_id,
              due_date,
              language,
              status,
              channel,
              consent_granted
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${input.patient_id}::uuid,
              ${input.encounter_id ?? null}::uuid,
              ${input.prescription_id ?? null}::uuid,
              ${input.due_date}::date,
              ${input.language},
              'pending',
              ${input.channel},
              ${consent.granted}
            )
            RETURNING id
          `);
        if (!inserted) throw new Error('insert followup reminder returned no row');

        await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'followup_reminder.created',
              'followup_reminder',
              ${inserted.id}::uuid,
              ${JSON.stringify({
                due_date: input.due_date,
                language: input.language,
                channel: input.channel,
                consent_granted: consent.granted,
              })}::text::jsonb
            )
          `);

        const row = await fetchReminderRow(tx, ctx.clinicId, inserted.id);
        const { clinicName } = await configOf(tx, ctx.clinicId);
        return { kind: 'created' as const, row, clinicName };
      });

      if (created.kind === 'patient_not_found') {
        return c.json({ error: 'patient_not_found' }, 404);
      }
      if (created.kind === 'encounter_not_found') {
        return c.json({ error: 'encounter_not_found' }, 404);
      }
      if (created.kind === 'prescription_not_found') {
        return c.json({ error: 'prescription_not_found' }, 404);
      }
      if (!created.row) {
        return c.json({ error: 'reminder_not_found' }, 404);
      }

      return c.json({ ok: true, item: toQueueItem(created.row, today, created.clinicName) }, 201);
    });

    r.post(
      '/items/:id/dispatch',
      requireRole('owner', 'doctor', 'receptionist', 'nurse'),
      checkMeter(manifest, 'reminders_sent'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const parsedId = IdParamSchema.safeParse(c.req.param('id'));
        if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

        const rawBody: unknown = await c.req.json().catch(() => ({}));
        const parsedBody = DispatchReminderInputSchema.safeParse(rawBody);
        if (!parsedBody.success) return c.json({ error: 'invalid_body' }, 400);

        const { mode, language: requestedLanguage } = parsedBody.data;
        const today = todayIstDate(nowFn());

        const lookup = await clinicTx(c, async (tx) => {
          const row = await fetchReminderRow(tx, ctx.clinicId, parsedId.data);
          return row ? { ...row, ...(await configOf(tx, ctx.clinicId)) } : null;
        });

        if (!lookup) return c.json({ error: 'reminder_not_found' }, 404);
        if (lookup.status === 'dismissed' || lookup.status === 'completed') {
          return c.json({ error: 'reminder_not_sendable' }, 409);
        }

        const consentGranted = lookup.consent_granted === true;
        // Enforce whatsapp_rx consent gate unless staff explicitly requests a manual wa.me link.
        if (!consentGranted && mode !== 'wa_me') {
          return c.json({ error: 'whatsapp_consent_required' }, 403);
        }

        const { clinicName } = lookup;
        const language: ReminderLanguage =
          requestedLanguage ?? (lookup.language === 'hi' ? 'hi' : 'en');
        const dueDate = String(lookup.due_date).slice(0, 10);
        const message = buildReminderMessage({ language, dueDate, clinicName });
        const phone = lookup.patient_phone ?? '';

        const provider = await resolveWa(c);
        let channel: ReminderChannel = 'wa_me';
        let waMeUrl: string | undefined;
        let providerMessageId: string | undefined;

        const useMetaCloud =
          mode === 'meta_cloud' || (mode === 'auto' && provider.kind === 'meta_cloud');

        if (useMetaCloud) {
          if (provider.kind !== 'meta_cloud' || !provider.sendText) {
            return c.json({ error: 'meta_cloud_not_configured' }, 503);
          }
          try {
            const sent = await provider.sendText(phone, message);
            channel = 'meta_cloud';
            providerMessageId = sent.messageId;
          } catch (err) {
            if (err instanceof WhatsAppError) {
              return c.json({ error: 'whatsapp_dispatch_failed' }, 502);
            }
            return c.json({ error: 'whatsapp_dispatch_failed' }, 502);
          }
        } else {
          const waMeProvider = provider.kind === 'wa_me' ? provider : createWaMeProvider('91');
          channel = 'wa_me';
          waMeUrl = waMeProvider.createShareLink(phone, message);
        }

        const updated = await clinicTx(c, async (tx) => {
          const [row] = await tx.execute<{ id: string }>(sql`
            UPDATE dk_followup_reminders_items
               SET status = 'sent',
                   channel = ${channel},
                   language = ${language},
                   consent_granted = ${consentGranted},
                   sent_at = now(),
                   sent_by = ${ctx.userId}::uuid
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${parsedId.data}::uuid
            RETURNING id
          `);
          if (!row) return null;

          // Zero-PII audit log: never store patient name, phone, message text, or clinical fields.
          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'followup_reminder.dispatched',
              'followup_reminder',
              ${parsedId.data}::uuid,
              ${JSON.stringify({
                channel,
                language,
                consent_granted: consentGranted,
                manual_wa_me: !consentGranted && channel === 'wa_me',
              })}::text::jsonb
            )
          `);

          return fetchReminderRow(tx, ctx.clinicId, parsedId.data);
        });

        if (!updated) return c.json({ error: 'reminder_not_found' }, 404);

        return c.json({
          ok: true,
          item: toQueueItem(updated, today, clinicName),
          channel,
          language,
          message_preview: message,
          ...(waMeUrl ? { wa_me_url: waMeUrl } : {}),
          ...(providerMessageId ? { provider_message_id: providerMessageId } : {}),
        });
      },
    );

    r.patch('/items/:id', requireRole('owner', 'doctor', 'receptionist', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedId = IdParamSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

      const parsedBody = UpdateReminderInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsedBody.success) return c.json({ error: 'invalid_body' }, 400);

      const patch = parsedBody.data;
      const today = todayIstDate(nowFn());

      const updated = await clinicTx(c, async (tx) => {
        const existing = await fetchReminderRow(tx, ctx.clinicId, parsedId.data);
        if (!existing) return null;

        const nextStatus = patch.status ?? existing.status;
        const nextDueDate = patch.due_date ?? String(existing.due_date).slice(0, 10);
        const nextLanguage = patch.language ?? (existing.language === 'hi' ? 'hi' : 'en');

        await tx.execute(sql`
            UPDATE dk_followup_reminders_items
               SET status = ${nextStatus},
                   due_date = ${nextDueDate}::date,
                   language = ${nextLanguage}
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${parsedId.data}::uuid
          `);

        await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'followup_reminder.updated',
              'followup_reminder',
              ${parsedId.data}::uuid,
              ${JSON.stringify({
                status: nextStatus,
                due_date: nextDueDate,
                language: nextLanguage,
              })}::text::jsonb
            )
          `);

        const row = await fetchReminderRow(tx, ctx.clinicId, parsedId.data);
        return row ? { row, ...(await configOf(tx, ctx.clinicId)) } : null;
      });

      if (!updated) return c.json({ error: 'reminder_not_found' }, 404);
      return c.json({ ok: true, item: toQueueItem(updated.row, today, updated.clinicName) });
    });
  });
}

export const api = createFollowupRemindersApi();

/**
 * Port 1 factory: creates the `rx.approved` subscriber bound to a clinic-scoped transaction runner.
 * Event payloads carry IDs only (zero PII).
 */
export function createFollowupRemindersSubscriptions(
  runClinicTx?: ClinicTxForClinic,
): DockSubscriptions {
  return {
    'rx.approved': async (event) => {
      if (!runClinicTx) return;
      await runClinicTx(event.clinic_id, event.payload.approved_by, (tx) =>
        ingestRxApprovedEvent(tx, event),
      );
    },
  };
}

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = createFollowupRemindersSubscriptions();
