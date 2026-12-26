import { withClinic } from '@clinic-os/db/client';
import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { createStaticEntitlements } from '@clinic-os/dock-sdk';
import { createDockRouter, type DockVariables } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api as dockApi, ingestRxApprovedEvent } from '../api';

/*
 * Cross-clinic isolation and rx.approved idempotency for dk_followup_reminders_items (AGENTS A1.2).
 * The global setup has already applied this dock's migrations to the patient DB.
 */

const DOCK = 'followup-reminders';
const TABLE = 'dk_followup_reminders_items';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
let patientA: string;
let patientB: string;
let encounterA: string;
let rxA: string;

beforeAll(async () => {
  w = await buildWorld(s);

  const [pA] = await owner<{ id: string }[]>`
    INSERT INTO public.patients (clinic_id, phone, full_name)
    VALUES (${w.a.clinicId}, '+919000011111', 'Synth Followup A')
    RETURNING id`;
  const [pB] = await owner<{ id: string }[]>`
    INSERT INTO public.patients (clinic_id, phone, full_name)
    VALUES (${w.b.clinicId}, '+919000022222', 'Synth Followup B')
    RETURNING id`;
  patientA = pA?.id ?? '';
  patientB = pB?.id ?? '';

  const [eA] = await owner<{ id: string }[]>`
    INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status)
    VALUES (${w.a.clinicId}, ${patientA}, ${w.a.ownerId}, 1, 'completed')
    RETURNING id`;
  encounterA = eA?.id ?? '';

  const [rxRow] = await owner<{ id: string }[]>`
    INSERT INTO public.prescriptions (
      clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by
    )
    VALUES (
      ${w.a.clinicId},
      ${encounterA},
      1,
      'approved',
      ${JSON.stringify({
        chief_complaints: [],
        diagnosis: [],
        investigations: [],
        advice: [],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: { after_days: 7, condition: 'Review', source_quote: null },
        audio_quality: 'ok',
        medications: [],
      })}::text::jsonb,
      '2026-12-21T06:00:00Z'::timestamptz,
      ${w.a.ownerId}
    )
    RETURNING id`;
  rxA = rxRow?.id ?? '';

  await owner`
    INSERT INTO public.consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
    VALUES (${w.a.clinicId}, ${patientA}, 'whatsapp_rx', true, ${CONSENT_NOTICE_VERSION}, 'hi', ${w.a.ownerId})`;

  await owner.unsafe(
    `INSERT INTO public.${TABLE} (clinic_id, patient_id, due_date, language, status, channel, consent_granted)
     VALUES ($1, $2, '2026-12-21'::date, 'en', 'pending', 'wa_me', false),
            ($3, $4, '2026-12-22'::date, 'en', 'pending', 'wa_me', false)`,
    [w.a.clinicId, patientA, w.b.clinicId, patientB],
  );
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (ctx: { userId: string; clinicId: string }) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${TABLE}`))[0]?.n,
  );

describe(`${TABLE} isolation & rx.approved ingestion`, () => {
  it('has RLS forced and only the dock_isolation (+ migration_owner) policies', async () => {
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${TABLE}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${TABLE} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual([
      'dock_isolation',
      'migration_owner',
      'owner_download',
    ]);
  });

  it('is denied entirely while the clinic lacks the dock', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, false, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
      await refreshMirror(s, c.clinicId);
    }

    expect(await countAs(asA())).toBe(0);
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, due_date) VALUES ($1, $2, '2026-12-25'::date)`,
        [w.a.clinicId, patientA],
      ),
    );
    expect(ins.code).toBe('42501');
  });

  it('opens for Clinic A once enabled, isolates Clinic B, and ingests rx.approved idempotently', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`),
      insOwn: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, due_date) VALUES ($1, $2, '2026-12-26'::date)`,
        [w.a.clinicId, patientA],
      ),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, due_date) VALUES ($1, $2, '2026-12-26'::date)`,
        [w.b.clinicId, patientB],
      ),
      updB: await attempt(
        q,
        `UPDATE public.${TABLE} SET status = 'dismissed' WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delB: await attempt(q, `DELETE FROM public.${TABLE} WHERE clinic_id = $1`, [w.b.clinicId]),
      moveToB: await attempt(q, `UPDATE public.${TABLE} SET clinic_id = $1 WHERE clinic_id = $2`, [
        w.b.clinicId,
        w.a.clinicId,
      ]),
    }));

    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');

    const [b] = await owner.unsafe<{ status: string }[]>(
      `SELECT status FROM public.${TABLE} WHERE clinic_id = $1`,
      [w.b.clinicId],
    );
    expect(b?.status).toBe('pending');

    // Idempotent rx.approved ingestion inside clinic transaction
    const ev = {
      id: '00000000-0000-4000-8000-00000000f099',
      clinic_id: w.a.clinicId,
      type: 'rx.approved' as const,
      version: 1 as const,
      idempotency_key: `rx.approved:${rxA}:v1`,
      occurred_at: '2026-12-21T06:00:00.000Z',
      payload: {
        prescription_id: rxA,
        encounter_id: encounterA,
        patient_id: patientA,
        prescription_version: 1,
        approved_by: w.a.ownerId,
      },
    };
    const orm = s.orm('patientApp');
    const first = await withClinic(orm, asA(), (tx) => ingestRxApprovedEvent(tx, ev));
    const second = await withClinic(orm, asA(), (tx) => ingestRxApprovedEvent(tx, ev));

    expect(first.enqueued).toBe(true);
    expect(first.inserted).toBe(true);
    expect(first.dueDate).toBe('2026-12-28');
    expect(first.consentGranted).toBe(true);
    expect(first.language).toBe('hi');

    expect(second.enqueued).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.id).toBe(first.id);

    const [auditCount] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM public.audit_logs
       WHERE clinic_id = ${w.a.clinicId}
         AND action = 'followup_reminder.enqueued'
         AND entity_id = ${rxA}`;
    expect(auditCount?.n).toBe(1);
  });

  it('fills the list from approved prescriptions for the signed-in clinic only (T-053)', async () => {
    const [visit] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${w.a.clinicId}, ${patientA}, ${w.a.ownerId}, 2, 'completed')
      RETURNING id`;
    const approve = async (version: number, days: number) => {
      const [rx] = await owner<{ id: string }[]>`
        INSERT INTO public.prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
        VALUES (${w.a.clinicId}, ${visit?.id ?? ''}, ${version}, 'approved',
                ${JSON.stringify({ medications: [], follow_up: { after_days: days } })}::text::jsonb,
                now(), ${w.a.ownerId})
        RETURNING id`;
      return rx?.id ?? '';
    };
    const ingest = (clinicId: string) =>
      asRole(
        app,
        asA(),
        async (q) =>
          (await q`SELECT public.dk_followup_reminders_ingest(${clinicId}::uuid) AS n`)[0]
            ?.n as number,
      );
    const listed = (rx: string) => owner<{ status: string }[]>`
      SELECT status FROM public.dk_followup_reminders_items WHERE prescription_id = ${rx}`;

    const v1 = await approve(1, 10);
    expect(await ingest(w.a.clinicId)).toBe(1);
    expect(await ingest(w.a.clinicId)).toBe(0);
    expect(await ingest(w.b.clinicId)).toBe(0);
    // A corrected prescription replaces the earlier reminder.
    const v2 = await approve(2, 12);
    expect(await ingest(w.a.clinicId)).toBe(1);
    expect([(await listed(v1))[0]?.status, (await listed(v2))[0]?.status]).toEqual([
      'dismissed',
      'pending',
    ]);
  });

  it('does not count an agreement to an older notice, in the list or in new reminders (T-138)', async () => {
    const dock = new Hono<{ Variables: DockVariables }>();
    dock.use('*', async (c, next) => {
      c.set('clinic', asA());
      c.set('role', 'owner');
      c.set('db', s.orm('patientApp') as unknown as NonNullable<DockVariables['db']>);
      await next();
    });
    dock.route('/', createDockRouter(dockApi, createStaticEntitlements({ enabled: [DOCK] })));
    const shown = async () => {
      const res = await dock.request(`/queue?filter=all&patient_id=${patientA}`);
      const { items } = (await res.json()) as { items: { consent_granted: boolean }[] };
      expect(items.length).toBeGreaterThan(0);
      return [...new Set(items.map((i) => i.consent_granted))];
    };
    const say = (version: string) => owner`
      INSERT INTO public.consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by, recorded_at)
      VALUES (${w.a.clinicId}, ${patientA}, 'whatsapp_rx', true, ${version}, 'hi', ${w.a.ownerId}, clock_timestamp())`;
    expect(await shown()).toEqual([true]);
    await say('2026-12-v1');
    // Also where the reminder was made while the agreement still counted.
    expect(await shown()).toEqual([false]);

    const [visit] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${w.a.clinicId}, ${patientA}, ${w.a.ownerId}, 3, 'completed')
      RETURNING id`;
    await owner`
      INSERT INTO public.prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
      VALUES (${w.a.clinicId}, ${visit?.id ?? ''}, 1, 'approved',
              '{"medications": [], "follow_up": {"after_days": 9}}'::jsonb, now(), ${w.a.ownerId})`;
    await asRole(
      app,
      asA(),
      (q) => q`SELECT public.dk_followup_reminders_ingest(${w.a.clinicId}::uuid)`,
    );
    const [made] = await owner`
      SELECT consent_granted, language FROM public.dk_followup_reminders_items
       WHERE encounter_id = ${visit?.id ?? ''}`;
    expect(made).toEqual({ consent_granted: false, language: 'hi' });
    await say(CONSENT_NOTICE_VERSION);
    expect(await shown()).toEqual([true]);
  });

  it('ingests explicit due_date + reason, auto-closes returned patients, tracks overdue sent items, and searches q (T-160)', async () => {
    const [pat] = await owner<{ id: string }[]>`
      INSERT INTO public.patients (clinic_id, phone, full_name)
      VALUES (${w.a.clinicId}, '+919000099988', 'Synth Tracker Patient')
      RETURNING id`;
    const patId = pat?.id ?? '';

    const [origEnc] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${w.a.clinicId}, ${patId}, ${w.a.ownerId}, 10, 'completed', now() - interval '10 days')
      RETURNING id`;
    const [soon] = await owner<{ day: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + 4)::text AS day`;
    const explicitDue = soon?.day ?? '';
    const [rxExplicit] = await owner<{ id: string }[]>`
      INSERT INTO public.prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
      VALUES (
        ${w.a.clinicId}, ${origEnc?.id ?? ''}, 1, 'approved',
        ${JSON.stringify({
          medications: [],
          follow_up: { due_date: explicitDue, condition: 'BP recheck' },
        })}::text::jsonb,
        now() - interval '10 days', ${w.a.ownerId}
      )
      RETURNING id`;

    await asRole(
      app,
      asA(),
      (q) => q`SELECT public.dk_followup_reminders_ingest(${w.a.clinicId}::uuid)`,
    );
    const [ingested] = await owner<
      {
        id: string;
        due_date: string;
        reason: string | null;
        status: string;
      }[]
    >`
      SELECT id, due_date::text AS due_date, reason, status
        FROM public.dk_followup_reminders_items
       WHERE prescription_id = ${rxExplicit?.id ?? ''}`;
    expect(ingested?.due_date).toBe(explicitDue);
    expect(ingested?.reason).toBe('BP recheck');
    expect(ingested?.status).toBe('pending');

    // A patient reminded 3 days ago who has NOT returned appears under filter=overdue.
    const [patMissed] = await owner<{ id: string }[]>`
      INSERT INTO public.patients (clinic_id, phone, full_name)
      VALUES (${w.a.clinicId}, '+919000077766', 'Synth Missed Patient')
      RETURNING id`;
    const [missedRow] = await owner<{ id: string }[]>`
      INSERT INTO public.dk_followup_reminders_items (clinic_id, patient_id, due_date, status, channel, reason)
      VALUES (${w.a.clinicId}, ${patMissed?.id ?? ''}, (now() AT TIME ZONE 'Asia/Kolkata')::date - 3, 'sent', 'wa_me', 'Sugar review')
      RETURNING id`;

    const dock = new Hono<{ Variables: DockVariables }>();
    dock.use('*', async (c, next) => {
      c.set('clinic', asA());
      c.set('role', 'owner');
      c.set('db', s.orm('patientApp') as unknown as NonNullable<DockVariables['db']>);
      await next();
    });
    dock.route('/', createDockRouter(dockApi, createStaticEntitlements({ enabled: [DOCK] })));

    const overdueRes = await dock.request('/queue?filter=overdue');
    const overdueBody = (await overdueRes.json()) as {
      items: { id: string; days_overdue: number; reason: string }[];
      counts: { overdue: number };
      tracking: { overdue: number };
    };
    expect(overdueBody.items.some((i) => i.id === missedRow?.id)).toBe(true);
    expect(overdueBody.counts.overdue).toBeGreaterThanOrEqual(1);
    expect(overdueBody.tracking.overdue).toBe(overdueBody.counts.overdue);

    // Search by name and by last 4 digits. The text is in the body, never in the address.
    const search = (q: string) =>
      dock.request('/queue/search?filter=all', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q }),
      });
    const byName = await (await search('Tracker')).json();
    expect((byName as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([ingested?.id]);
    const byDigits = await (await search('7766')).json();
    expect((byDigits as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([
      missedRow?.id,
    ]);

    // When the patient returns for a later visit, ingest() auto-completes the reminder and logs zero-PII audit.
    const [returnEnc] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${w.a.clinicId}, ${patId}, ${w.a.ownerId}, 11, 'waiting', now())
      RETURNING id`;
    await asRole(
      app,
      asA(),
      (q) => q`SELECT public.dk_followup_reminders_ingest(${w.a.clinicId}::uuid)`,
    );
    const [closed] = await owner<
      {
        status: string;
        returned_encounter_id: string | null;
        returned_at: string | null;
      }[]
    >`
      SELECT status, returned_encounter_id, returned_at::text AS returned_at
        FROM public.dk_followup_reminders_items
       WHERE id = ${ingested?.id ?? ''}`;
    expect(closed?.status).toBe('completed');
    expect(closed?.returned_encounter_id).toBe(returnEnc?.id);
    expect(closed?.returned_at).toBeTruthy();

    const [retAudit] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM public.audit_logs
       WHERE clinic_id = ${w.a.clinicId}
         AND action = 'followup_reminder.returned'
         AND entity_id = ${ingested?.id ?? ''}`;
    expect(retAudit?.n).toBe(1);

    // Concurrent ingest() calls on a patient return produce only 1 audit row, invalid calendar dates
    // (like 2026-02-30) do not crash ingest, and dk_followup_reminders_set_sent bumps contact_attempts.
    await owner`
      INSERT INTO public.prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
      VALUES (
        ${w.a.clinicId}, ${returnEnc?.id ?? ''}, 1, 'approved',
        ${JSON.stringify({
          medications: [],
          follow_up: { due_date: '2026-02-30', condition: 'Bad date test' },
        })}::text::jsonb,
        now(), ${w.a.ownerId}
      )`;

    const [patRace] = await owner<{ id: string }[]>`
      INSERT INTO public.patients (clinic_id, phone, full_name)
      VALUES (${w.a.clinicId}, '+919000088855', 'Synth Race Patient')
      RETURNING id`;
    const [raceOrigEnc] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${w.a.clinicId}, ${patRace?.id ?? ''}, ${w.a.ownerId}, 12, 'completed', now() - interval '4 days')
      RETURNING id`;
    const [raceReminder] = await owner<{ id: string; due_date: string }[]>`
      INSERT INTO public.dk_followup_reminders_items (clinic_id, patient_id, encounter_id, due_date, status, channel)
      VALUES (${w.a.clinicId}, ${patRace?.id ?? ''}, ${raceOrigEnc?.id ?? ''}, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'pending', 'wa_me')
      RETURNING id, due_date::text AS due_date`;

    await owner`
      SELECT public.dk_followup_reminders_set_sent(
        ${w.a.clinicId}::uuid,
        ${raceReminder?.id ?? ''}::uuid,
        ${JSON.stringify({ date: raceReminder?.due_date ?? '' })}::text::jsonb,
        true
      )`;
    const [afterSetSent] = await owner<
      { status: string; contact_attempts: number; last_contacted_at: string | null }[]
    >`
      SELECT status, contact_attempts, last_contacted_at::text AS last_contacted_at
        FROM public.dk_followup_reminders_items
       WHERE id = ${raceReminder?.id ?? ''}`;
    expect(afterSetSent?.status).toBe('sent');
    expect(afterSetSent?.contact_attempts).toBe(1);
    expect(afterSetSent?.last_contacted_at).toBeTruthy();

    await owner`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${w.a.clinicId}, ${patRace?.id ?? ''}, ${w.a.ownerId}, 13, 'waiting', now())`;
    await Promise.all([
      asRole(
        app,
        asA(),
        (q) => q`SELECT public.dk_followup_reminders_ingest(${w.a.clinicId}::uuid)`,
      ),
      asRole(
        app,
        asA(),
        (q) => q`SELECT public.dk_followup_reminders_ingest(${w.a.clinicId}::uuid)`,
      ),
    ]);
    const [raceAudit] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM public.audit_logs
       WHERE clinic_id = ${w.a.clinicId}
         AND action = 'followup_reminder.returned'
         AND entity_id = ${raceReminder?.id ?? ''}`;
    expect(raceAudit?.n).toBe(1);
  });

  it('keeps a reminder when the visit was far too early or was cancelled after all (T-160)', async () => {
    const clinic = w.a.clinicId;
    const [pat] = await owner<{ id: string }[]>`
      INSERT INTO public.patients (clinic_id, phone, full_name)
      VALUES (${clinic}, '+919000066655', 'Synth Early Patient') RETURNING id`;
    const patient = pat?.id ?? '';
    const [far] = await owner<{ id: string }[]>`
      INSERT INTO public.dk_followup_reminders_items (clinic_id, patient_id, due_date, created_at)
      VALUES (${clinic}, ${patient}, (now() AT TIME ZONE 'Asia/Kolkata')::date + 8, now() - interval '1 day')
      RETURNING id`;
    const [near] = await owner<{ id: string }[]>`
      INSERT INTO public.dk_followup_reminders_items (clinic_id, patient_id, due_date, status, sent_at, created_at)
      VALUES (${clinic}, ${patient}, (now() AT TIME ZONE 'Asia/Kolkata')::date + 7, 'sent', now(), now() - interval '1 day')
      RETURNING id`;
    const [visit] = await owner<{ id: string }[]>`
      INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${clinic}, ${patient}, ${w.a.ownerId}, 21, 'waiting') RETURNING id`;
    const statusOf = async (id: string | undefined) => {
      await asRole(
        app,
        asA(),
        (q) => q`SELECT public.dk_followup_reminders_ingest(${clinic}::uuid)`,
      );
      const [row] = await owner<{ status: string; returned_encounter_id: string | null }[]>`
        SELECT status, returned_encounter_id FROM public.dk_followup_reminders_items
         WHERE id = ${id ?? ''}`;
      return row;
    };
    expect(await statusOf(far?.id)).toEqual({ status: 'pending', returned_encounter_id: null });
    expect(await statusOf(near?.id)).toEqual({
      status: 'completed',
      returned_encounter_id: visit?.id,
    });
    await owner`UPDATE public.encounters SET status = 'cancelled' WHERE id = ${visit?.id ?? ''}`;
    expect(await statusOf(near?.id)).toEqual({ status: 'sent', returned_encounter_id: null });
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    expect(await countAs(asA())).toBe(0);
  });
});
