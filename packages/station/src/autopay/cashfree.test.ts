import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createCashfreeAutopayProvider } from './cashfree';

/*
 * T-113: the requests and answers written down in Cashfree's docs (read 2026-12-24). Not a proof
 * against a real account: none exists yet.
 */

const REF = 'soma-00000000-0000-4000-8000-000000000001';
const CHARGE = '00000000-0000-4000-8000-000000000002';

function company(answer: { status?: number; body?: unknown } | Error, live = false) {
  const calls: { method: string; url: string; headers: Headers; body: unknown }[] = [];
  const provider = createCashfreeAutopayProvider({
    live,
    clientId: 'TEST-ID',
    clientSecret: 'test-only-secret',
    fetch: async (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: String(input),
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (answer instanceof Error) throw answer;
      return Response.json(answer.body ?? {}, { status: answer.status ?? 200 });
    },
  });
  return { provider, calls };
}
const payment = (change: object) => ({
  payment_id: CHARGE,
  payment_type: 'CHARGE',
  payment_status: 'SUCCESS',
  payment_amount: 4999.99,
  cf_payment_id: 12345,
  payment_schedule_date: '2027-01-05T10:00:00+05:30',
  ...change,
});

describe('Cashfree adapter', () => {
  it('asks for one approval with the highest amount and the end date', async () => {
    const { provider, calls } = company({ body: { subscription_session_id: 'sub_session_x' } });
    const step = await provider.createMandate({
      ref: REF,
      maxPaise: 799950,
      endsOn: '2027-12-31',
      title: 'Soma by AnAtom, monthly',
      payer: { name: 'Test Clinic', email: 'owner@example.test', phone: '9000000000' },
      returnUrl: 'https://web.example.test/back',
    });
    expect(step).toEqual({ kind: 'checkout', session: 'sub_session_x' });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://sandbox.cashfree.com/pg/subscriptions',
      body: {
        subscription_id: REF,
        plan_details: { plan_type: 'ON_DEMAND', plan_max_amount: 7999.5, plan_currency: 'INR' },
        authorization_details: { payment_methods: ['upi'], authorization_amount_refund: true },
        subscription_expiry_time: '2027-12-31T23:59:59+05:30',
      },
    });
    expect(calls[0]?.headers.get('x-client-id')).toBe('TEST-ID');
  });

  it('raises a charge under our own id, in whole paise, and uses the live address only when live', async () => {
    const { provider, calls } = company({ body: payment({ payment_status: 'INITIALIZED' }) }, true);
    await provider.raiseCharge({
      ref: REF,
      chargeId: CHARGE,
      amountPaise: 499999,
      chargeOn: '2027-01-05',
      reason: 'Soma by AnAtom, period from 2027-01-05',
    });
    expect(calls[0]).toMatchObject({
      url: 'https://api.cashfree.com/pg/subscriptions/pay',
      body: { payment_id: CHARGE, payment_type: 'CHARGE', payment_amount: 4999.99 },
    });
    expect(calls[0]?.headers.get('x-idempotency-key')).toBe(CHARGE);
  });

  it('reads charges back exactly, and never keeps the bank’s own sentence', async () => {
    const paid = company({ body: payment({}) });
    expect(await paid.provider.getCharge(REF, CHARGE)).toEqual({
      status: 'paid',
      amountPaise: 499999,
      reference: '12345',
      paidOn: '2027-01-05',
      reason: null,
    });
    const failed = company({
      body: payment({
        payment_status: 'FAILED',
        failure_details: { failure_reason: 'Insufficient funds of person@upi' },
      }),
    });
    const charge = await failed.provider.getCharge(REF, CHARGE);
    expect(charge).toMatchObject({ status: 'failed', reason: 'low_balance' });
    expect(JSON.stringify(charge)).not.toContain('person@upi');
  });

  it('lists charges without the approval’s own check payment', async () => {
    const { provider } = company({
      body: [payment({ payment_type: 'AUTH', payment_amount: 1 }), payment({})],
    });
    expect((await provider.listCharges(REF)).map((c) => c.chargeId)).toEqual([CHARGE]);
  });

  it.each([
    ['ACTIVE', 'active'],
    ['CUSTOMER_PAUSED', 'paused'],
    ['CUSTOMER_CANCELLED', 'ended'],
    ['LINK_EXPIRED', 'ended'],
    ['INITIALIZED', 'waiting'],
  ])('reads the approval state %s as %s', async (theirs, ours) => {
    const { provider } = company({ body: { subscription_status: theirs } });
    expect(await provider.getMandate(REF)).toBe(ours);
  });

  it('tells refused keys from a company that gives no answer', async () => {
    const said = async (answer: { status?: number } | Error) =>
      company(answer).provider.checkKeys();
    for (const status of [200, 400, 404]) expect(await said({ status })).toBe('ok');
    for (const status of [401, 403]) expect(await said({ status })).toBe('refused');
    for (const status of [429, 500, 503]) expect(await said({ status })).toBe('unreachable');
    expect(await said(new Error('no network'))).toBe('unreachable');
  });

  it('takes nothing unclear for a yes or a no', async () => {
    await expect(
      company({ body: { subscription_status: 'NEW_WORD' } }).provider.getMandate(REF),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(
      company({ body: payment({ payment_status: 'NEW_WORD' }) }).provider.getCharge(REF, CHARGE),
    ).rejects.toMatchObject({ code: 'unavailable' });
    for (const status of [401, 409, 429, 500]) {
      await expect(company({ status }).provider.getMandate(REF)).rejects.toMatchObject({
        code: 'unavailable',
      });
    }
    await expect(company(new Error('person@upi')).provider.getMandate(REF)).rejects.toMatchObject({
      message: 'unavailable',
    });
    await expect(company({ status: 400 }).provider.getMandate(REF)).rejects.toMatchObject({
      code: 'refused',
    });
    expect(await company({ status: 404 }).provider.getMandate(REF)).toBe('missing');
  });

  it('believes a message only with the right signature over its time and exact text', async () => {
    const { provider } = company({});
    const raw = JSON.stringify({ data: { subscription_details: { subscription_id: REF } } });
    const sign = (secret: string, text: string) =>
      createHmac('sha256', secret).update(text).digest('base64');
    const read = (signature: string, text = raw) =>
      provider.readWebhook(
        new Headers({ 'x-webhook-timestamp': '1766570000', 'x-webhook-signature': signature }),
        text,
      );
    const good = sign('test-only-secret', `1766570000${raw}`);
    expect(await read(good)).toEqual({ ref: REF });
    expect(await read(good, `${raw} `)).toBeNull();
    expect(await read(sign('other', `1766570000${raw}`))).toBeNull();
    expect(await read('not base64 !')).toBeNull();
    expect(await provider.readWebhook(new Headers(), raw)).toBeNull();
  });
});
