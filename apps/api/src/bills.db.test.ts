import { randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  makeClinic,
  openStack,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import type { EmailOtpProvider, PlainEmail } from '@clinic-os/station/auth';
import { billText, type ClinicBill } from '@clinic-os/station/bills';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerPaymentsRoutes } from './admin/payments';
import type { AdminRouter } from './admin/shared';
import type { AuthRouteVariables } from './auth-routes';
import { runBillMailJob } from './bill-mail-job';
import { registerOnlinePaymentRoutes } from './online-payment-routes';

/* T-183: a bill for every payment, against the real control database. The email is only pretend. */

const s = openStack();
const controlDb = s.orm('controlApp');
let w: World;
let app: Hono<{ Variables: AuthRouteVariables }>;
let who: { id: string; clinic?: ClinicWorld; role?: 'owner' | 'doctor' };
let mails: PlainEmail[] = [];
let answer: 'accept' | 'refuse' | 'not set up' = 'accept';
const provider: EmailOtpProvider = {
  name: 'pretend',
  isConfigured: () => answer !== 'not set up',
  sendOtp: async () => undefined,
  sendPlain: async (mail) => {
    if (answer === 'refuse') throw new Error('refused');
    mails.push(mail);
  },
};
const env = {
  CONTROL_DATABASE_URL: CONTROL_APP_URL,
  WEB_ORIGIN: 'https://clinic.example.test,https://admin.example.test',
} as never;
const job = () => runBillMailJob(env, { provider });

const saveDetails = (gstin: string | null = null) => s.control`
  INSERT INTO agreement_provider (owner_name, address, contact_number, email, courts, support_hours, gstin, updated_by)
  VALUES ('Test Person', ${'1 Test Road\nTestpur 000000'}, '+91 90000 00000', 'hello@example.test', 'Testpur',
          'Every day', ${gstin}, ${w.superAdminId})`;

