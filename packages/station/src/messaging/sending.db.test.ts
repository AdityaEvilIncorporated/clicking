import { randomUUID } from 'node:crypto';
import { createDb, withClinic } from '@clinic-os/db/client';
import { encryptIntegrationSecrets, deriveIntegrationsKey } from '@clinic-os/db/crypto';
import {
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  PATIENT_SWEEPER_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../integrations/email-adapters';
import { addMessage, finishMessage, latestDeliveries, runWhatsAppJob } from './index';

/*
 * T-053: the whole way of an automatic message on a real Postgres, with a made-up Meta. The sender
 * runs under its real login (clinic_storage_sweeper).
 */

const s = openStack();
const owner = s.patient;
const pool = createDb(PATIENT_APP_URL, { max: 6 });
const PHONE = `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const env = {
  CONTROL_DATABASE_URL: CONTROL_APP_URL,
  STORAGE_SWEEPER_DATABASE_URL: PATIENT_SWEEPER_URL,
  CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
};
/** 10:00 in India, on a fifth minute. */
const TEN_AM = Date.parse('2026-12-24T04:30:00Z');
let w: World;

interface Sent {
  to: string;
  reference: string;
  template: string;
  raw: string;
}
let sent: Sent[] = [];
let answer: () => Response | Promise<Response>;
const meta: FetchLike = async (_url, init) => {
  const raw = String(init?.body);
  const body = JSON.parse(raw) as {
    to: string;
    biz_opaque_callback_data: string;
    template: { name: string };
  };
  sent.push({
    to: body.to,
    reference: body.biz_opaque_callback_data,
    template: body.template.name,
    raw,
  });
  return answer();
};
const run = (now = TEN_AM) => runWhatsAppJob(env, now, { fetch: meta });

async function connect(provider: 'meta_cloud' | 'fake' | null) {
  await s.control`DELETE FROM provider_configs WHERE kind = 'whatsapp'`;
  if (!provider) return;
  const key = await deriveIntegrationsKey(DEV_CLINIC_DB_ENCRYPTION_KEY);
  const secret = await encryptIntegrationSecrets(key, 'whatsapp', provider, {
    accessToken: 'test-token',
    testNumbers: PHONE,
  });
  await s.control`INSERT INTO provider_configs (kind, provider_id, settings, secret_enc)
                  VALUES ('whatsapp', ${provider}, '{"phoneNumberId":"12345"}'::jsonb, ${secret})`;
}
const setSwitch = (enabled: boolean, limit = 100) => s.control`
  INSERT INTO clinic_whatsapp (clinic_id, enabled, monthly_limit) VALUES (${w.a.clinicId}, ${enabled}, ${limit})
  ON CONFLICT (clinic_id) DO UPDATE SET enabled = ${enabled}, monthly_limit = ${limit}`;
const consent = (granted: boolean, language = 'hi', version = CONSENT_NOTICE_VERSION) => owner`
  INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
  VALUES (${w.a.clinicId}, ${w.a.patientId}, 'whatsapp_rx', ${granted}, ${version}, ${language}, ${w.a.ownerId})`;
const reply = (phone: string | null, stop: boolean, at: string, user: string | null = null) =>
  s.patientApp`SELECT app.whatsapp_reply(${phone}, ${user}, ${stop}, ${at}::timestamptz) AS done`;
const asClinic = { userId: '', clinicId: '' };

const add = (
  key = randomUUID(),
  kind: 'lab_ready' | 'rx_ready' = 'lab_ready',
  entityId = randomUUID(),
) =>
  withClinic(pool.db, asClinic, (tx) =>
    addMessage(tx, {
      kind,
      entityId,
      patientId: w.a.patientId,
      language: 'en',
      key: `test:${key}`,
    }),
  );
const row = async (id: string | null) =>
  (
    await owner<{ status: string; reason: string | null; attempts: number }[]>`
      SELECT status, reason, attempts FROM whatsapp_messages WHERE id = ${id}`
  )[0];
const status = async (
  id: string | null,
  wamid: string,
  state: string,
  reason: string | null = null,
) =>
  (
    await s.patientApp`SELECT app.whatsapp_status(${id}, ${wamid}, ${state}, ${reason}, 'IN.42') AS changed`
  )[0]?.changed as boolean;

beforeAll(async () => {
  w = await buildWorld(s);
  Object.assign(asClinic, { userId: w.a.ownerId, clinicId: w.a.clinicId });
  await owner`UPDATE patients SET phone = ${PHONE} WHERE id = ${w.a.patientId}`;
  for (const dock of ['followup-reminders', 'appointments']) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${w.a.clinicId}, ${dock}, true, 'override')`;
  }
  await refreshMirror(s, w.a.clinicId);
});
beforeEach(async () => {
  sent = [];
  answer = () => Response.json({ messages: [{ id: `wamid.${randomUUID()}` }] });
  await owner`DELETE FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`;
  await owner`DELETE FROM whatsapp_opt_outs WHERE phone = ${PHONE}`;
  await owner`DELETE FROM dk_followup_reminders_items WHERE clinic_id = ${w.a.clinicId}`;
  await owner`DELETE FROM dk_appointments_bookings WHERE clinic_id = ${w.a.clinicId}`;
  await connect('meta_cloud');
  await setSwitch(true);
  await consent(true);
  await run(); // copies the switch
});
afterAll(async () => {
  await connect(null);
  await s.control`DELETE FROM clinic_whatsapp WHERE clinic_id = ${w.a.clinicId}`;
  await owner`UPDATE whatsapp_clinics SET enabled = false`;
  await pool.sql.end();
  await s.end();
});

