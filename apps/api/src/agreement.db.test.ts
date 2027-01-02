import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { agreementFingerprint } from '@clinic-os/station/agreement';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/* T-182: the clinic's owner agrees to the price and terms in Soma, in place of a signed paper. */

const SECRET = 'test-only-secret-not-used-anywhere-else-0123456789';
const ORIGIN = 'http://localhost:5173';
const s = openStack();
const inbox = new TestOtpInbox();
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  storage: createMemoryStorage(),
  rateLimit: { enabled: false },
});

let w: World;
let boss: string;
const signIn = async (userId: string, totp = false) => {
  const token = randomBytes(24).toString('hex');
  await s.control`INSERT INTO sessions (user_id, token, expires_at, totp_verified_at)
    VALUES (${userId}, ${token}, now() + interval '1 day', ${totp ? new Date().toISOString() : null})`;
  const signature = createHmac('sha256', SECRET).update(token).digest('base64');
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};
const call = async (
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  clinic?: string,
) => {
  const res = await app.request(path, {
    method,
    headers: {
      cookie,
      origin: ORIGIN,
      'cf-connecting-ip': '203.0.113.9',
      'user-agent': 'Test Browser',
      ...(clinic ? { 'x-clinic-id': clinic } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const DETAILS = {
  owner_name: 'Test Provider',
  address: 'Test Street 1, Testpur',
  contact_number: '+91 90000 00000',
  email: 'provider@example.test',
  courts: 'Testpur',
  support_hours: 'Monday to Saturday, 9 am to 7 pm',
  gstin: null,
};
const TERMS = { price_fixed_months: 12, medicine_details_signed: false };
const PAID = {
  id: randomUUID(),
  amount_paise: 1600000,
  paid_on: '2026-12-31',
  method: 'cash',
  reference: null,
  note: null,
};
const askPath = (clinicId: string) => `/api/admin/clinics/${clinicId}/agreement`;
const setPrice = (clinicId: string, paise: number) =>
  s.control`UPDATE clinic_deals SET amount_paise = ${paise} WHERE clinic_id = ${clinicId}`;
/** What the owner sends for the text they were shown. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
const answer = (open: Record<string, any>, more: object = {}) => ({
  request_id: open.request_id as string,
  sha256: open.sha256 as string,
  full_name: 'Dr Test Owner',
  clinic_address: 'Test Road 2, Testpur',
  agree: true,
  voice_outside_india: open.document.voice ? false : null,
  ...more,
});

beforeAll(async () => {
  w = await buildWorld(s);
  await s.control`UPDATE users SET two_factor_enabled = true WHERE id = ${w.superAdminId}`;
  boss = await signIn(w.superAdminId, true);
});
afterAll(async () => {
  await s.end();
});

describe('a new clinic', () => {
  it('opens for its people only after its owner has agreed to the words on the screen and paid', async () => {
    const email = `t182-owner-${randomUUID()}@example.test`;
    const [ownerId, colleagueId] = [randomUUID(), randomUUID()];
    const made = await call(boss, 'POST', '/api/admin/clinics', {
      name: 'Test New Clinic',
      owner_email: email,
      starting_docks: ['billing'],
    });
    const clinicId = made.body.clinic.id as string;
    // A colleague is there already. The owner is only invited.
    await s.control`INSERT INTO users (id, email, email_verified, full_name) VALUES
      (${ownerId}, ${email}, true, 'Test Owner'),
      (${colleagueId}, ${`t182-${colleagueId}@example.test`}, true, 'Test Colleague')`;
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
      VALUES (${clinicId}, ${colleagueId}, 'receptionist')`;
    const [owner, colleague] = [await signIn(ownerId), await signIn(colleagueId)];
    await s.control`DELETE FROM agreement_provider`;

    expect((await call(boss, 'POST', askPath(clinicId), TERMS)).body.error).toBe(
      'Fill in AnAtom’s details first',
    );
    expect((await call(boss, 'PUT', '/api/admin/agreement-details', DETAILS)).status).toBe(200);
    await setPrice(clinicId, 0);
    expect((await call(boss, 'POST', askPath(clinicId), TERMS)).body.error).toBe(
      'Fill in and save the clinic’s price first',
    );
    await setPrice(clinicId, 1500000);
    expect((await call(boss, 'GET', askPath(clinicId))).body.first).toBe(true);
    expect((await call(colleague, 'GET', '/api/patients')).status).toBe(200);
    expect((await call(boss, 'POST', askPath(clinicId), TERMS)).status).toBe(200);
    const asAdmin = (await call(boss, 'GET', askPath(clinicId))).body;

    // The first sign-in takes up the invitation.
    expect((await call(owner, 'GET', '/api/me')).body.activeRole).toBe('owner');
    for (const who of [owner, colleague]) {
      const stopped = await call(who, 'GET', '/api/patients');
      expect([stopped.status, stopped.body.clinicAccess.reason]).toEqual([402, 'agreement']);
    }
    const [docks, me] = [
      await call(owner, 'GET', '/api/me'),
      await call(colleague, 'GET', '/api/me'),
    ].map((r) => r.body);
    expect([docks?.agreementAsked, me?.agreementAsked]).toEqual([true, undefined]);

    // Only the owner sees the price or can bind the clinic.
    expect((await call(colleague, 'GET', '/api/agreement')).status).toBe(403);
    const { open } = (await call(owner, 'GET', '/api/agreement')).body;
    expect(open.document).toEqual(asAdmin.preview);
    expect(JSON.stringify(open.document)).toContain('₹15,000');
    expect((await call(colleague, 'POST', '/api/agreement', answer(open))).status).toBe(403);
    expect(
      (await call(owner, 'POST', '/api/agreement', answer(open, { agree: false }))).status,
    ).toBe(400);

    // The price changed after the page was opened: nothing is agreed.
    await setPrice(clinicId, 1600000);
    const old = await call(owner, 'POST', '/api/agreement', answer(open));
    expect([old.status, old.body.code]).toEqual([409, 'AGREEMENT_CHANGED']);
    expect((await call(owner, 'GET', '/api/patients')).status).toBe(402);

    const now = (await call(owner, 'GET', '/api/agreement')).body.open;
    inbox.mails.length = 0;
    const done = await call(owner, 'POST', '/api/agreement', answer(now));
    expect([done.status, done.body.mail, done.body.pay_first]).toEqual([201, 'sent', true]);
    const [row] = await s.control`SELECT * FROM clinic_agreements
      WHERE clinic_id = ${clinicId} ORDER BY agreed_at DESC LIMIT 1`;
    expect(row).toMatchObject({
      user_id: ownerId,
      email,
      full_name: 'Dr Test Owner',
      ip_address: '203.0.113.9',
      browser: 'Test Browser',
      sha256: now.sha256,
      document: now.document,
    });
    expect(await agreementFingerprint(row?.document)).toBe(now.sha256);
    expect(row?.copy_emailed_at).not.toBeNull();
    expect(inbox.mails).toHaveLength(1);
    expect(inbox.mails[0]).toMatchObject({ to: email });
    expect(inbox.mails[0]?.text).toContain('₹16,000');
    expect(inbox.mails[0]?.text).toContain(now.sha256);

    // Agreed and not paid: closed for everybody, on every page, also after loading again (T-188).
    for (const who of [owner, colleague, owner]) {
      const unpaid = await call(who, 'GET', '/api/patients');
      expect([unpaid.status, unpaid.body.clinicAccess.reason]).toEqual([402, 'payment']);
      expect((await call(who, 'GET', '/api/docks')).body.enabled).toEqual([]);
    }
    // The bill, the agreement and the way out stay open. Only the owner sees the bill.
    const bill = await call(owner, 'GET', '/api/owner/pay');
    expect([bill.status, bill.body.waiting]).toEqual([200, true]);
    expect((await call(owner, 'GET', '/api/owner/overview')).status).toBe(402);
    expect((await call(colleague, 'GET', '/api/owner/pay')).status).toBe(403);
    const waits = (await call(boss, 'GET', '/api/admin/clinics')).body.clinics.find(
      (x: { id: string }) => x.id === clinicId,
    );
    expect(waits.waiting_for).toBe('payment');

    // Money that AnAtom records by hand opens it too. Everybody works, a second press changes
    // nothing, and a second copy waits a minute.
    expect((await call(boss, 'POST', `/api/admin/clinics/${clinicId}/payments`, PAID)).status).toBe(
      201,
    );
    for (const who of [owner, colleague]) {
      expect((await call(who, 'GET', '/api/patients')).status).toBe(200);
      expect((await call(who, 'GET', '/api/docks')).body.enabled).toContain('fee-tally');
    }
    expect((await call(owner, 'POST', '/api/agreement', answer(now))).status).toBe(409);
    expect((await call(owner, 'POST', '/api/agreement/email')).body.mail).toBe('wait');
    const after = (await call(boss, 'GET', askPath(clinicId))).body;
    expect([after.request, after.deal_changed, after.agreed[0].id]).toEqual([null, false, row?.id]);
  });

  it('keeps an agreement as it was, also for the database’s own owner', async () => {
    for (const change of [
      `UPDATE clinic_agreements SET full_name = 'Other' WHERE clinic_id = $1`,
      `DELETE FROM clinic_agreements WHERE clinic_id = $1`,
    ]) {
      await expect(s.control.unsafe(change, [w.a.clinicId])).rejects.toThrow(
        /kept as it was agreed/,
      );
    }
  });
});

describe('a clinic that already works', () => {
  it('is asked but never stopped, and it can be taken back', async () => {
    const { clinicId, ownerId, doctorId: colleagueId } = w.b;
    const [owner, colleague] = [await signIn(ownerId), await signIn(colleagueId)];
    await call(boss, 'PUT', '/api/admin/agreement-details', DETAILS);
    await setPrice(clinicId, 1500000);
    expect((await call(boss, 'POST', askPath(clinicId), TERMS)).status).toBe(200);
    expect((await call(colleague, 'GET', '/api/patients')).status).toBe(200);
    expect((await call(owner, 'GET', '/api/patients')).status).toBe(200);
    expect((await call(owner, 'GET', '/api/me')).body.agreementAsked).toBe(true);
    expect((await call(colleague, 'GET', '/api/me')).body.agreementAsked).toBeUndefined();
    const { open } = (await call(owner, 'GET', '/api/agreement')).body;

    expect((await call(boss, 'DELETE', askPath(clinicId))).status).toBe(200);
    expect((await call(boss, 'DELETE', askPath(clinicId))).status).toBe(409);
    expect((await call(owner, 'GET', '/api/me')).body.agreementAsked).toBeUndefined();
    expect((await call(owner, 'POST', '/api/agreement', answer(open))).status).toBe(409);
  });

  it('gets no paid Google when its newest agreement says no', async () => {
    const { clinicId, ownerId } = w.b;
    const missing = async () => {
      const [r] = await s.control<{ m: string | null }[]>`SELECT app.google_scribe_missing(
        ROW(g.*)::clinic_google_scribe) AS m FROM (SELECT (jsonb_populate_record(
          NULL::clinic_google_scribe, ${s.control.json({
            clinic_id: clinicId,
            agreement_in_use: true,
            consent_in_use: false,
          })})).*) g`;
      return r?.m;
    };
    const say = async (voice: boolean | null) => {
      const [q] =
        await s.control`INSERT INTO clinic_agreement_requests (clinic_id, price_fixed_months,
          medicine_details_signed, must_agree_first, asked_by, closed_at)
        VALUES (${clinicId}, 12, false, false, ${ownerId}, now()) RETURNING id`;
      await s.control`INSERT INTO clinic_agreements (clinic_id, request_id, deal_id, text_version, document,
          sha256, user_id, email, full_name, clinic_address, voice_outside_india)
        SELECT ${clinicId}, ${q?.id}, d.id, 'test-v1', '{}', ${'0'.repeat(64)}, ${ownerId},
               'owner@example.test', 'Test', 'Test Street', ${voice}
          FROM clinic_deals d WHERE d.clinic_id = ${clinicId} LIMIT 1`;
    };
    await say(true);
    expect(await missing()).toBe('google_consent_form_missing');
    await say(false);
    expect(await missing()).toBe('google_agreement_missing');
    // Switching the voice test off (T-191) lifts the test only, never the owner's no.
    await s.control`INSERT INTO clinic_check_changes (clinic_id, check_id, off, reason, changed_by)
      VALUES (${clinicId}, 'voice_test', true, 'A made-up reason', ${w.superAdminId})`;
    expect(await missing()).toBe('google_agreement_missing');
  });
});

describe('a clinic that somebody adds next to their own (T-184)', () => {
  it('is closed until its price is set and its owner has agreed, also when the asking is taken back', async () => {
    const owner = await signIn(w.a.ownerId);
    await call(boss, 'PUT', '/api/admin/agreement-details', DETAILS);
    const made = await call(owner, 'POST', '/api/onboarding/complete', {
      clinic_name: 'Test Added',
    });
    expect([made.status, made.body.opens_later]).toEqual([201, true]);
    const id = made.body.clinic.id as string;
    const patients = async () => {
      const r = await call(owner, 'GET', '/api/patients', undefined, id);
      return [r.status, r.body.clinicAccess?.reason];
    };
    const inAdmin = async () => {
      const list = (await call(boss, 'GET', '/api/admin/clinics')).body.clinics;
      const overview = (await call(boss, 'GET', '/api/admin/overview')).body.clinics_to_open;
      const [a, b] = [list, overview].map(
        (rows) =>
          rows.find((r: { id?: string; clinic_id?: string }) => (r.id ?? r.clinic_id) === id)
            ?.waiting_for ?? null,
      );
      expect(a).toBe(b);
      return a;
    };
    expect([await patients(), await inAdmin()]).toEqual([[402, 'price'], 'price']);
    expect((await call(owner, 'GET', '/api/patients', undefined, w.a.clinicId)).status).toBe(200);

    // The owner can't open it alone: nothing to agree to, and the admin can't ask without a price.
    expect((await call(owner, 'GET', '/api/agreement', undefined, id)).body.open).toBeNull();
    await setPrice(id, 0);
    expect((await call(boss, 'POST', askPath(id), TERMS)).status).toBe(409);
    await setPrice(id, 900000);
    expect((await call(boss, 'GET', askPath(id))).body).toMatchObject({
      first: true,
      to_open: true,
    });

    expect((await call(boss, 'POST', askPath(id), TERMS)).status).toBe(200);
    expect([await patients(), await inAdmin()]).toEqual([[402, 'agreement'], 'agreement']);
    expect((await call(boss, 'DELETE', askPath(id))).status).toBe(200);
    expect([await patients(), await inAdmin()]).toEqual([[402, 'price'], 'price']);
    expect((await call(boss, 'POST', askPath(id), TERMS)).status).toBe(200);

    const { open } = (await call(owner, 'GET', '/api/agreement', undefined, id)).body;
    expect((await call(owner, 'POST', '/api/agreement', answer(open), id)).status).toBe(201);
    expect([await patients(), await inAdmin()]).toEqual([[402, 'payment'], 'payment']);
    // A free trial, saved meanwhile, lets them in. The money is due when it ends.
    await s.control`UPDATE clinic_deals SET trial_ends_on = current_date + 30 WHERE clinic_id = ${id}`;
    expect([await patients(), await inAdmin()]).toEqual([[200, undefined], null]);

    // Asked again later, it is like any other clinic with an owner: never stopped.
    expect((await call(boss, 'POST', askPath(id), TERMS)).status).toBe(200);
    expect(await patients()).toEqual([200, undefined]);
  });

  it('leaves alone the clinics that exist, and those that AnAtom makes and invites an owner to', async () => {
    const email = `t185-owner-${randomUUID()}@example.test`;
    const ownerId = randomUUID();
    const made = await call(boss, 'POST', '/api/admin/clinics', {
      name: 'Test Invited',
      owner_email: email,
      starting_docks: ['billing'],
    });
    const id = made.body.clinic.id as string;
    await s.control`INSERT INTO users (id, email, email_verified, full_name)
      VALUES (${ownerId}, ${email}, true, 'Test Invited Owner')`;
    const invited = await signIn(ownerId);
    // Their invitation is accepted when they come in, and nobody has asked them to agree.
    expect((await call(invited, 'GET', '/api/me')).status).toBe(200);
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
      VALUES (${id}, ${ownerId}, 'owner') ON CONFLICT DO NOTHING`;
    expect((await call(invited, 'GET', '/api/patients', undefined, id)).status).toBe(200);
    const closed = await s.control`SELECT clinic_id FROM clinics_to_open
      WHERE clinic_id IN (${id}, ${w.a.clinicId}, ${w.b.clinicId})`;
    expect(closed).toHaveLength(0);
  });

  it('must agree and pay too when its owner had an account already (T-188)', async () => {
    const { ownerId } = w.b;
    const [{ email } = { email: '' }] = await s.control<{ email: string }[]>`
      SELECT email FROM users WHERE id = ${ownerId}`;
    await call(boss, 'PUT', '/api/admin/agreement-details', DETAILS);
    const made = await call(boss, 'POST', '/api/admin/clinics', {
      name: 'Test Linked',
      owner_email: email,
    });
    const id = made.body.clinic.id as string;
    expect(made.body.owner_linked).toBe(true);
    await setPrice(id, 900000);
    const owner = await signIn(ownerId);
    const reason = async () =>
      (await call(owner, 'GET', '/api/patients', undefined, id)).body.clinicAccess?.reason;
    expect(await reason()).toBeUndefined();
    expect((await call(boss, 'GET', askPath(id))).body.first).toBe(true);
    await call(boss, 'POST', askPath(id), TERMS);
    expect(await reason()).toBe('agreement');
    const { open } = (await call(owner, 'GET', '/api/agreement', undefined, id)).body;
    await call(owner, 'POST', '/api/agreement', answer(open), id);
    expect(await reason()).toBe('payment');
    // Their other clinic is not touched.
    expect((await call(owner, 'GET', '/api/patients', undefined, w.b.clinicId)).status).toBe(200);
  });

  it('can be read by nobody and opened by nobody but the database', async () => {
    const owner = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    for (const text of [
      'SELECT * FROM clinics_to_open',
      'UPDATE clinics_to_open SET opened_at = now()',
      'UPDATE clinics_to_pay SET opened_at = now()',
      `SELECT app.open_if_paid('${w.a.clinicId}')`,
      `SELECT app.new_clinic_pays_first('${w.a.clinicId}')`,
    ]) {
      expect((await asRole(s.controlApp, owner, (q) => attempt(q, text))).code).toBe('42501');
    }
    const [n] = await asRole(s.controlApp, owner, (q) =>
      q.unsafe('SELECT count(*)::int AS n FROM app.clinics_waiting()'),
    );
    expect(n?.n).toBe(0);
  });
});

describe('the database', () => {
  it('lets nobody but a Super Admin ask, and nobody but the owner agree', async () => {
    const colleague = { userId: w.a.doctorId, clinicId: w.a.clinicId };
    const owner = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    const ask = `SELECT app.ask_agreement('${w.a.clinicId}', 12, true)`;
    const agree = `SELECT app.agree_to_agreement('${randomUUID()}', '${randomUUID()}', 'test-v1', '{}',
      '${'0'.repeat(64)}', 'X', 'Y', NULL, NULL, NULL)`;
    const facts = `SELECT app.agreement_facts('${w.b.clinicId}') AS f`;
    expect((await asRole(s.controlApp, owner, (q) => attempt(q, ask))).code).toBe('42501');
    expect((await asRole(s.controlApp, colleague, (q) => attempt(q, agree))).code).toBe('42501');
    const [other] = await asRole(s.controlApp, owner, (q) => q.unsafe(facts));
    expect(other?.f).toBeNull();
    const [staff] = await asRole(s.controlApp, colleague, (q) =>
      q.unsafe('SELECT count(*)::int AS n FROM clinic_agreements'),
    );
    expect(staff?.n).toBe(0);
  });
});
