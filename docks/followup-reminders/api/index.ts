import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicSettings,
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockSubscriptions,
  type DockVariables,
} from '@clinic-os/dock-sdk/server';
import type { OutboxEvent } from '@clinic-os/schemas';
import type { Context } from 'hono';
import { createWaMeProvider } from '@clinic-os/station/integrations';
import { addMessage, latestDeliveries, type EntityDelivery } from '@clinic-os/station/messaging';
import { manifest, settings } from '../manifest';
import {
  addDaysToIsoDate,
  buildReminderMessage,
  CreateReminderInputSchema,
  daysOverdue,
  DispatchReminderInputSchema,
  extractFollowUpReason,
  IdParamSchema,
  maskPhoneNumber,
  QueueFilterSchema,
  resolveFollowUpDueDate,
  sanitizeClinicDisplayName,
  SearchQueueInputSchema,
  todayIstDate,
  UpdateReminderInputSchema,
  type FollowupOutcome,
  type FollowupTrackingSummary,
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
  reason?: string | null;
  returned_encounter_id?: string | null;
  returned_at?: string | null;
  contact_attempts?: number | null;
  last_contacted_at?: string | null;
  last_outcome?: FollowupOutcome | null;
  sent_at: string | null;
  sent_by: string | null;
  created_at: string;
}

interface CountRow {
  [key: string]: unknown;
  due: number;
  overdue: number;
  upcoming: number;
  sent: number;
  skipped: number;
  all: number;
  due_today: number;
  awaiting_return: number;
  returned_30d: number;
  total_due_30d: number;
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

function toQueueItem(
  row: ReminderDbRow,
  today: string,
  clinicName: string,
  message?: EntityDelivery,
): ReminderQueueItem {
  const dueDate = String(row.due_date).slice(0, 10);
  const language: ReminderLanguage = row.language === 'hi' ? 'hi' : 'en';
  const isOpen = row.status === 'pending' || row.status === 'sent';
  const isOverdue = isOpen && dueDate < today;
  const lateDays = isOverdue ? daysOverdue(dueDate, today) : 0;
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
    days_overdue: lateDays,
    reason: row.reason ?? null,
    returned_encounter_id: row.returned_encounter_id ?? null,
    returned_at: row.returned_at ?? null,
    contact_attempts: Number(row.contact_attempts ?? 0),
    last_contacted_at: row.last_contacted_at ?? null,
    last_outcome: row.last_outcome ?? null,
    message_preview: buildReminderMessage({ language, dueDate, clinicName }),
    // A message about an earlier date says nothing about this one.
    delivery:
      message?.details.date === dueDate ? { state: message.state, reason: message.reason } : null,
    sent_at: row.sent_at,
    sent_by: row.sent_by,
    created_at: row.created_at,
  };
}