describe('who may get a message', () => {
  it('is off for a clinic that nobody turned on, and without a connection that can send', async () => {
    await s.control`DELETE FROM clinic_whatsapp WHERE clinic_id = ${w.a.clinicId}`;
    await run();
    expect(await add()).toMatchObject({ outcome: 'off', messageId: null });
    await setSwitch(true);
    await connect(null);
    await run();
    expect((await add()).outcome).toBe('off');
    await connect('fake');
    await run();
    expect((await add()).outcome).toBe('ok');
    expect(await run()).toBe(1);
    expect(sent).toEqual([]);
  });

  it('checks consent when the message is asked for and again when it is sent', async () => {
    await consent(false);
    expect((await add()).outcome).toBe('no_consent');
    await consent(true);
    const m = await add();
    expect(m.outcome).toBe('ok');
    await consent(false);
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'no_consent' });
  });

  it('does not count an agreement to an older notice, asked for or already waiting (T-138)', async () => {
    const m = await add();
    expect(m.outcome).toBe('ok');
    await consent(true, 'hi', '2026-12-v1');
    expect((await add()).outcome).toBe('no_consent');
    expect(await run()).toBe(0);
    expect(sent).toEqual([]);
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'no_consent' });
  });

  it('honours STOP at once, by number or by Meta’s id, until a later START', async () => {
    const m = await add();
    await reply(PHONE, true, '2026-12-24T04:00:00Z');
    await run();
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'opted_out' });
    expect((await add()).outcome).toBe('opted_out');
    // An older START that Meta repeats late must not undo it.
    await reply(PHONE, false, '2026-12-24T03:59:00Z');
    expect((await add()).outcome).toBe('opted_out');
    await reply(PHONE, false, '2026-12-24T04:05:00Z');
    const next = await add();
    expect(next.outcome).toBe('ok');
    await run();
    await status(next.messageId, 'x', 'delivered');
    await status(null, (await wamidOf(next.messageId)) ?? '', 'delivered');
    await reply(null, true, '2026-12-24T05:00:00Z', 'IN.42');
    expect((await add()).outcome).toBe('opted_out');
  });

  it('ignores a STOP from a number no clinic knows', async () => {
    const [r] = await reply('+14155550100', true, '2026-12-24T04:00:00Z');
    expect(r?.done).toBe(false);
    expect(await owner`SELECT 1 FROM whatsapp_opt_outs WHERE phone = '+14155550100'`).toHaveLength(
      0,
    );
  });

  it('stops at the monthly limit, also when requests come together', async () => {
    await setSwitch(true, 2);
    await run();
    const outcomes = await Promise.all([1, 2, 3, 4, 5].map(() => add(undefined, 'rx_ready')));
    expect(outcomes.map((o) => o.outcome).sort()).toEqual([
      'limit_reached',
      'limit_reached',
      'limit_reached',
      'ok',
      'ok',
    ]);
  });
});

const wamidOf = async (id: string | null) =>
  (
    await owner<
      { id: string }[]
    >`SELECT provider_message_id AS id FROM whatsapp_messages WHERE id = ${id}`
  )[0]?.id;