beforeAll(async () => {
  w = await buildWorld(s);
  app = new Hono<{ Variables: AuthRouteVariables }>();
  app.use(async (c, next) => {
    c.set('session', {
      user: {
        id: who.id,
        email: 'person@example.test',
        full_name: 'Test Person',
        is_super_admin: !who.clinic,
        two_factor_enabled: true,
      },
      memberships: [],
      activeClinicId: who.clinic?.clinicId ?? null,
      activeRole: who.role ?? null,
      totp_verified_at: new Date().toISOString(),
    } as never);
    c.set('dbs', { control: { db: controlDb } } as never);
    await next();
  });
  registerPaymentsRoutes(app as unknown as AdminRouter);
  registerOnlinePaymentRoutes(app as never, { getEnv: () => ({}) });
});
beforeEach(async () => {
  mails = [];
  answer = 'accept';
  // What other tests left behind is not looked at here.
  await s.control`UPDATE clinic_bills SET mail = NULL`;
  await s.control`DELETE FROM agreement_provider`;
  await saveDetails();
});
afterAll(async () => {
  await s.control`DELETE FROM agreement_provider`;
  await s.end();
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const admin = (c: ClinicWorld, method: string, path = '', body?: unknown) => {
  who = { id: w.superAdminId };
  return call(method, `/api/admin/clinics/${c.clinicId}/payments${path}`, body);
};
const billsFor = async (c: ClinicWorld): Promise<ClinicBill[]> => {
  who = { id: c.ownerId, clinic: c, role: 'owner' };
  return (await call('GET', '/api/owner/bills')).body.bills;
};
let n = 700;
const clinic = () => makeClinic(s, 'Bills', (n += 1));
const record = async (c: ClinicWorld, change: object = {}) => {
  const id = randomUUID();
  const { status } = await admin(c, 'POST', '', {
    id,
    amount_paise: 1500050,
    paid_on: '2026-12-01',
    method: 'cash',
    reference: 'Slip 7',
    note: 'only for us',
    ...change,
  });
  expect(status).toBe(201);
  return id;
};
const reverse = (c: ClinicWorld, id: string) =>
  admin(c, 'POST', `/${id}/reverse`, { reason: 'secret reason' });
const row = async (paymentId: string) =>
  (
    await s.control<{ mail: string | null; mail_tries: number; mailed_at: Date | null }[]>`
      SELECT mail, mail_tries, mailed_at FROM clinic_bills WHERE payment_id = ${paymentId}`
  )[0];
/** Time goes by for this bill. */
const pass = (paymentId: string, time: string) => s.control`
  UPDATE clinic_bills SET mail_tried_at = mail_tried_at - ${time}::interval,
                          mailed_at = mailed_at - ${time}::interval WHERE payment_id = ${paymentId}`;
const serial = (number: string) => Number(number.split('/')[2]);

describe('a bill for every payment', () => {
  it('goes to the owner by email once, and can be downloaded in Soma', async () => {
    const c = await clinic();
    await record(c);
    expect(await Promise.all([job(), job()]).then(([a, b]) => a + b)).toBe(1);
    await job();
    expect(mails).toHaveLength(1);
    const [bill] = await billsFor(c);
    expect(bill?.number).toMatch(/^SOMA\/\d\d-\d\d\/\d{4,5}$/);
    expect(bill).not.toHaveProperty('mail');
    const [mail] = mails;
    expect(mail?.to).toBe(`owner-${c.ownerId}@example.test`);
    expect(mail?.subject).toBe(`Your bill ${bill?.number} for ₹15,000.50, Soma by AnAtom`);
    for (const words of [mail?.text, mail?.html]) {
      for (const part of [
        bill?.number,
        'AnAtom Labs',
        '1 Test Road',
        'Cash',
        'Slip 7',
        '₹15,000.50',
      ])
        expect(words).toContain(part);
      expect(words).toContain('GST is not charged. AnAtom Labs is not registered for GST.');
      expect(words).toContain('1 December 2026');
      expect(words).not.toContain('only for us');
      expect(words).not.toMatch(/tax invoice/i);
    }
  });

  it('numbers them without a gap, also side by side and when one is not saved', async () => {
    const [a, b] = [await clinic(), await clinic()];
    await record(a);
    const first = serial((await billsFor(a))[0]?.number ?? '');
    await expect(
      s.control.begin(async (q) => {
        await q`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method)
                VALUES (${a.clinicId}, 100, '2026-12-01', 'cash')`;
        throw new Error('not saved');
      }),
    ).rejects.toThrow('not saved');
    await Promise.all(
      Array.from(
        { length: 6 },
        (_, i) => s.control`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method)
          VALUES (${(i % 2 ? a : b).clinicId}, 100, '2026-12-01', 'upi')`,
      ),
    );
    const all = [...(await billsFor(a)), ...(await billsFor(b))].map((x) => serial(x.number));
    expect(all.sort((x, y) => x - y)).toEqual(Array.from({ length: 7 }, (_, i) => first + i));
  });

  it('gives online and autopay payments one too, but not practice ones', async () => {
    const c = await clinic();
    const pay = async (live: boolean) => {
      const [x] = await s.control<{ id: string }[]>`
        INSERT INTO clinic_online_payments (clinic_id, provider, live, amount_paise)
        VALUES (${c.clinicId}, 'razorpay', ${live}, 100) RETURNING id`;
      await s.control`SELECT app.online_payment_result(${x?.id ?? ''}::uuid, 'paid', 100, '2026-12-30', 'pay_test')`;
    };
    await pay(false);
    expect(await billsFor(c)).toEqual([]);
    await pay(true);
    expect(await billsFor(c)).toMatchObject([
      { method: 'online', amount_paise: 100, reference: 'pay_test', period_from: null },
    ]);

    const [terms] = await s.control<{ id: string }[]>`
      INSERT INTO clinic_autopays (clinic_id, provider, live, amount_paise, max_paise, billing_period,
                                   first_charge_on, status, mandate_ref, approved_at)
      VALUES (${c.clinicId}, 'razorpay', true, 500, 500, 'monthly', '2030-01-04', 'active',
              ${`soma-${randomUUID()}`}, now()) RETURNING id`;
    const [charge] = await s.control<{ id: string }[]>`
      INSERT INTO clinic_autopay_charges
        (clinic_id, autopay_id, period_from, period_to, charge_on, amount_paise, status)
      VALUES (${c.clinicId}, ${terms?.id ?? ''}, '2030-01-04', '2030-02-04', '2030-01-04', 500, 'scheduled')
      RETURNING id`;
    await s.control`SELECT app.autopay_charge_result(${charge?.id ?? ''}::uuid, 'paid', 500, NULL, 'pay_auto', NULL)`;
    const auto = (await billsFor(c)).find((b) => b.method === 'autopay');
    expect(auto && billText(auto).item).toBe(
      'Soma by AnAtom, clinic software, 4 January 2030 to 3 February 2030',
    );
  });

  it('keeps the clinic’s name as it was, and lets nothing in it become a link or a tag', async () => {
    const c = await clinic();
    await s.control`UPDATE clinics SET name = ${'<b>evil.example</b> & Sons'} WHERE id = ${c.clinicId}`;
    await record(c);
    await s.control`UPDATE clinics SET name = 'New name' WHERE id = ${c.clinicId}`;
    await job();
    expect(mails[0]?.html).not.toContain('<b>evil');
    expect(mails[0]?.html).not.toContain('evil.example');
    expect((await billsFor(c))[0]?.clinic_name).toBe('<b>evil.example</b> & Sons');
  });
});

describe('a reversed payment', () => {
  it('tells the clinic that its bill is cancelled, once, without the reason', async () => {
    const c = await clinic();
    const id = await record(c);
    await job();
    await reverse(c, id);
    await job();
    await job();
    expect(mails).toHaveLength(2);
    expect(mails[1]?.subject).toMatch(/^Your bill SOMA\/.* was cancelled$/);
    expect(mails[1]?.text).toContain('hello@example.test');
    expect(mails[1]?.text).not.toContain('secret reason');
    const again = await record(c);
    const [next, old] = await billsFor(c);
    expect(next).toMatchObject({ payment_id: again, cancelled_on: null });
    expect(old?.cancelled_on).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(serial(next?.number ?? '')).toBe(serial(old?.number ?? '') + 1);
    expect(old && billText(old)).toMatchObject({ total: '₹0.00', cancelled: true });
  });

  it('sends nothing at all when the bill had not gone out yet', async () => {
    const c = await clinic();
    await reverse(c, await record(c));
    expect(await job()).toBe(0);
    expect(mails).toEqual([]);
  });

  it('is told of also when it was reversed while the bill was on its way', async () => {
    const c = await clinic();
    const id = await record(c);
    const slow = {
      ...provider,
      sendPlain: async (mail: PlainEmail) => {
        if (mails.push(mail) === 1) await reverse(c, id);
      },
    };
    await runBillMailJob(env, { provider: slow });
    expect(await row(id)).toMatchObject({ mail: 'cancelled' });
    await job();
    expect(mails.map((m) => m.subject.includes('cancelled'))).toEqual([false, true]);
  });
});

describe('when an email can’t go out', () => {
  it('tries again later, five times in all, and a Super Admin can start again', async () => {
    const c = await clinic();
    const id = await record(c);
    answer = 'not set up';
    expect(await job()).toBe(0);
    expect((await row(id))?.mail_tries).toBe(0);
    answer = 'refuse';
    await job();
    await job();
    expect((await row(id))?.mail_tries).toBe(1);
    for (const wait of ['11 minutes', '61 minutes', '7 hours', '25 hours', '30 days']) {
      await pass(id, wait);
      await job();
    }
    expect(await row(id)).toMatchObject({ mail: 'bill', mail_tries: 5, mailed_at: null });
    const { body } = await admin(c, 'GET');
    expect(body.payments[0].bill).toMatchObject({ mail: 'bill', mail_tries: 5, no_details: false });

    await pass(id, '2 minutes');
    answer = 'accept';
    expect((await admin(c, 'POST', `/${id}/bill-email`)).status).toBe(200);
    // Already on its way.
    expect((await admin(c, 'POST', `/${id}/bill-email`)).status).toBe(409);
    expect(await job()).toBe(1);
    expect((await admin(c, 'POST', `/${id}/bill-email`)).status).toBe(409);
    expect((await admin(c, 'POST', `/${randomUUID()}/bill-email`)).status).toBe(404);
  });

  it('waits for AnAtom’s details, then goes out with them', async () => {
    const c = await clinic();
    await s.control`DELETE FROM agreement_provider`;
    const id = await record(c);
    expect(await job()).toBe(0);
    expect(await billsFor(c)).toEqual([]);
    expect((await admin(c, 'GET')).body.payments[0].bill.no_details).toBe(true);
    await saveDetails();
    expect(await job()).toBeGreaterThan(0);
    expect((await row(id))?.mailed_at).not.toBeNull();
    // Changed later: the bill keeps what it had.
    await s.control`UPDATE agreement_provider SET owner_name = 'Someone Else'`;
    expect((await billsFor(c))[0]?.seller?.owner_name).toBe('Test Person');
  });
});

describe('who sees a bill', () => {
  it('only the owner of that clinic and a Super Admin', async () => {
    const [a, b] = [await clinic(), await clinic()];
    await record(a);
    expect(await billsFor(b)).toEqual([]);
    who = { id: a.doctorId, clinic: a, role: 'doctor' };
    expect((await call('GET', '/api/owner/bills')).status).toBe(403);
    const list = 'SELECT app.clinic_bill_list($1::uuid) AS l';
    for (const user of [b.ownerId, a.doctorId]) {
      await asRole(
        s.controlApp,
        { userId: user, clinicId: user === a.doctorId ? a.clinicId : b.clinicId },
        async (q) => {
          expect((await q.unsafe(list, [a.clinicId]))[0]?.l ?? null).toBeNull();
          expect((await attempt(q, 'SELECT * FROM clinic_bills')).code).toBe('42501');
          expect(
            (await attempt(q, 'SELECT app.bill_mail_again($1::uuid)', [randomUUID()])).code,
          ).toBe('42501');
        },
      );
    }
  });

  it('once AnAtom has a GSTIN it is a receipt that says it is no tax invoice', async () => {
    const c = await clinic();
    await s.control`DELETE FROM agreement_provider`;
    await saveDetails('00TESTS0000T0Z0');
    await record(c);
    const [bill] = await billsFor(c);
    const text = bill && billText(bill);
    expect(text?.title).toBe('Payment receipt');
    expect(text?.notes).toContain('This is not a tax invoice.');
    expect(text?.notes.join(' ')).not.toContain('not registered');
  });
});
