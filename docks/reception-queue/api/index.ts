import {
  checkMeter,
  clinicSettings,
  clinicDoctorIds,
  clinicDoctors,
  doctorFees,
  clinicTx,
  defineDockApi,
  FRONT_DESK_ONLY,
  maySendPrescription,
  ownPrescription,
  publish,
  requireFrontDesk,
  requireRole,
  sql,
  worksFrontDesk,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import {
  AskedConsentSchema,
  mergeVitals,
  NOTICE_NOT_REPORTED,
  readVitals,
  type Allergy,
  type Vitals,
} from '@clinic-os/schemas';
import {
  createSseResponse,
  notifyClinic,
  realtimeFromEnv,
  type RealtimeBroker,
  type RealtimeSelectionEnv,
} from '@clinic-os/station/realtime';
import type { Context } from 'hono';
import { manifest, settings } from '../manifest';
import { keepAllergyDetails } from './allergies';
import { agrees, latestAnswer, type LatestAnswers } from './consent';
import {
  CallNextInputSchema,
  CheckInInputSchema,
  isRecordingConsentGranted,
  normalizePatientPhone,
  PatientSearchTextSchema,
  ReorderQueueInputSchema,
  UpdateFeeInputSchema,
  type FeeStatus,
} from './schemas';
import {
  askedPayments,
  computeGstTotalPaise,
  feeOutcome,
  moneyDocks,
  notedFee,
  releaseFee,
  savedFees,
  shownFeeStatus,
  takeFee,
} from './visit-fee';

export interface ReceptionApiOptions {
  /** Override the clinic event channel for isolated tests. */
  realtime?: RealtimeBroker;
}

interface PatientSearchRow {
  [key: string]: unknown;
  id: string;
  patient_code: string;
  phone: string;
  full_name: string;
  age_years: number | null;
  sex: 'male' | 'female' | 'other' | null;
  allergies: unknown;
  consents: LatestAnswers;
}

interface QueueRow {
  [key: string]: unknown;
  encounter_id: string;
  patient_id: string;
  doctor_id: string | null;
  token_number: number;
  status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
  queue_position: number | null;
  vitals: Vitals;
  created_at: string;
  patient_code: string;
  patient_name: string;
  patient_age_years: number | null;
  patient_sex: 'male' | 'female' | 'other' | null;
  patient_phone: string;
  allergies: unknown;
  fee_status: 'upi' | 'cash' | 'due' | null;
  fee_amount_paise: number | null;
  invoice_id?: string | null;
  invoice_number?: string | null;
  subtotal_paise?: number | null;
  gst_paise?: number | null;
  total_paise?: number | null;
  consent_ambient: boolean | null;
  consent_whatsapp: boolean | null;
  consent_language: 'en' | 'hi' | null;
}

interface PrintTrayRow {
  [key: string]: unknown;
  prescription_id: string;
  encounter_id: string;
  patient_id: string;
  patient_code: string;
  patient_name: string;
  patient_age_years: number | null;
  patient_sex: 'male' | 'female' | 'other' | null;
  patient_phone: string;
  approved_at: string;
  medication_count: number;
  tray_status: 'ready' | 'printed' | null;
  printed_at: string | null;
  whatsapp_sent_at: string | null;
  whatsapp_consent_granted: boolean | null;
  structured_rx: Record<string, unknown>;
}

/** Events the front desk screen listens for. They carry no ids or names: the screen refetches. */
type FrontDeskEvent = 'queue.updated' | 'print_tray.updated';

function envOf(c: Context<DockEnv>): RealtimeSelectionEnv | undefined {
  return c.env as unknown as RealtimeSelectionEnv | undefined;
}

export function createReceptionApi(opts: ReceptionApiOptions = {}) {
  const notify = (c: Context<DockEnv>, clinicId: string, type: FrontDeskEvent) =>
    notifyClinic(envOf(c), clinicId, { type, payload: {} }, opts.realtime);

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/stream', (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
      return createSseResponse(opts.realtime ?? realtimeFromEnv(envOf(c)), ctx.clinicId, {
        lastEventId: c.req.header('last-event-id') ?? null,
        signal: c.req.raw.signal,
      });
    });

    r.get('/state', async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
      const people = (await c.get('clinicPeople')?.()) ?? [];
      const state = await clinicTx(c, async (tx) => {
        const frontDesk = await worksFrontDesk({ ...ctx, role: c.get('role') }, (fn) => fn(tx));
        const queueRows = await tx.execute<QueueRow>(sql`
          SELECT e.id AS encounter_id,
                 e.patient_id,
                 e.doctor_id,
                 e.token_number,
                 e.status,
                 e.queue_position,
                 e.vitals,
                 e.created_at::text AS created_at,
                 p.patient_code,
                 p.full_name AS patient_name,
                 p.age_years AS patient_age_years,
                 p.sex AS patient_sex,
                 p.phone AS patient_phone,
                 p.allergies,
                 chk.fee_status,
                 chk.fee_amount_paise,
                 coalesce(${agrees('ambient_recording')}, false) AS consent_ambient,
                 coalesce(${agrees('whatsapp_rx')}, false) AS consent_whatsapp,
                 chk.consent_language
            FROM encounters e
            JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
            LEFT JOIN dk_reception_queue_checkins chk
              ON chk.clinic_id = e.clinic_id AND chk.encounter_id = e.id
           WHERE e.status IN ('in_consult', 'waiting')
           ORDER BY CASE WHEN e.status = 'in_consult' THEN 0 ELSE 1 END,
                    coalesce(e.queue_position, 999999) ASC,
                    e.created_at ASC
           LIMIT 100
        `);
        for (const row of queueRows) row.vitals = readVitals(row.vitals).vitals;
        const docks = await moneyDocks(c, tx);
        const billingGst = (await docks[0]?.impl.gstConfig?.(tx, ctx.clinicId)) ?? null;
        if (docks.length > 0) {
          const ids = queueRows.map((row) => row.encounter_id);
          const fees = await savedFees(tx, docks, ctx.clinicId, ids);
          for (const row of queueRows) {
            const fee = fees.get(row.encounter_id);
            row.fee_status = shownFeeStatus(fee);
            // While some of it is due, the list says how much.
            row.fee_amount_paise = fee ? fee.duePaise || fee.amountPaise : row.fee_amount_paise;
            row.invoice_id = fee?.invoiceId ?? null;
            row.invoice_number = fee?.invoiceNumber ?? null;
            row.subtotal_paise = fee?.subtotalPaise ?? null;
            row.gst_paise = fee?.gstPaise ?? null;
            row.total_paise = fee?.totalPaise ?? null;
          }
        }

        const trayRows = await tx.execute<PrintTrayRow>(sql`
          SELECT pr.id AS prescription_id,
                 pr.encounter_id,
                 e.patient_id,
                 p.patient_code,
                 p.full_name AS patient_name,
                 p.age_years AS patient_age_years,
                 p.sex AS patient_sex,
                 p.phone AS patient_phone,
                 pr.approved_at::text AS approved_at,
                 coalesce(jsonb_array_length(pr.structured_rx -> 'medications'), 0)::int AS medication_count,
                 coalesce(pt.status, 'ready') AS tray_status,
                 pt.printed_at::text AS printed_at,
                 pt.whatsapp_sent_at::text AS whatsapp_sent_at,
                 ${agrees('whatsapp_rx')} AS whatsapp_consent_granted,
                 pr.structured_rx
            FROM prescriptions pr
            JOIN encounters e ON e.clinic_id = pr.clinic_id AND e.id = pr.encounter_id
            JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
            LEFT JOIN dk_reception_queue_print_tray pt
              ON pt.clinic_id = pr.clinic_id AND pt.prescription_id = pr.id
           WHERE pr.status = 'approved'
             AND (pt.status IS NULL OR pt.status = 'ready')
             ${frontDesk ? sql`` : sql`AND ${ownPrescription(ctx.userId)}`}
           ORDER BY pr.approved_at DESC
           LIMIT 30
        `);

        const doctors = await clinicDoctors(tx);

        const [qr] = await tx.execute<{ waiting: number | null }>(sql`
          SELECT app.qr_checkins_waiting(${ctx.clinicId}::uuid) AS waiting
        `);

        const inCabin = queueRows.filter((row) => row.status === 'in_consult');
        const waiting = queueRows.filter((row) => row.status === 'waiting');

        const nowMs = Date.now();
        const avgWaitMinutes =
          waiting.length === 0
            ? 0
            : Math.round(
                waiting.reduce(
                  (acc, row) => acc + Math.max(0, (nowMs - Date.parse(row.created_at)) / 60_000),
                  0,
                ) / waiting.length,
              );

        // The screen saves the version of the words it shows, never one that the server names: a page
        // left open over an update would otherwise report the new version for the old words (T-138).
        const shownSettings = {
          ...(await clinicSettings(tx, ctx.clinicId, manifest.id, settings)),
          consent_notice_version: undefined,
        };

        return {
          // false: a doctor who only calls patients in. The screen then offers nothing else.
          front_desk: frontDesk,
          // Reception has no consultation page.
          consultation: c.get('role') !== 'receptionist',
          settings: shownSettings,
          doctors: people
            .filter((p) => doctors.has(p.id))
            .map((p) => ({
              ...p,
              cabin: p.cabin ?? null,
              fee_inr: doctors.get(p.id) ?? null,
            })),
          in_cabin: inCabin,
          waiting,
          print_tray: trayRows,
          // Can a fee be taken part in cash and part by UPI? Only some money docks can save that.
          takes_split: docks[0]?.impl.takesSplit ?? false,
          // Optional GST configuration from the active billing dock (null when Billing is off).
          billing_gst: billingGst,
          // QR check-ins to confirm on /qr-checkin. null = the clinic doesn't have that feature.
          qr_checkins_waiting: qr?.waiting ?? null,
          stats: {
            total_waiting: waiting.length,
            in_cabin_count: inCabin.length,
            avg_wait_minutes: avgWaitMinutes,
          },
        };
      });

      return c.json({ ok: true, ...state });
    });

    // Same database search as the patient directory (patient migration 0018), plus consent.
    // The text travels in the body: addresses end up in logs and browser history (T-080).
    r.post('/patients/search', async (c) => {
      const body = (await c.req.json().catch(() => null)) as { q?: unknown } | null;
      const parsed = PatientSearchTextSchema.safeParse(body?.q);
      if (!parsed.success) return c.json({ error: 'invalid_body', field: 'q' }, 400);
      const q = parsed.data;
      if (!q) return c.json({ patients: [] });

      const patients = await clinicTx(c, (tx) =>
        tx.execute<PatientSearchRow>(sql`
          SELECT p.id,
                 p.patient_code,
                 p.phone,
                 p.full_name,
                 p.age_years,
                 p.sex,
                 p.allergies,
                 jsonb_build_object(
                   'ambient_recording', ${latestAnswer('ambient_recording', sql`p.id`)},
                   'whatsapp_rx', ${latestAnswer('whatsapp_rx', sql`p.id`)}
                 ) AS consents
            FROM app.search_patients(${q}) hit
            JOIN patients p ON p.id = hit.patient_id
           ORDER BY hit.rank
        `),
      );
      return c.json({ patients });
    });

    r.get('/consent-status/:patientId', async (c) => {
      const patientId = c.req.param('patientId');
      const [latest] = await clinicTx(c, (tx) =>
        tx.execute<{
          granted: boolean;
          notice_version: string;
          language: string;
          recorded_at: string;
        }>(
          sql`
            SELECT granted, notice_version, language, recorded_at::text AS recorded_at
              FROM consents
             WHERE patient_id = ${patientId}::uuid
               AND purpose = 'ambient_recording'
             ORDER BY recorded_at DESC, granted ASC
             LIMIT 1
          `,
        ),
      );
      return c.json({
        patient_id: patientId,
        can_record_audio: isRecordingConsentGranted(latest),
        latest_consent: latest ?? null,
      });
    });

    r.post(
      '/check-in',
      requireFrontDesk('owner', 'receptionist', 'nurse', 'doctor'),
      checkMeter(manifest, 'tokens_issued'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const body = CheckInInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) {
          return c.json(
            { error: 'invalid_body', field: body.error.issues[0]?.path.join('.') ?? '' },
            400,
          );
        }

        const input = body.data;
        let normalizedPhone: string | null = null;
        if (input.new_patient) {
          normalizedPhone = normalizePatientPhone(input.new_patient.phone);
          if (!normalizedPhone) {
            return c.json({ error: 'invalid_phone' }, 400);
          }
        }

        const result = await clinicTx(c, async (tx) => {
          const docks = await moneyDocks(c, tx);
          const billingGst = (await docks[0]?.impl.gstConfig?.(tx, ctx.clinicId)) ?? null;
          const applyGst = billingGst ? (input.apply_gst ?? billingGst.enabled) : false;
          const gstBps = billingGst && applyGst ? (input.gst_bps ?? billingGst.defaultGstBps) : 0;
          const chargeTotalPaise = billingGst
            ? computeGstTotalPaise(input.fee_amount_paise, gstBps, billingGst.gstMode)
            : input.fee_amount_paise;
          if (
            input.fee_status === 'split' &&
            input.fee_split &&
            input.fee_split.cash_paise + input.fee_split.upi_paise > chargeTotalPaise
          ) {
            return 'split_over_total' as const;
          }
          const requestId = input.request_id ?? null;
          const asked = askedPayments(input.fee_status, chargeTotalPaise, input.fee_split);
          if (requestId) {
            // The request id becomes the visit's id, so a check-in sent twice is one visit.
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`check-in:${requestId}`}, 0))`,
            );
            const [earlier] = await tx.execute<{
              encounter_id: string;
              patient_id: string;
              token_number: number;
              queue_position: number | null;
              fee_status: FeeStatus;
              fee_amount_paise: number;
            }>(sql`
              SELECT e.id AS encounter_id, e.patient_id, e.token_number, e.queue_position,
                     chk.fee_status, chk.fee_amount_paise
                FROM encounters e
                JOIN dk_reception_queue_checkins chk
                  ON chk.clinic_id = e.clinic_id AND chk.encounter_id = e.id
               WHERE e.clinic_id = ${ctx.clinicId}::uuid AND e.id = ${requestId}::uuid
            `);
            if (earlier) {
              const fee = docks.length
                ? (await savedFees(tx, docks, ctx.clinicId, [requestId])).get(requestId)
                : undefined;
              const outcome = docks.length
                ? feeOutcome(fee, asked, earlier.fee_amount_paise, null)
                : { ...notedFee(asked, earlier.fee_amount_paise), fee_status: earlier.fee_status };
              return {
                visit: { ...earlier, ...outcome },
                count: async () => {},
              };
            }
          }

          if (input.doctor_id && !(await clinicDoctorIds(tx)).has(input.doctor_id)) {
            return 'unknown_doctor' as const;
          }

          let patientId = input.patient_id ?? null;

          if (input.new_patient && normalizedPhone) {
            const allergies = input.allergies ?? input.new_patient.allergies;
            const [createdPatient] = await tx.execute<{ id: string }>(sql`
              INSERT INTO patients (clinic_id, phone, full_name, age_years, sex, allergies)
              VALUES (
                ${ctx.clinicId}::uuid,
                ${normalizedPhone},
                ${input.new_patient.full_name},
                ${input.new_patient.age_years},
                ${input.new_patient.sex},
                ${JSON.stringify(allergies)}::text::jsonb
              )
              RETURNING id
            `);
            patientId = createdPatient?.id ?? null;
          } else if (patientId && input.allergies) {
            const [onRecord] = await tx.execute<{ allergies: Allergy[] }>(sql`
              SELECT allergies FROM patients
               WHERE id = ${patientId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
                 FOR UPDATE
            `);
            const allergies = keepAllergyDetails(
              onRecord?.allergies ?? [],
              input.allergies,
              input.allergies_shown ?? [],
            );
            await tx.execute(sql`
              UPDATE patients
                 SET allergies = ${JSON.stringify(allergies)}::text::jsonb
               WHERE id = ${patientId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
            `);
          }

          if (!patientId) return null;

          // One new row for each question the patient answered now. No answer writes nothing (T-093).
          for (const purpose of AskedConsentSchema.options) {
            const granted = input.consent[purpose];
            if (granted === null) continue;
            await tx.execute(sql`
              INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
              VALUES (
                ${ctx.clinicId}::uuid,
                ${patientId}::uuid,
                ${purpose},
                ${granted},
                ${input.consent.notice_version},
                ${input.consent.language},
                ${ctx.userId}::uuid
              )
            `);
          }

          const vitals = mergeVitals({}, input.vitals ?? {});
          // The dose checks use the patient's weight, so it must be the one measured now (T-134).
          if (input.vitals?.weight_kg != null) {
            await tx.execute(sql`
              UPDATE patients SET weight_kg = ${input.vitals.weight_kg}
               WHERE id = ${patientId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
            `);
          }
          const doctorId = input.doctor_id ?? null;

          // The database gives the token and the place in the queue (patient migration 0019).
          const [encounter] = await tx.execute<{
            id: string;
            token_number: number;
            queue_position: number;
          }>(sql`
            INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, status, vitals)
            VALUES (
              coalesce(${requestId}::uuid, gen_random_uuid()),
              ${ctx.clinicId}::uuid,
              ${patientId}::uuid,
              ${doctorId}::uuid,
              'waiting',
              ${JSON.stringify(vitals)}::text::jsonb
            )
            RETURNING id, token_number, queue_position
          `);

          if (!encounter) return null;
          const tokenNumber = encounter.token_number;

          const { outcome, count } = await takeFee(c, tx, docks, {
            clinicId: ctx.clinicId,
            encounterId: encounter.id,
            patientId,
            userId: ctx.userId,
            amountPaise: input.fee_amount_paise,
            payments: asked,
            ...(billingGst ? { applyGst, gstBps } : {}),
          });

          await tx.execute(sql`
            INSERT INTO dk_reception_queue_checkins (
              clinic_id, encounter_id, patient_id, fee_status, fee_amount_paise,
              consent_ambient, consent_whatsapp, consent_language, notice_version, checked_in_by
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${encounter.id}::uuid,
              ${patientId}::uuid,
              ${outcome.fee_status ?? 'due'},
              ${outcome.fee_amount_paise},
              ${input.consent.ambient_recording === true},
              ${input.consent.whatsapp_rx === true},
              ${input.consent.language},
              ${input.consent.notice_version},
              ${ctx.userId}::uuid
            )
          `);

          await publish(tx, {
            clinic_id: ctx.clinicId,
            type: 'encounter.created',
            idempotency_key: `checkin-${encounter.id}`,
            version: 1,
            payload: {
              encounter_id: encounter.id,
              patient_id: patientId,
              doctor_id: doctorId,
              token_number: tokenNumber,
            },
          });

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'encounter.checked_in',
              'encounter',
              ${encounter.id}::uuid,
              ${JSON.stringify({
                token_number: tokenNumber,
                fee_status: outcome.fee_status,
                payment_saved: outcome.payment_saved,
                consent_ambient: input.consent.ambient_recording,
              })}::text::jsonb
            )
          `);

          return {
            visit: {
              encounter_id: encounter.id,
              patient_id: patientId,
              token_number: tokenNumber,
              queue_position: encounter.queue_position,
              ...outcome,
            },
            count,
          };
        });

        if (result === 'split_over_total') {
          return c.json({ error: 'invalid_body', field: 'fee_split' }, 400);
        }
        if (result === 'unknown_doctor') return c.json({ error: result }, 400);
        if (!result) return c.json({ error: 'patient_not_found' }, 404);

        await result.count();
        await notify(c, ctx.clinicId, 'queue.updated');
        return c.json({ ok: true, ...result.visit }, 201);
      },
    );

    r.patch(
      '/queue/reorder',
      requireFrontDesk('owner', 'receptionist', 'nurse', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const body = ReorderQueueInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        await clinicTx(c, async (tx) => {
          for (let idx = 0; idx < body.data.ordered_encounter_ids.length; idx += 1) {
            const encounterId = body.data.ordered_encounter_ids[idx];
            await tx.execute(sql`
            UPDATE encounters
               SET queue_position = ${idx}
             WHERE id = ${encounterId}::uuid
               AND clinic_id = ${ctx.clinicId}::uuid
               AND status = 'waiting'
          `);
          }
          await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'encounter.reordered',
            'encounter',
            ${body.data.ordered_encounter_ids[0]}::uuid,
            ${JSON.stringify({ count: body.data.ordered_encounter_ids.length })}::text::jsonb
          )
        `);
        });

        await notify(c, ctx.clinicId, 'queue.updated');
        return c.json({ ok: true });
      },
    );

    r.post(
      '/queue/:encounterId/call-next',
      requireRole('owner', 'receptionist', 'nurse', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const encounterId = c.req.param('encounterId');
        const body = CallNextInputSchema.safeParse(await c.req.json().catch(() => ({})));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const updated = await clinicTx(c, async (tx) => {
          const [target] = await tx.execute<{ id: string; doctor_id: string | null }>(sql`
            SELECT id, doctor_id
              FROM encounters
             WHERE id = ${encounterId}::uuid AND clinic_id = ${ctx.clinicId}::uuid AND status = 'waiting'
             LIMIT 1
          `);
          if (!target) return null;

          // A visit's doctor is always one of the clinic's doctors, never the person at the desk.
          const doctors = await clinicDoctorIds(tx);
          if (body.data.doctor_id && !doctors.has(body.data.doctor_id)) return 'unknown_doctor';
          const only = doctors.size === 1 ? [...doctors][0] : undefined;
          const doctorId =
            body.data.doctor_id ??
            [target.doctor_id, ctx.userId].find((id) => id && doctors.has(id)) ??
            only;
          if (!doctorId) return 'choose_doctor';

          await tx.execute(sql`
            UPDATE encounters
               SET status = 'completed', queue_position = NULL
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND status = 'in_consult'
               AND doctor_id = ${doctorId}::uuid
          `);

          await tx.execute(sql`
            UPDATE encounters
               SET status = 'in_consult',
                   queue_position = NULL,
                   doctor_id = ${doctorId}::uuid
             WHERE id = ${encounterId}::uuid
               AND clinic_id = ${ctx.clinicId}::uuid
          `);

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'encounter.called_next',
              'encounter',
              ${encounterId}::uuid,
              ${JSON.stringify({ doctor_id: doctorId })}::text::jsonb
            )
          `);
          return { encounter_id: encounterId, doctor_id: doctorId };
        });

        if (updated === 'unknown_doctor') return c.json({ error: updated }, 400);
        if (updated === 'choose_doctor') return c.json({ error: updated }, 409);
        if (!updated) return c.json({ error: 'encounter_not_waiting' }, 404);
        await notify(c, ctx.clinicId, 'queue.updated');
        return c.json({ ok: true, ...updated });
      },
    );

    for (const action of ['skip', 'cancel'] as const) {
      const nextStatus = action === 'skip' ? 'skipped' : 'cancelled';
      const auditAction = action === 'skip' ? 'encounter.skipped' : 'encounter.cancelled';
      r.post(
        `/queue/:encounterId/${action}`,
        requireFrontDesk('owner', 'receptionist', 'nurse', 'doctor'),
        async (c) => {
          const ctx = c.get('clinic');
          if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
          const encounterId = c.req.param('encounterId');
          const [row] = await clinicTx(c, async (tx) => {
            const updated = await tx.execute<{ id: string }>(sql`
              UPDATE encounters
                 SET status = ${nextStatus}, queue_position = NULL
               WHERE id = ${encounterId}::uuid
                 AND clinic_id = ${ctx.clinicId}::uuid
                 AND status = 'waiting'
               RETURNING id
            `);
            if (updated.length > 0) {
              await releaseFee(tx, await moneyDocks(c, tx), {
                clinicId: ctx.clinicId,
                encounterId,
                userId: ctx.userId,
                reason: action === 'skip' ? 'Token skipped' : 'Token cancelled',
              });
              await tx.execute(sql`
                INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
                VALUES (
                  ${ctx.clinicId}::uuid,
                  ${ctx.userId}::uuid,
                  ${auditAction},
                  'encounter',
                  ${encounterId}::uuid,
                  '{}'::jsonb
                )
              `);
            }
            return updated;
          });
          if (!row) return c.json({ error: 'encounter_not_waiting' }, 404);
          await notify(c, ctx.clinicId, 'queue.updated');
          return c.json({ ok: true, status: nextStatus });
        },
      );
    }

    r.patch(
      '/queue/:encounterId/fee',
      requireFrontDesk('owner', 'receptionist', 'nurse', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const encounterId = c.req.param('encounterId');
        const body = UpdateFeeInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const result = await clinicTx(c, async (tx) => {
          // Locks the visit, so two people changing its fee go one after the other.
          const [visit] = await tx.execute<{ patient_id: string; doctor_id: string | null }>(sql`
            SELECT patient_id, doctor_id
              FROM encounters
             WHERE id = ${encounterId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
               AND status NOT IN ('skipped', 'cancelled')
               FOR UPDATE
          `);
          if (!visit) return null;
          const docks = await moneyDocks(c, tx);
          const { default_fee_inr: clinicFeeInr } = await clinicSettings(
            tx,
            ctx.clinicId,
            manifest.id,
            settings,
          );
          const fees = await doctorFees(tx, ctx.clinicId);
          const defaultFeeInr =
            (visit.doctor_id ? fees[visit.doctor_id] : undefined) ?? clinicFeeInr;
          const saved = (await savedFees(tx, docks, ctx.clinicId, [encounterId])).get(encounterId);
          // A part payment sent twice, or taken by two people, must not count twice.
          const owedPaise = body.data.owed_paise;
          if (owedPaise !== undefined && saved?.duePaise && saved.duePaise !== owedPaise) {
            return 'fee_changed' as const;
          }
          const billedPaise = saved ? saved.amountPaise + (saved.duePaise ?? 0) : null;
          // A visit from a QR check-in or a booking has no front desk row until its fee is taken.
          await tx.execute(sql`
            INSERT INTO dk_reception_queue_checkins (
              clinic_id, encounter_id, patient_id, fee_status, fee_amount_paise,
              consent_ambient, consent_whatsapp, notice_version, checked_in_by
            )
            VALUES (
              ${ctx.clinicId}::uuid, ${encounterId}::uuid, ${visit.patient_id}::uuid,
              'due', ${billedPaise ?? defaultFeeInr * 100},
              coalesce((SELECT k.agreed FROM app.latest_consent(
                ${ctx.clinicId}::uuid, ${visit.patient_id}::uuid, 'ambient_recording') k), false),
              coalesce((SELECT k.agreed FROM app.latest_consent(
                ${ctx.clinicId}::uuid, ${visit.patient_id}::uuid, 'whatsapp_rx') k), false),
              ${NOTICE_NOT_REPORTED}, ${ctx.userId}::uuid
            )
            ON CONFLICT (clinic_id, encounter_id) DO NOTHING
          `);
          const [checkin] = await tx.execute<{ fee_amount_paise: number }>(sql`
            SELECT fee_amount_paise
              FROM dk_reception_queue_checkins
             WHERE encounter_id = ${encounterId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
          `);
          if (!checkin) return null;
          // The person saw what is due on the bill, so it is that bill they pay.
          const seenPaise = owedPaise !== undefined && saved?.duePaise ? billedPaise : null;
          const amountPaise = body.data.fee_amount_paise ?? seenPaise ?? checkin.fee_amount_paise;
          const billingGst = !saved
            ? ((await docks[0]?.impl.gstConfig?.(tx, ctx.clinicId)) ?? null)
            : null;
          const applyGst = billingGst ? (body.data.apply_gst ?? billingGst.enabled) : false;
          const gstBps =
            billingGst && applyGst ? (body.data.gst_bps ?? billingGst.defaultGstBps) : 0;
          const chargeTotalPaise = billingGst
            ? computeGstTotalPaise(amountPaise, gstBps, billingGst.gstMode)
            : amountPaise;
          if (
            body.data.fee_status === 'split' &&
            body.data.fee_split &&
            body.data.fee_split.cash_paise + body.data.fee_split.upi_paise > chargeTotalPaise
          ) {
            return 'split_over_total' as const;
          }
          const { outcome, count } = await takeFee(c, tx, docks, {
            clinicId: ctx.clinicId,
            encounterId,
            patientId: visit.patient_id,
            userId: ctx.userId,
            amountPaise,
            payments: askedPayments(body.data.fee_status, chargeTotalPaise, body.data.fee_split),
            ...(billingGst ? { applyGst, gstBps } : {}),
          });
          await tx.execute(sql`
            UPDATE dk_reception_queue_checkins
               SET fee_status = ${outcome.fee_status ?? 'due'}, fee_amount_paise = ${outcome.fee_amount_paise}
             WHERE encounter_id = ${encounterId}::uuid AND clinic_id = ${ctx.clinicId}::uuid
          `);
          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'encounter.fee_updated',
              'encounter',
              ${encounterId}::uuid,
              ${JSON.stringify({
                fee_status: outcome.fee_status,
                payment_saved: outcome.payment_saved,
              })}::text::jsonb
            )
          `);
          return { outcome, count };
        });

        if (result === 'split_over_total') {
          return c.json({ error: 'invalid_body', field: 'fee_split' }, 400);
        }
        if (result === 'fee_changed') return c.json({ error: result }, 409);
        if (!result) return c.json({ error: 'checkin_not_found' }, 404);
        await result.count();
        await notify(c, ctx.clinicId, 'queue.updated');
        return c.json({ ok: true, ...result.outcome });
      },
    );

    r.post(
      '/print-tray/:prescriptionId/printed',
      requireRole('owner', 'receptionist', 'nurse', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const prescriptionId = c.req.param('prescriptionId');
        const caller = { ...ctx, role: c.get('role') };
        if (!(await maySendPrescription(caller, prescriptionId, (fn) => clinicTx(c, fn)))) {
          return c.json({ error: FRONT_DESK_ONLY }, 403);
        }

        const done = await clinicTx(c, async (tx) => {
          const [rx] = await tx.execute<{
            id: string;
            encounter_id: string;
            patient_id: string;
          }>(sql`
            SELECT pr.id, pr.encounter_id, e.patient_id
              FROM prescriptions pr
              JOIN encounters e ON e.clinic_id = pr.clinic_id AND e.id = pr.encounter_id
             WHERE pr.id = ${prescriptionId}::uuid
               AND pr.clinic_id = ${ctx.clinicId}::uuid
               AND pr.status = 'approved'
             LIMIT 1
          `);
          if (!rx) return false;
          await tx.execute(sql`
            INSERT INTO dk_reception_queue_print_tray (
              clinic_id, prescription_id, encounter_id, patient_id, status, printed_at, printed_by
            )
            VALUES (
              ${ctx.clinicId}::uuid, ${rx.id}::uuid, ${rx.encounter_id}::uuid, ${rx.patient_id}::uuid,
              'printed', now(), ${ctx.userId}::uuid
            )
            ON CONFLICT (clinic_id, prescription_id) DO UPDATE
               SET status = 'printed',
                   printed_at = now(),
                   printed_by = ${ctx.userId}::uuid
          `);
          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'prescription.printed',
              'prescription',
              ${prescriptionId}::uuid,
              '{}'::jsonb
            )
          `);
          return true;
        });

        if (!done) return c.json({ error: 'prescription_not_found' }, 404);
        await notify(c, ctx.clinicId, 'print_tray.updated');
        return c.json({ ok: true });
      },
    );

    r.post(
      '/print-tray/:prescriptionId/whatsapp',
      requireRole('owner', 'receptionist', 'nurse', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
        const prescriptionId = c.req.param('prescriptionId');
        const caller = { ...ctx, role: c.get('role') };
        if (!(await maySendPrescription(caller, prescriptionId, (fn) => clinicTx(c, fn)))) {
          return c.json({ error: FRONT_DESK_ONLY }, 403);
        }

        const result = await clinicTx(c, async (tx) => {
          const [rx] = await tx.execute<{
            id: string;
            encounter_id: string;
            patient_id: string;
            patient_phone: string;
            whatsapp_granted: boolean | null;
          }>(sql`
            SELECT pr.id,
                   pr.encounter_id,
                   e.patient_id,
                   p.phone AS patient_phone,
                   ${agrees('whatsapp_rx')} AS whatsapp_granted
              FROM prescriptions pr
              JOIN encounters e ON e.clinic_id = pr.clinic_id AND e.id = pr.encounter_id
              JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
             WHERE pr.id = ${prescriptionId}::uuid
               AND pr.clinic_id = ${ctx.clinicId}::uuid
               AND pr.status = 'approved'
             LIMIT 1
          `);
          if (!rx) return { status: 'not_found' as const };
          await tx.execute(sql`
            INSERT INTO dk_reception_queue_print_tray (
              clinic_id, prescription_id, encounter_id, patient_id, status, whatsapp_sent_at
            )
            VALUES (
              ${ctx.clinicId}::uuid, ${rx.id}::uuid, ${rx.encounter_id}::uuid, ${rx.patient_id}::uuid,
              'ready', now()
            )
            ON CONFLICT (clinic_id, prescription_id) DO UPDATE
               SET whatsapp_sent_at = now()
          `);
          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'prescription.whatsapp_sent',
              'prescription',
              ${prescriptionId}::uuid,
              '{}'::jsonb
            )
          `);
          const digits = rx.patient_phone.replace(/\D/g, '');
          return {
            status: 'ok' as const,
            wa_me_url: `https://wa.me/${digits}?text=${encodeURIComponent('Your prescription is ready.')}`,
          };
        });

        if (result.status === 'not_found') return c.json({ error: 'prescription_not_found' }, 404);
        await notify(c, ctx.clinicId, 'print_tray.updated');
        return c.json({ ok: true, wa_me_url: result.wa_me_url });
      },
    );
  });
}

export const api = createReceptionApi();

export function createReceptionSubscriptions(realtime?: RealtimeBroker): DockSubscriptions {
  return {
    'rx.approved': async (event) => {
      await notifyClinic(
        undefined,
        event.clinic_id,
        { type: 'print_tray.updated', payload: {} },
        realtime,
      );
    },
  };
}

export const subscriptions: DockSubscriptions = createReceptionSubscriptions();