/** No decision means no, and so does an agreement to an older notice (patient migration 0027). */
async function fetchLatestWhatsappConsent(
  tx: Tx,
  clinicId: string,
  patientId: string,
): Promise<{ granted: boolean; language: ReminderLanguage }> {
  const [row] = await tx.execute<ConsentLookupRow>(sql`
    SELECT agreed AS granted, language
      FROM app.latest_consent(${clinicId}::uuid, ${patientId}::uuid, 'whatsapp_rx')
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
             (SELECT c.agreed FROM app.latest_consent(i.clinic_id, i.patient_id, 'whatsapp_rx') c),
             false
           ) AS consent_granted,
           i.reason,
           i.returned_encounter_id,
           i.returned_at::text AS returned_at,
           i.contact_attempts,
           i.last_contacted_at::text AS last_contacted_at,
           i.last_outcome,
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
  const reason = extractFollowUpReason(rx.structured_rx);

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
      consent_granted,
      reason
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
      ${consent.granted},
      ${reason}
    )
    ON CONFLICT (clinic_id, prescription_id) WHERE prescription_id IS NOT NULL DO UPDATE
      SET due_date = CASE
            WHEN dk_followup_reminders_items.status = 'pending' THEN EXCLUDED.due_date
            ELSE dk_followup_reminders_items.due_date
          END,
          reason = COALESCE(EXCLUDED.reason, dk_followup_reminders_items.reason),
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
  const deliveryFor = async (tx: Tx, id: string) =>
    (await latestDeliveries(tx, 'followup_reminder', [id])).get(id);
  const nowFn = deps.now ?? (() => new Date());

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    const queue = async (c: Context<{ Variables: DockVariables }>, search: string) => {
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

      const rawSearch = search.trim();
      const searchLike = rawSearch ? `%${rawSearch.replace(/[\\%_]/g, '\\$&')}%` : null;
      const searchDigits = /^\d{4}$/.test(rawSearch) ? rawSearch : null;

      const filter = parsedFilter.data;
      const today = todayIstDate(nowFn());

      const { counts, tracking, rows, config, deliveries } = await clinicTx(c, async (tx) => {
        await tx.execute(sql`SELECT dk_followup_reminders_ingest(${ctx.clinicId}::uuid)`);
        const [agg] = await tx.execute<CountRow>(sql`
            SELECT count(*) FILTER (WHERE status = 'pending' AND due_date <= ${today}::date)::int AS due,
                   count(*) FILTER (WHERE status IN ('pending', 'sent') AND due_date < ${today}::date)::int AS overdue,
                   count(*) FILTER (WHERE status = 'pending' AND due_date > ${today}::date)::int AS upcoming,
                   count(*) FILTER (WHERE status = 'sent')::int AS sent,
                   count(*) FILTER (WHERE status IN ('dismissed', 'completed'))::int AS skipped,
                   count(*)::int AS all,
                   count(*) FILTER (WHERE status = 'pending' AND due_date = ${today}::date)::int AS due_today,
                   count(*) FILTER (WHERE status = 'sent' AND due_date >= ${today}::date)::int AS awaiting_return,
                   count(*) FILTER (
                     WHERE returned_at IS NOT NULL
                       AND status <> 'dismissed'
                       AND due_date BETWEEN (${today}::date - 29) AND ${today}::date
                   )::int AS returned_30d,
                   count(*) FILTER (
                     WHERE status <> 'dismissed'
                       AND due_date BETWEEN (${today}::date - 29) AND ${today}::date
                   )::int AS total_due_30d
              FROM dk_followup_reminders_items
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND (${patientId}::uuid IS NULL OR patient_id = ${patientId}::uuid)
          `);

        const statusClause =
          filter === 'due'
            ? sql`i.status = 'pending' AND i.due_date <= ${today}::date`
            : filter === 'overdue'
              ? sql`i.status IN ('pending', 'sent') AND i.due_date < ${today}::date`
              : filter === 'upcoming'
                ? sql`i.status = 'pending' AND i.due_date > ${today}::date`
                : filter === 'sent'
                  ? sql`i.status = 'sent'`
                  : filter === 'skipped'
                    ? sql`i.status IN ('dismissed', 'completed')`
                    : sql`true`;

        const searchClause = searchLike
          ? sql`AND (p.full_name ILIKE ${searchLike} ESCAPE '\\' OR (${searchDigits}::text IS NOT NULL AND right(regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g'), 4) = ${searchDigits}))`
          : sql``;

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
             (SELECT c.agreed FROM app.latest_consent(i.clinic_id, i.patient_id, 'whatsapp_rx') c),
             false
           ) AS consent_granted,
                   i.reason,
                   i.returned_encounter_id,
                   i.returned_at::text AS returned_at,
                   i.contact_attempts,
                   i.last_contacted_at::text AS last_contacted_at,
                   i.last_outcome,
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
               ${searchClause}
             ORDER BY
               CASE WHEN i.status = 'pending' THEN 0 WHEN i.status = 'sent' THEN 1 ELSE 2 END ASC,
               i.due_date ASC,
               i.created_at DESC
             LIMIT 100
          `);

        const computedCounts: QueueCounts = {
          due: agg?.due ?? 0,
          overdue: agg?.overdue ?? 0,
          upcoming: agg?.upcoming ?? 0,
          sent: agg?.sent ?? 0,
          skipped: agg?.skipped ?? 0,
          all: agg?.all ?? 0,
        };

        const returned30d = agg?.returned_30d ?? 0;
        const totalDue30d = agg?.total_due_30d ?? 0;
        const computedTracking: FollowupTrackingSummary = {
          due_today: agg?.due_today ?? 0,
          overdue: agg?.overdue ?? 0,
          awaiting_return: agg?.awaiting_return ?? 0,
          returned_30d: returned30d,
          total_due_30d: totalDue30d,
          return_rate_pct: totalDue30d > 0 ? Math.round((returned30d / totalDue30d) * 100) : null,
        };

        const config = await configOf(tx, ctx.clinicId);
        const deliveries = await latestDeliveries(
          tx,
          'followup_reminder',
          list.map((row) => row.id),
        );
        return {
          counts: computedCounts,
          tracking: computedTracking,
          rows: list,
          config,
          deliveries,
        };
      });

      return c.json({
        ok: true,
        today,
        filter,
        counts,
        tracking,
        clinic_name: config.clinicName,
        default_due_date: addDaysToIsoDate(today, config.followUpDays),
        items: rows.map((row) =>
          toQueueItem(row, today, config.clinicName, deliveries.get(row.id)),
        ),
      });
    };

    r.get('/queue', requireRole('owner', 'doctor', 'receptionist', 'nurse'), (c) => queue(c, ''));

    // The name travels in the body: addresses end up in logs and browser history (T-080).
    r.post('/queue/search', requireRole('owner', 'doctor', 'receptionist', 'nurse'), async (c) => {
      const body = SearchQueueInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      return queue(c, body.data.q);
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
        const reason = input.reason?.trim() ? input.reason.trim().slice(0, 160) : null;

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
              consent_granted,
              reason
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
              ${consent.granted},
              ${reason}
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

        if (mode !== 'wa_me') {
          // The sender takes it from here. The key is the one the automatic reminder has, so the
          // patient gets one message about this date whoever asks first.
          const added = await clinicTx(c, (tx) =>
            addMessage(tx, {
              kind: 'followup_reminder',
              entityId: lookup.id,
              patientId: lookup.patient_id,
              language,
              details: { date: dueDate },
              key: `followup_reminder:${lookup.id}:${dueDate}`,
            }),
          );
          if (added.outcome === 'ok' || added.outcome === 'already') {
            const item = await clinicTx(c, async (tx) => {
              const row = await fetchReminderRow(tx, ctx.clinicId, lookup.id);
              return row && toQueueItem(row, today, clinicName, await deliveryFor(tx, lookup.id));
            });
            if (!item) return c.json({ error: 'reminder_not_found' }, 404);
            return c.json({
              ok: true,
              item,
              channel: 'meta_cloud',
              language,
              message_preview: message,
            });
          }
          if (added.outcome === 'no_consent') {
            return c.json({ error: 'whatsapp_consent_required' }, 403);
          }
          if (added.outcome === 'opted_out') return c.json({ error: 'whatsapp_opted_out' }, 409);
          if (added.outcome === 'unknown') return c.json({ error: 'may_have_arrived' }, 409);
          if (mode === 'meta_cloud') return c.json({ error: 'meta_cloud_not_configured' }, 503);
          // Automatic sending is off or used up for this month: by hand.
        }
        const channel: ReminderChannel = 'wa_me';
        const waMeUrl = createWaMeProvider('91').createShareLink(phone, message);

        const updated = await clinicTx(c, async (tx) => {
          const [row] = await tx.execute<{ id: string }>(sql`
            UPDATE dk_followup_reminders_items
               SET status = 'sent',
                   channel = ${channel},
                   language = ${language},
                   consent_granted = ${consentGranted},
                   contact_attempts = contact_attempts + 1,
                   last_contacted_at = now(),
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

          const itemRow = await fetchReminderRow(tx, ctx.clinicId, parsedId.data);
          if (!itemRow) return null;
          return { row: itemRow, delivery: await deliveryFor(tx, parsedId.data) };
        });

        if (!updated) return c.json({ error: 'reminder_not_found' }, 404);

        return c.json({
          ok: true,
          item: toQueueItem(updated.row, today, clinicName, updated.delivery),
          channel,
          language,
          message_preview: message,
          wa_me_url: waMeUrl,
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

        const existingDueDate = String(existing.due_date).slice(0, 10);
        const nextDueDate = patch.due_date ?? existingDueDate;
        const dateChanged = patch.due_date !== undefined && patch.due_date !== existingDueDate;
        const reopenOnReschedule =
          dateChanged &&
          patch.status === undefined &&
          (existing.status === 'sent' || existing.status === 'dismissed');
        const nextStatus = patch.status ?? (reopenOnReschedule ? 'pending' : existing.status);
        const nextLanguage = patch.language ?? (existing.language === 'hi' ? 'hi' : 'en');
        const nextReason =
          patch.reason === undefined
            ? (existing.reason ?? null)
            : patch.reason?.trim()
              ? patch.reason.trim().slice(0, 160)
              : null;
        const nextOutcome =
          patch.outcome !== undefined
            ? patch.outcome
            : reopenOnReschedule
              ? ('rescheduled' as const)
              : (existing.last_outcome ?? null);
        const recordAttempt = patch.outcome !== undefined && patch.outcome !== null;

        await tx.execute(sql`
            UPDATE dk_followup_reminders_items
               SET status = ${nextStatus},
                   due_date = ${nextDueDate}::date,
                   language = ${nextLanguage},
                   reason = ${nextReason},
                   last_outcome = ${nextOutcome},
                   contact_attempts = CASE WHEN ${recordAttempt} THEN contact_attempts + 1 ELSE contact_attempts END,
                   last_contacted_at = CASE WHEN ${recordAttempt} THEN now() ELSE last_contacted_at END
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
                ...(patch.outcome !== undefined ? { outcome: patch.outcome } : {}),
                ...(reopenOnReschedule && patch.outcome === undefined
                  ? { outcome: 'rescheduled' }
                  : {}),
              })}::text::jsonb
            )
          `);

        const row = await fetchReminderRow(tx, ctx.clinicId, parsedId.data);
        return row
          ? {
              row,
              delivery: await deliveryFor(tx, row.id),
              ...(await configOf(tx, ctx.clinicId)),
            }
          : null;
      });

      if (!updated) return c.json({ error: 'reminder_not_found' }, 404);
      return c.json({
        ok: true,
        item: toQueueItem(updated.row, today, updated.clinicName, updated.delivery),
      });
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