describe('each message once', () => {
  it('sends one message for one key, whoever asks and however often the job runs', async () => {
    const key = randomUUID();
    const first = await add(key);
    expect((await add(key)).outcome).toBe('already');
    await Promise.all([run(), run(), run()]);
    await run();
    expect((await add(key)).outcome).toBe('already');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: PHONE.slice(1),
      reference: first.messageId,
      template: 'soma_report_ready',
    });
    expect(await row(first.messageId)).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('never repeats a message whose outcome is unknown', async () => {
    const key = randomUUID();
    answer = () => Promise.reject(new Error('timeout'));
    const m = await add(key);
    await run();
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'unknown' });
    expect((await add(key)).outcome).toBe('unknown');
    await run();
    expect(sent).toHaveLength(1);
    // It did arrive after all.
    expect(await status(m.messageId, 'wamid.late', 'delivered')).toBe(true);
    expect((await row(m.messageId))?.status).toBe('delivered');
  });

  it('closes a message that was being sent when a run stopped', async () => {
    const m = await add(undefined, 'rx_ready');
    await owner`UPDATE whatsapp_messages SET updated_at = now() - interval '11 minutes' WHERE id = ${m.messageId}`;
    await run();
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'unknown' });
    expect(sent).toEqual([]);
  });

  it('waits and tries again when Meta is busy, and lets staff retry a refused one', async () => {
    const key = randomUUID();
    answer = () => Response.json({ error: { code: 130429 } }, { status: 429 });
    const m = await add(key);
    await run();
    expect(await row(m.messageId)).toMatchObject({ status: 'waiting', attempts: 1 });
    await run();
    expect(sent).toHaveLength(1);
    await owner`UPDATE whatsapp_messages SET next_attempt_at = now() WHERE id = ${m.messageId}`;
    answer = () => Response.json({ error: { code: 131026 } }, { status: 400 });
    await run();
    expect(await row(m.messageId)).toMatchObject({ status: 'failed', reason: 'not_on_whatsapp' });
    answer = () => Response.json({ messages: [{ id: 'wamid.again' }] });
    expect((await add(key)).outcome).toBe('ok');
    await run();
    expect((await row(m.messageId))?.status).toBe('sent');
  });

  it('moves a state forward only', async () => {
    const m = await add();
    await run();
    const id = (await wamidOf(m.messageId)) ?? '';
    expect(await status(m.messageId, id, 'read')).toBe(true);
    expect(await status(m.messageId, id, 'read')).toBe(false);
    expect(await status(m.messageId, id, 'delivered')).toBe(false);
    expect(await status(m.messageId, id, 'failed', 'meta_error')).toBe(false);
    expect(await status(randomUUID(), 'wamid.nobody', 'read')).toBe(false);
    expect((await row(m.messageId))?.status).toBe('read');
  });
});

