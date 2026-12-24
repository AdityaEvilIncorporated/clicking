import {
  clinicSettings,
  clinicTx,
  defineDockApi,
  publish,
  requireFrontDesk,
  sql,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { notifyClinic, type RealtimeSelectionEnv } from '@clinic-os/station/realtime';
import {
  AskedConsentSchema,
  CONSENT_NOTICE_VERSION,
  type AskedConsent,
  type ConsentAnswer,
} from '@clinic-os/schemas';
import type { Context } from 'hono';
import { z } from 'zod';
import { manifest, settings } from '../manifest';
import { checkinBaseUrl } from './checkin-link';
import {
  CandidateSearchSchema,
  CHECKIN_NUMBER_PREFIX,
  ConfirmSubmissionInputSchema,
  formatQueueToken,
  maskPhoneLast4,
} from './schemas';

type Sex = 'male' | 'female' | 'other';
type SubmissionStatus = 'unverified' | 'confirmed' | 'dismissed';

interface SubmissionRow {
  [key: string]: unknown;
  id: string;
  status: SubmissionStatus;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  phone: string;
  symptom_chip: string | null;
  consent_whatsapp: boolean;
  consent_ambient: boolean;
  language: 'en' | 'hi';
  notice_version: string;
  token_number: number;
  queue_token_number: number | null;
  patient_id: string | null;
  patient_name: string | null;
  encounter_id: string | null;
  checked_in_at: string;
}

interface PendingRow {
  [key: string]: unknown;
  status: SubmissionStatus;
  phone: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  symptom_chip: string | null;
  consent_whatsapp: boolean;
  consent_ambient: boolean;
  language: 'en' | 'hi';
  notice_version: string;
}

interface CandidateRow {
  [key: string]: unknown;
  id: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  phone: string;
  same_phone: boolean;
  consents: Record<AskedConsent, ConsentAnswer | null>;
}

const STAFF_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;
const UUID_SCHEMA = z.uuid();

/** SQL value: patient p's latest answer as a ConsentAnswer, or NULL. On a tie the refusal wins. */
const latestAnswer = (purpose: AskedConsent) => sql`(
  SELECT jsonb_build_object('granted', k.granted, 'notice_version', k.notice_version,
                            'language', k.language, 'recorded_at', k.recorded_at)
    FROM consents k
   WHERE k.clinic_id = p.clinic_id AND k.patient_id = p.id AND k.purpose = ${purpose}
   ORDER BY k.recorded_at DESC, k.granted ASC
   LIMIT 1)`;

/** A box ticked next to an older notice is not an answer to the one in use (T-138). */
const isCurrentNotice = (row: { notice_version: string }) =>
  row.notice_version === CONSENT_NOTICE_VERSION;

/** Escapes LIKE wildcards so a search for "%" doesn't list every patient. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** Refreshes open front desk screens: a check-in joined the queue or left the waiting list. */
function notifyFrontDesk(c: Context<DockEnv>, clinicId: string): Promise<void> {
  return notifyClinic(c.env as unknown as RealtimeSelectionEnv | undefined, clinicId, {
    type: 'queue.updated',
    payload: { source: 'qr_checkin' },
  });
}

export const api = defineDockApi(manifest, (r) => {
  r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

  r.get('/qr-info', requireFrontDesk(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const config = await clinicTx(c, (tx) =>
      clinicSettings(tx, ctx.clinicId, manifest.id, settings),
    );
    return c.json({
      ok: true,
      dock: manifest.id,
      clinicId: ctx.clinicId,
      checkinBaseUrl: checkinBaseUrl(
        (c.env as { PUBLIC_ORIGIN?: string } | undefined)?.PUBLIC_ORIGIN,
      ),
      settings: config,
    });
  });

  // Today's (IST) check-ins, the ones still waiting for reception first.
  r.get('/submissions', requireFrontDesk(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

    const { rows, config } = await clinicTx(c, async (tx) => ({
      config: await clinicSettings(tx, ctx.clinicId, manifest.id, settings),
      rows: await tx.execute<SubmissionRow>(sql`
        SELECT s.id,
               s.status,
               s.full_name,
               s.age_years,
               s.sex,
               s.phone,
               s.symptom_chip,
               s.consent_whatsapp,
               s.consent_ambient,
               s.language,
               s.notice_version,
               s.token_number,
               e.token_number AS queue_token_number,
               s.patient_id,
               p.full_name AS patient_name,
               s.encounter_id,
               s.checked_in_at::text AS checked_in_at
          FROM dk_qr_checkin_submissions s
          LEFT JOIN patients p ON p.clinic_id = s.clinic_id AND p.id = s.patient_id
          LEFT JOIN encounters e ON e.clinic_id = s.clinic_id AND e.id = s.encounter_id
         WHERE (s.checked_in_at AT TIME ZONE 'Asia/Kolkata')::date
               = (now() AT TIME ZONE 'Asia/Kolkata')::date
         ORDER BY (s.status = 'unverified') DESC,
                  CASE WHEN s.status = 'unverified' THEN s.checked_in_at END ASC,
                  s.checked_in_at DESC
         LIMIT 100
      `),
    }));

    return c.json({
      ok: true,
      submissions: rows.map((row) => ({
        id: row.id,
        status: row.status,
        fullName: row.full_name,
        ageYears: row.age_years,
        sex: row.sex,
        maskedPhone: maskPhoneLast4(row.phone),
        symptomChip: row.symptom_chip,
        requestedWhatsapp: row.consent_whatsapp && isCurrentNotice(row),
        requestedAmbient: row.consent_ambient && isCurrentNotice(row),
        language: row.language,
        checkinNumber: formatQueueToken(CHECKIN_NUMBER_PREFIX, row.token_number),
        queueToken:
          row.queue_token_number === null
            ? null
            : formatQueueToken(config.token_prefix, row.queue_token_number),
        patientId: row.patient_id,
        patientName: row.patient_name,
        encounterId: row.encounter_id,
        checkedInAt: row.checked_in_at,
      })),
    });
  });

  // Existing patients reception may match: same phone first, or by name. A POST so that the typed
  // name stays out of the request address, which proxies and logs keep.
  r.post('/submissions/:id/candidates', requireFrontDesk(...STAFF_ROLES), async (c) => {
    const id = UUID_SCHEMA.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_id' }, 400);
    const body = CandidateSearchSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const q = body.data.q.trim().slice(0, 80);
    const pattern = q.length >= 2 ? likePattern(q) : null;

    const rows = await clinicTx(c, (tx) =>
      tx.execute<CandidateRow>(sql`
        SELECT p.id, p.full_name, p.age_years, p.sex, p.phone, (p.phone = s.phone) AS same_phone,
               jsonb_build_object(
                 'ambient_recording', ${latestAnswer('ambient_recording')},
                 'whatsapp_rx', ${latestAnswer('whatsapp_rx')}
               ) AS consents
          FROM dk_qr_checkin_submissions s
          JOIN patients p
            ON p.clinic_id = s.clinic_id
           AND (p.phone = s.phone
                OR (${pattern}::text IS NOT NULL AND p.full_name ILIKE ${pattern}::text))
         WHERE s.id = ${id.data}::uuid
           AND s.status = 'unverified'
         ORDER BY (p.phone = s.phone) DESC, p.full_name ASC, p.id ASC
         LIMIT 20
      `),
    );

    return c.json({
      ok: true,
      candidates: rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        ageYears: row.age_years,
        sex: row.sex,
        maskedPhone: maskPhoneLast4(row.phone),
        samePhone: row.same_phone,
        consents: row.consents,
      })),
    });
  });

  // Reception has seen the person: link or create the patient, record the consents they confirmed,
  // and put them in the queue.
  r.post('/submissions/:id/confirm', requireFrontDesk(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const id = UUID_SCHEMA.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_id' }, 400);
    const body = ConfirmSubmissionInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const input = body.data;

    const result = await clinicTx(c, async (tx) => {
      // The row lock makes a double click or two receptionists safe: the second sees 'confirmed'.
      const [pending] = await tx.execute<PendingRow>(sql`
        SELECT status, phone, full_name, age_years, sex, symptom_chip,
               consent_whatsapp, consent_ambient, language, notice_version
          FROM dk_qr_checkin_submissions
         WHERE id = ${id.data}::uuid AND clinic_id = ${ctx.clinicId}::uuid
           FOR UPDATE
      `);
      if (!pending) return { error: 'not_found' as const };
      if (pending.status !== 'unverified') return { error: 'already_handled' as const };
      if (
        (input.consents.whatsapp_rx && !(pending.consent_whatsapp && isCurrentNotice(pending))) ||
        (input.consents.ambient_recording && !(pending.consent_ambient && isCurrentNotice(pending)))
      ) {
        return { error: 'consent_not_requested' as const };
      }

      const [patient] = input.patientId
        ? await tx.execute<{ id: string }>(sql`
            SELECT id FROM patients
             WHERE id = ${input.patientId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
          `)
        : await tx.execute<{ id: string }>(sql`
            INSERT INTO patients (clinic_id, phone, full_name, age_years, sex)
            VALUES (${ctx.clinicId}::uuid, ${pending.phone}, ${pending.full_name},
                    ${pending.age_years}::integer, ${pending.sex})
            RETURNING id
          `);
      if (!patient) return { error: 'patient_not_found' as const };

      // One new row for each question the patient answered at the desk. No answer writes nothing, so
      // it never overrides what the patient said before.
      const answered = AskedConsentSchema.options.filter((p) => input.consents[p] !== null);
      for (const purpose of answered) {
        await tx.execute(sql`
          INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
          VALUES (${ctx.clinicId}::uuid, ${patient.id}::uuid, ${purpose}, ${input.consents[purpose]},
                  ${pending.notice_version}, ${pending.language}, ${ctx.userId}::uuid)
        `);
      }

      const vitals = pending.symptom_chip ? { chief_complaint: pending.symptom_chip } : {};
      // The database gives the token and the place in the queue (patient migration 0019).
      const [encounter] = await tx.execute<{ id: string; token_number: number }>(sql`
        INSERT INTO encounters (clinic_id, patient_id, doctor_id, status, vitals)
        VALUES (${ctx.clinicId}::uuid, ${patient.id}::uuid, NULL, 'waiting',
                ${JSON.stringify(vitals)}::text::jsonb)
        RETURNING id, token_number
      `);
      if (!encounter) throw new Error('Check-in confirmation did not create a visit');
      const tokenNumber = encounter.token_number;

      await tx.execute(sql`
        UPDATE dk_qr_checkin_submissions
           SET status = 'confirmed',
               patient_id = ${patient.id}::uuid,
               encounter_id = ${encounter.id}::uuid,
               handled_by = ${ctx.userId}::uuid,
               handled_at = now()
         WHERE id = ${id.data}::uuid AND clinic_id = ${ctx.clinicId}::uuid
      `);

      await publish(tx, {
        clinic_id: ctx.clinicId,
        type: 'encounter.created',
        idempotency_key: `qr-checkin:${encounter.id}`,
        version: 1,
        payload: {
          encounter_id: encounter.id,
          patient_id: patient.id,
          doctor_id: null,
          token_number: tokenNumber,
        },
      });
      await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'qr_checkin.confirmed', 'qr_checkin',
                ${id.data}::uuid,
                ${JSON.stringify({
                  encounter_id: encounter.id,
                  matched_existing: input.patientId !== null,
                  consents_recorded: answered,
                })}::text::jsonb)
      `);
      const config = await clinicSettings(tx, ctx.clinicId, manifest.id, settings);
      return {
        encounterId: encounter.id,
        patientId: patient.id,
        queueToken: formatQueueToken(config.token_prefix, tokenNumber),
      };
    });

    if ('error' in result) {
      const status =
        result.error === 'already_handled'
          ? 409
          : result.error === 'consent_not_requested'
            ? 400
            : 404;
      return c.json({ error: result.error }, status);
    }
    await notifyFrontDesk(c, ctx.clinicId);
    return c.json(
      {
        ok: true,
        encounterId: result.encounterId,
        patientId: result.patientId,
        queueToken: result.queueToken,
      },
      201,
    );
  });

  r.post('/submissions/:id/dismiss', requireFrontDesk(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const id = UUID_SCHEMA.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_id' }, 400);

    const dismissed = await clinicTx(c, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        UPDATE dk_qr_checkin_submissions
           SET status = 'dismissed', handled_by = ${ctx.userId}::uuid, handled_at = now()
         WHERE id = ${id.data}::uuid
           AND clinic_id = ${ctx.clinicId}::uuid
           AND status = 'unverified'
        RETURNING id
      `);
      if (rows.length === 0) return false;
      await tx.execute(sql`
        INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'qr_checkin.dismissed', 'qr_checkin',
                ${id.data}::uuid, '{}'::jsonb)
      `);
      return true;
    });
    if (!dismissed) return c.json({ error: 'not_waiting' }, 409);
    await notifyFrontDesk(c, ctx.clinicId);
    return c.json({ ok: true });
  });
});

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
