import { randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_PARTS } from './clinic-export';
import { createApp } from './index';

/*
 * T-145: the owner downloads everything of their own clinic, also what features that are now off
 * recorded, and nobody gets anything of another clinic. Every feature is off in Clinic A.
 */

const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
const ORIGIN = 'http://localhost:5173';
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  storage,
});

let w: World;
let ownerA = '';
let ownerB = '';
let doctorA = '';

const send = (cookie: string, method: string, path: string) =>
  app.request(path, { method, headers: { origin: ORIGIN, cookie } });
async function call(cookie: string, method: string, path: string) {
  const res = await send(cookie, method, path);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function signIn(email: string): Promise<string> {
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  const res = await post('/api/auth/sign-in/email-otp', {
    email,
    otp: inbox.take('email', email)?.otp,
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

const start = async (cookie: string): Promise<string> => {
  const { status, body } = await call(cookie, 'POST', '/api/clinic-export');
  expect(status).toBe(201);
  return body.id as string;
};

/** One sheet, all pages, as objects. */
async function sheet(cookie: string, id: string, part: string) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const q: string = new URLSearchParams({
      export: id,
      ...(cursor ? { cursor } : {}),
    }).toString();
    const { status, body } = await call(cookie, 'GET', `/api/clinic-export/parts/${part}?${q}`);
    expect([part, status]).toEqual([part, 200]);
    for (const row of body.rows as unknown[][]) {
      rows.push(
        Object.fromEntries((body.columns as string[]).map((column, i) => [column, row[i]])),
      );
    }
    cursor = body.next as string | null;
    pages += 1;
  } while (cursor);
  return { rows, pages };
}

const RX = {
  chief_complaints: [{ text: 'Fever', source_quote: null, confidence: null }],
  diagnosis: [{ text: 'Viral fever', certainty: null, source_quote: null, confidence: null }],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 5, condition: null, source_quote: null },
  audio_quality: null,
  medications: [
    {
      brand: 'Testbrand',
      generic_salt: 'Testamol',
      dose: '1 tablet',
      frequency: 'BD',
      duration: { value: 1, unit: 'days' },
      route: 'oral',
      instructions: null,
      source_quote: null,
      confidence: null,
    },
    {
      brand: 'Other',
      generic_salt: null,
      dose: null,
      frequency: null,
      duration: null,
      route: null,
      instructions: null,
      source_quote: null,
      confidence: null,
    },
  ],
};

const reportId = randomUUID();

/** One row in every table that a sheet reads, marked with the clinic's letter. */
async function fill(c: ClinicWorld, tag: 'A' | 'B') {
  const p = s.patient;
  const ids = [c.clinicId, c.encounterId, c.patientId, c.ownerId] as const;
  const [clinic, encounter, patient, owner] = ids;
  await p`UPDATE prescriptions SET structured_rx = ${p.json(RX)} WHERE id = ${c.prescriptionId}`;
  await p`INSERT INTO dk_vitals_panel_entries (clinic_id, patient_id, encounter_id, pulse, recorded_by)
          VALUES (${clinic}, ${patient}, ${encounter}, 72, ${owner})`;
  await p`INSERT INTO dk_appointments_bookings (clinic_id, patient_phone, patient_name, slot_date, slot_time)
          VALUES (${clinic}, '+919000000001', ${`Booked ${tag}`}, '2026-12-01', '10:30')`;
  await p`INSERT INTO dk_followup_reminders_items (clinic_id, patient_id, due_date) VALUES (${clinic}, ${patient}, '2026-12-05')`;
  await p`INSERT INTO dk_reception_queue_checkins (clinic_id, encounter_id, patient_id, notice_version, checked_in_by)
          VALUES (${clinic}, ${encounter}, ${patient}, 'test', ${owner})`;
  const bill = randomUUID();
  await p`INSERT INTO dk_billing_invoices (id, clinic_id, patient_id, invoice_number, invoice_date, seq_number,
                                           status, subtotal_paise, total_paise, paid_paise, issued_by)
          VALUES (${bill}, ${clinic}, ${patient}, ${`INV-${tag}`}, '2026-12-01', 1, 'paid', 50050, 50050, 50050, ${owner})`;
  await p`INSERT INTO dk_billing_line_items (clinic_id, invoice_id, category, description, unit_price_paise, taxable_paise, line_total_paise)
          VALUES (${clinic}, ${bill}, 'other', ${`Item ${tag}`}, 50050, 50050, 50050)`;
  await p`INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by) VALUES (${clinic}, ${bill}, 'cash', 50050, ${owner})`;
  await p`INSERT INTO dk_billing_refunds (clinic_id, invoice_id, amount_paise, method, reason, refunded_by) VALUES (${clinic}, ${bill}, 100, 'cash', 'Test', ${owner})`;
  await p`INSERT INTO dk_billing_cash_outs (clinic_id, amount_paise, purpose, paid_by) VALUES (${clinic}, 100, ${`Paper ${tag}`}, ${owner})`;
  await p`INSERT INTO dk_fee_tally_cash_outs (clinic_id, amount_paise, purpose, paid_by) VALUES (${clinic}, 100, ${`Tea ${tag}`}, ${owner})`;
  for (const dock of ['billing', 'fee_tally']) {
    await p.unsafe(
      `INSERT INTO dk_${dock}_day_closes (clinic_id, business_date, opening_cash_paise, cash_received_paise,
         ${dock === 'billing' ? 'cash_refunded_paise,' : ''} expected_cash_paise, counted_cash_paise, difference_paise, closed_by)
       VALUES ($1, '2026-12-01', 0, 100, ${dock === 'billing' ? '0,' : ''} 100, 100, 0, $2)`,
      [clinic, owner],
    );
  }
  await p`INSERT INTO dk_fee_tally_entries (clinic_id, encounter_id, patient_id, recorded_by) VALUES (${clinic}, ${encounter}, ${patient}, ${owner})`;
  await p`INSERT INTO dk_templates_formulary_templates (clinic_id, name, medications)
          VALUES (${clinic}, ${`Template ${tag}`}, ${p.json(RX.medications)})`;
  const order = randomUUID();
  const item = randomUUID();
  const key = `clinics/${clinic}/lab/${order}.png`;
  await p`INSERT INTO dk_lab_lite_orders (id, clinic_id, patient_id, order_number, ordered_by)
          VALUES (${order}, ${clinic}, ${patient}, 1, ${owner})`;
  await p`INSERT INTO dk_lab_lite_order_items (id, clinic_id, order_id, test_name, sample_type)
          VALUES (${item}, ${clinic}, ${order}, 'Sugar', 'Blood')`;
  await p`UPDATE dk_lab_lite_orders SET status = 'collected', collected_by = ${owner}, collected_at = now()
           WHERE id = ${order}`;
  for (const [version, value] of [
    [1, 'old'],
    [2, `new ${tag}`],
  ] as const) {
    await p`INSERT INTO dk_lab_lite_results (clinic_id, order_id, order_item_id, version, value, entered_by)
            VALUES (${clinic}, ${order}, ${item}, ${version}, ${value}, ${owner})`;
    if (version === 2) {
      await p`INSERT INTO dk_lab_lite_results (id, clinic_id, order_id, version, file_key, file_type, file_size, entered_by)
              VALUES (${tag === 'A' ? reportId : randomUUID()}, ${clinic}, ${order}, 2, ${key}, 'image/png', 3, ${owner})`;
    }
    await p`UPDATE dk_lab_lite_orders SET status = 'resulted', result_version = ${version},
                   resulted_by = ${owner}, resulted_at = now() WHERE id = ${order}`;
  }
  await storage.put(key, new TextEncoder().encode(`lab ${tag}`), { contentType: 'image/png' });
  await storage.put(
    `clinics/${clinic}/rx/${c.approvedPrescriptionId}/v1.pdf`,
    new TextEncoder().encode(`pdf ${tag}`),
    { contentType: 'application/pdf' },
  );
}

beforeAll(async () => {
  w = await buildWorld(s);
  await fill(w.a, 'A');
  await fill(w.b, 'B');
  // Clinic A has nothing switched on any more.
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
    SELECT ${w.a.clinicId}, id, false, 'override', 'test' FROM docks
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
  await refreshMirror(s, w.a.clinicId);
  ownerA = await signIn(`owner-${w.a.ownerId}@example.test`);
  ownerB = await signIn(`owner-${w.b.ownerId}@example.test`);
  doctorA = await signIn(`doctor-${w.a.doctorId}@example.test`);
});
afterAll(async () => {
  await s.end();
});

describe('the owner’s download', () => {
  it('has every sheet of a clinic whose features are all off, and nothing of another clinic', async () => {
    const id = await start(ownerA);
    const empty: string[] = [];
    let text = '';
    for (const part of EXPORT_PARTS) {
      const { rows } = await sheet(ownerA, id, part.id);
      if (rows.length === 0) empty.push(part.id);
      text += JSON.stringify(rows);
    }
    expect(empty).toEqual([]);
    for (const mine of ['Test Patient A', 'Booked A', 'INV-A', 'Paper A', 'Tea A', 'Template A'])
      expect(text).toContain(mine);
    expect(text).toContain('new A');
    expect(text).not.toMatch(
      /Test Patient B|Booked B|INV-B|Item B|Paper B|Tea B|Template B|new B|"old"/,
    );
    for (const other of [w.b.clinicId, w.b.patientId, w.b.encounterId, w.b.ownerId])
      expect(text).not.toContain(other);
  });

  it('shows names, rupees and medicines in plain words, and leaves an unspoken dose empty', async () => {
    const id = await start(ownerA);
    expect((await sheet(ownerA, id, 'payments')).rows).toMatchObject([
      { 'Bill number': 'INV-A', 'Amount (₹)': 500.5, 'Received by': 'Test Owner' },
    ]);
    expect((await sheet(ownerA, id, 'visits')).rows[0]).toMatchObject({ Doctor: 'Test Doctor' });
    const { rows } = await sheet(ownerA, id, 'medicines');
    expect(rows).toMatchObject([
      { Status: 'Draft, not approved', Medicine: 'Testbrand', 'For how long': '1 day' },
      { Medicine: 'Other', Dose: null, 'How often': null, 'For how long': null },
    ]);
    expect((await sheet(ownerA, id, 'prescriptions')).rows).toContainEqual(
      expect.objectContaining({ Diagnosis: 'Viral fever', 'Follow-up': 'After 5 days' }),
    );
  });

  it('gives the prescription PDF and the lab report, and no file of another clinic', async () => {
    const id = await start(ownerA);
    const { body } = await call(ownerA, 'GET', `/api/clinic-export/files?export=${id}`);
    const names = (body.files as { id: string; name: string }[]).map((f) => f.name).sort();
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^Lab reports\/\d{4}-\d\d-\d\d Test Patient A [0-9a-f]{8}\.png$/);
    expect(names[1]).toMatch(/^Prescriptions\/\d{4}-\d\d-\d\d Test Patient A [0-9a-f]{8}\.pdf$/);
    const file = (which: string) =>
      send(ownerA, 'GET', `/api/clinic-export/files/${which}?export=${id}`);
    expect(await (await file(reportId)).text()).toBe('lab A');
    expect(await (await file(w.a.approvedPrescriptionId)).text()).toBe('pdf A');
    expect((await file(w.b.approvedPrescriptionId)).status).toBe(404);
  });

  it('gets every row once when there is more than one page', async () => {
    // One transaction, so all have the same time and only the id keeps them apart.
    await s.patient`INSERT INTO patients (clinic_id, phone, full_name)
      SELECT ${w.b.clinicId}, '+919000000002', 'Many ' || n FROM generate_series(1, 2100) n`;
    const all = 2101;
    const { rows, pages } = await sheet(ownerB, await start(ownerB), 'patients');
    expect(pages).toBe(3);
    expect(rows).toHaveLength(all);
    expect(new Set(rows.map((r) => r['Patient ID'])).size).toBe(all);
  });
});