describe('reminders', () => {
  const day = async (offset: number) =>
    (
      await owner<{ d: string }[]>`
        SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + ${offset}::int)::text AS d`
    )[0]?.d ?? '';

  it('come from approved prescriptions, once, and mark the list', async () => {
    const rx = randomUUID();
    const visit = randomUUID();
    await owner`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status, created_at)
                VALUES (${visit}, ${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 77, 'completed', now() - interval '6 days')`;
    // The world's own visit is from today, which would mean the patient has already come back.
    await owner`UPDATE encounters SET created_at = now() - interval '30 days' WHERE id = ${w.a.encounterId}`;
    await owner`INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
                VALUES (${rx}, ${w.a.clinicId}, ${visit}, 1, 'approved',
                        '{"medications":[],"follow_up":{"after_days":7}}'::jsonb, now() - interval '6 days', ${w.a.doctorId})`;
    await run(Date.parse('2026-12-24T17:30:00Z')); // 23:00: too late in the day
    expect(sent).toEqual([]);
    await run();
    await run();
    expect(sent.map((m) => m.template)).toEqual(['soma_followup_reminder']);
    const [item] = await owner`
      SELECT status, channel, due_date::text AS due FROM dk_followup_reminders_items WHERE prescription_id = ${rx}`;
    expect(item).toEqual({ status: 'sent', channel: 'meta_cloud', due: await day(1) });

    // Meta says it failed: back in the list for staff.
    const [m] = await owner<{ id: string; wamid: string }[]>`
      SELECT id, provider_message_id AS wamid FROM whatsapp_messages WHERE kind = 'followup_reminder' AND clinic_id = ${w.a.clinicId}`;
    await status(m?.id ?? null, m?.wamid ?? '', 'failed', 'not_on_whatsapp');
    const [after] = await owner`
      SELECT status, channel FROM dk_followup_reminders_items WHERE prescription_id = ${rx}`;
    expect(after).toEqual({ status: 'pending', channel: 'wa_me' });
    await run();
    expect(sent).toHaveLength(1);

    // Once the patient has been back, nothing more is due.
    await owner`INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status)
                VALUES (${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 78, 'completed')`;
    await owner`DELETE FROM whatsapp_messages WHERE clinic_id = ${w.a.clinicId}`;
    await run();
    expect(sent).toHaveLength(1);
  });

  it('go out for tomorrow’s booked appointments of known patients only', async () => {
    const book = async (offset: number, time: string, patient: string | null, state = 'booked') => {
      const [b] = await owner<{ id: string }[]>`
        INSERT INTO dk_appointments_bookings
          (clinic_id, patient_id, patient_phone, patient_name, slot_date, slot_time, status, created_at)
        VALUES (${w.a.clinicId}, ${patient}, ${PHONE}, 'Test Patient A', ${await day(offset)}::date,
                ${time}::time, ${state}, now() - interval '2 days')
        RETURNING id`;
      return b?.id ?? '';
    };
    const good = await book(1, '10:30', w.a.patientId);
    await book(1, '11:00', null);
    await book(1, '11:30', w.a.patientId, 'cancelled');
    await book(3, '10:30', w.a.patientId);
    await run();
    expect(sent.map((m) => m.template)).toEqual(['soma_appointment_reminder']);
    const seen = await withClinic(pool.db, asClinic, (tx) =>
      latestDeliveries(tx, 'appointment_reminder', [good]),
    );
    expect(seen.get(good)).toEqual({
      state: 'sent',
      reason: null,
      details: { date: await day(1), time: '10:30' },
    });
    const marked = await owner`
      SELECT id FROM dk_appointments_bookings WHERE clinic_id = ${w.a.clinicId} AND reminder_sent_at IS NOT NULL`;
    expect(marked.map((b) => b.id as string)).toEqual([good]);
  });

  it('are dropped when the appointment is cancelled before the send', async () => {
    const [b] = await owner<{ id: string }[]>`
      INSERT INTO dk_appointments_bookings
        (clinic_id, patient_id, patient_phone, patient_name, slot_date, slot_time, created_at)
      VALUES (${w.a.clinicId}, ${w.a.patientId}, ${PHONE}, 'Test Patient A', ${await day(1)}::date, '12:00', now() - interval '2 days')
      RETURNING id`;
    await owner`SELECT app.whatsapp_plan()`;
    await owner`UPDATE dk_appointments_bookings SET status = 'cancelled' WHERE id = ${b?.id ?? ''}`;
    await run();
    expect(sent).toEqual([]);
    const [m] =
      await owner`SELECT status, reason FROM whatsapp_messages WHERE entity_id = ${b?.id ?? ''}`;
    expect(m).toEqual({ status: 'failed', reason: 'not_needed' });
  });
});

describe('what is kept and what is shown', () => {
  it('holds no number, name or text in the messages, the history or the logs', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation(
        (...a: unknown[]) => void lines.push(a.join(' ')),
      );
    }
    const m = await add();
    await run();
    await status(m.messageId, (await wamidOf(m.messageId)) ?? '', 'delivered');
    expect(
      await runWhatsAppJob(
        { ...env, STORAGE_SWEEPER_DATABASE_URL: 'postgres://x:y@127.0.0.1:1/z' },
        TEN_AM,
      ),
    ).toBe(0);
    vi.restoreAllMocks();
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      { level: 'error', code: 'WHATSAPP_RUN_FAILED' },
    ]);
    const kept = JSON.stringify([
      await owner`SELECT * FROM whatsapp_messages WHERE id = ${m.messageId}`,
      await owner`SELECT * FROM audit_logs WHERE entity_id = ${m.messageId}`,
    ]);
    expect(kept).toContain('whatsapp.sent');
    expect(kept).not.toContain(PHONE.slice(1));
    expect(kept).not.toMatch(/Test Patient|Test Clinic|test-token/);
    expect(sent[0]?.raw).not.toContain('Test Patient');
  });

  it('gives the sender’s login no table, and no clinic another clinic’s message', async () => {
    const m = await add();
    for (const table of ['patients', 'consents', 'whatsapp_messages', 'whatsapp_opt_outs']) {
      await expect(s.storageSweeper.unsafe(`SELECT 1 FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(s.patientApp`SELECT * FROM app.whatsapp_claim()`).rejects.toMatchObject({
      code: '42501',
    });
    const ctxB = { userId: w.b.ownerId, clinicId: w.b.clinicId };
    await withClinic(pool.db, ctxB, (tx) =>
      finishMessage(tx, m.messageId ?? '', { ok: true, messageId: 'wamid.stolen' }),
    );
    expect((await row(m.messageId))?.status).toBe('waiting');
    await s.patientApp.begin(async (q) => {
      expect((await attempt(q, `UPDATE whatsapp_messages SET status = 'read'`)).code).toBe('42501');
    });
  });
});