describe('who may download', () => {
  it('refuses a doctor who is not the owner, and anyone who is not signed in', async () => {
    const id = await start(ownerA);
    for (const [method, path] of [
      ['POST', '/api/clinic-export'],
      ['GET', `/api/clinic-export/parts/patients?export=${id}`],
      ['GET', `/api/clinic-export/files?export=${id}`],
      ['GET', `/api/clinic-export/files/${reportId}?export=${id}`],
    ] as const) {
      expect([path, (await call(doctorA, method, path)).status]).toEqual([path, 403]);
      expect([path, (await app.request(path, { method })).status]).toEqual([path, 401]);
    }
  });

  it('writes each download in the activity log, and refuses a page without that entry', async () => {
    const id = await start(ownerA);
    const [entry] = await s.patient`SELECT * FROM audit_logs WHERE id = ${id}`;
    expect(entry).toMatchObject({
      clinic_id: w.a.clinicId,
      actor_user_id: w.a.ownerId,
      action: 'clinic.data_exported',
    });
    const get = async (cookie: string, q: string) =>
      (await call(cookie, 'GET', `/api/clinic-export/parts/patients${q}`)).status;
    expect(await get(ownerA, '')).toBe(400);
    expect(await get(ownerA, `?export=${randomUUID()}`)).toBe(409);
    // Another clinic's owner can't use it, and an old one is over.
    expect(await get(ownerB, `?export=${id}`)).toBe(409);
    const old = randomUUID();
    await s.patient`INSERT INTO audit_logs (id, clinic_id, actor_user_id, action, entity_type, occurred_at)
      VALUES (${old}, ${w.a.clinicId}, ${w.a.ownerId}, 'clinic.data_exported', 'clinic', now() - interval '7 hours')`;
    expect(await get(ownerA, `?export=${old}`)).toBe(409);
    expect(await get(ownerA, `?export=${id}&cursor=nonsense`)).toBe(400);
  });

  it('leaves out the name, number and files of an erased patient', async () => {
    const id = await start(ownerB);
    await s.patient`UPDATE dk_appointments_bookings SET patient_id = ${w.b.patientId}, reason = 'Private'
                     WHERE clinic_id = ${w.b.clinicId}`;
    const erased = await call(ownerB, 'DELETE', `/api/patients/${w.b.patientId}`);
    expect(erased.body.mode).toBe('erased');
    const { rows } = await sheet(ownerB, id, 'appointments');
    expect(rows).toMatchObject([
      { Patient: 'Erased Patient', Phone: '+910000000000', Reason: null },
    ]);
    const { body } = await call(ownerB, 'GET', `/api/clinic-export/files?export=${id}`);
    expect(body.files).toEqual([]);
    const pdf = `/api/clinic-export/files/${w.b.approvedPrescriptionId}?export=${id}`;
    expect((await call(ownerB, 'GET', pdf)).status).toBe(404);
  });

  it('asks for a new code when the last one is old, and allows five downloads an hour', async () => {
    const age = (minutes: number) => s.control`
      UPDATE sessions SET created_at = now() - make_interval(mins => ${minutes})
       WHERE user_id = ${w.b.ownerId}`;
    await age(11);
    const refused = await call(ownerB, 'POST', '/api/clinic-export');
    expect(refused).toMatchObject({ status: 403, body: { code: 'CODE_NEEDED', method: 'email' } });
    // With an authenticator app, a new emailed code is not enough.
    await age(0);
    await s.control`UPDATE users SET two_factor_enabled = true WHERE id = ${w.b.ownerId}`;
    expect((await call(ownerB, 'POST', '/api/clinic-export')).body.method).toBe('app');
    await s.control`UPDATE sessions SET totp_verified_at = now() WHERE user_id = ${w.b.ownerId}`;
    await s.patient`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type)
      SELECT ${w.b.clinicId}, ${w.b.ownerId}, 'clinic.data_exported', 'clinic'
        FROM generate_series(1, 5 - (SELECT count(*)::int FROM audit_logs
               WHERE clinic_id = ${w.b.clinicId} AND action = 'clinic.data_exported') - 1)`;
    expect((await call(ownerB, 'POST', '/api/clinic-export')).status).toBe(201);
    const often = await call(ownerB, 'POST', '/api/clinic-export');
    expect(often).toMatchObject({ status: 429, body: { code: 'TOO_MANY_DOWNLOADS' } });
  });

  it('opens a switched-off feature to the owner’s download only', async () => {
    const count = (userId: string, download: boolean) =>
      s.patientApp.begin(async (q) => {
        await q`SELECT set_config('app.user_id', ${userId}, true), set_config('app.clinic_id', ${w.a.clinicId}, true),
                       set_config('app.clinic_export', ${download ? 'on' : ''}, true)`;
        const [row] = await q<{ n: number }[]>`SELECT count(*)::int AS n FROM dk_fee_tally_entries`;
        const written = await q`UPDATE dk_fee_tally_entries SET note = 'x'`;
        return [row?.n, written.count];
      });
    expect(await count(w.a.ownerId, true)).toEqual([1, 0]);
    expect(await count(w.a.ownerId, false)).toEqual([0, 0]);
    expect(await count(w.a.doctorId, true)).toEqual([0, 0]);
    expect(await count(w.b.ownerId, true)).toEqual([0, 0]);
  });
});
