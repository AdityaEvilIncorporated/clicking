import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRazorpayProvider, razorpayKeyFits } from './razorpay';

/*
 * A small Razorpay that keeps what it is sent and answers in the shapes of their docs (read
 * 2026-12-30). Made-up keys and people, no network, no money.
 */

type Row = Record<string, unknown>;
const ID = '11111111-2222-4333-8444-555555555555';
const REF = `soma-${ID}`;
const CHARGE = '99999999-2222-4333-8444-555555555555';
const PAGE = 'https://rzp.io/i/made-up';

function razorpay() {
  const store = {
    invoices: [] as Row[],
    orders: [] as Row[],
    payments: [] as Row[],
    links: [] as Row[],
    token: 'confirmed' as string | null,
    status: 200,
  };
  const sent: { method: string; path: string; body: Row }[] = [];
  const missing = () =>
    Response.json({ error: { description: 'The id provided does not exist' } }, { status: 400 });
  const items = (rows: Row[]) => Response.json({ entity: 'collection', items: rows });
  const fetch = async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/v1', '');
    const method = init.method ?? 'GET';
    const body = JSON.parse(String(init.body ?? '{}')) as Row;
    if (method !== 'GET') sent.push({ method, path, body });
    if (store.status !== 200) return Response.json({ error: {} }, { status: store.status });
    const [, kind, id, more] = path.split('/');
    if (path === '/subscription_registration/auth_links') {
      const invoice = {
        id: 'inv_1',
        receipt: body.receipt,
        order_id: 'order_auth',
        customer_id: 'cust_1',
        status: 'issued',
        short_url: PAGE,
      };
      store.invoices.push(invoice);
      store.orders.push({
        id: 'order_auth',
        receipt: body.receipt,
        notes: body.notes,
        created_at: Math.floor(Date.now() / 1000),
      });
      return Response.json(invoice);
    }
    if (kind === 'invoices') {
      if (more === 'cancel') Object.assign(store.invoices[0] ?? {}, { status: 'cancelled' });
      // The real list leaves these links out: they are found by their id only.
      return id ? Response.json(store.invoices.find((x) => x.id === id)) : items([]);
    }
    if (kind === 'customers') {
      if (!more)
        return Response.json({ id, email: 'owner@example.test', contact: '+919000000000' });
      if (method === 'DELETE') {
        store.token = null;
        return Response.json([]);
      }
      return store.token
        ? Response.json({ id: 'token_1', recurring_details: { status: store.token } })
        : missing();
    }
    if (path === '/payments/create/recurring') {
      store.payments.push({ id: 'pay_9', order_id: body.order_id, status: 'created' });
      return Response.json({ razorpay_payment_id: 'pay_9' });
    }
    if (kind === 'orders') {
      if (more === 'payments') return items(store.payments.filter((p) => p.order_id === id));
      if (method === 'POST') {
        const n = store.orders.filter((o) => o.id !== 'order_auth').length + 1;
        store.orders.push({ id: `order_${n}`, ...body });
        return Response.json(store.orders.at(-1));
      }
      const order = store.orders.find((o) => o.id === id);
      if (method === 'PATCH') return Response.json(Object.assign(order ?? {}, body));
      if (id) return order ? Response.json(order) : missing();
      return items(store.orders.filter((o) => o.receipt === url.searchParams.get('receipt')));
    }
    if (kind === 'payment_links') {
      if (more === 'cancel') Object.assign(store.links[0] ?? {}, { status: 'cancelled' });
      if (method === 'POST' && !id) {
        store.links.push({
          ...body,
          id: 'plink_1',
          status: 'created',
          amount_paid: 0,
          payments: null,
          short_url: PAGE,
        });
        return Response.json(store.links.at(-1));
      }
      const wanted = url.searchParams.get('reference_id');
      return Response.json({ payment_links: store.links.filter((l) => l.reference_id === wanted) });
    }
    return Response.json({}, { status: 404 });
  };
  const provider = createRazorpayProvider({
    live: false,
    keyId: 'rzp_test_made_up',
    keySecret: 'made-up',
    webhookSecret: 'test-only-secret',
    fetch: fetch as never,
  });
  return { store, sent, provider };
}

const REQUEST = {
  ref: REF,
  method: 'card' as const,
  maxPaise: 800000,
  endsOn: null,
  title: 'Soma by AnAtom, monthly',
  payer: { name: 'Test Clinic', email: 'owner@example.test', phone: '9000000000' },
};
/** A clinic that approved with ₹1. */
async function approved(method: 'card' | 'upi' = 'card') {
  const r = razorpay();
  await r.provider.createMandate({ ...REQUEST, method });
  r.store.payments.push({
    id: 'pay_1',
    order_id: 'order_auth',
    status: 'captured',
    token_id: 'token_1',
    customer_id: 'cust_1',
    method,
  });
  r.sent.length = 0;
  return r;
}
const raise = (r: { provider: ReturnType<typeof razorpay>['provider'] }) =>
  r.provider.raiseCharge({
    ref: REF,
    chargeId: CHARGE,
    amountPaise: 500000,
    chargeOn: '2027-01-05',
    reason: 'Soma, period from 2027-01-05',
  });
const order1 = (status: string, more: Row = {}) => ({
  id: 'pay_9',
  order_id: 'order_1',
  status,
  ...more,
});

beforeEach(() => void vi.useFakeTimers({ now: new Date('2027-01-03T12:00:00+05:30') }));
afterEach(() => void vi.useRealTimers());

describe('approval', () => {
  it('sends the highest amount and the chosen method, and leads to Razorpay’s page', async () => {
    const { provider, sent } = razorpay();
    expect(await provider.createMandate({ ...REQUEST, method: 'upi' })).toEqual({
      kind: 'page',
      url: PAGE,
    });
    expect(sent[0]?.body).toMatchObject({
      amount: 100,
      receipt: ID,
      subscription_registration: {
        method: 'upi',
        max_amount: 800000,
        frequency: 'as_presented',
      },
      sms_notify: false,
      email_notify: false,
    });
    expect(String(sent[0]?.body.receipt).length).toBeLessThanOrEqual(40);
    expect(await provider.getMandate(REF)).toBe('waiting');
    expect(await provider.resumeApproval(REF)).toEqual({ kind: 'page', url: PAGE });
  });

  it('keeps the way back to the page in the order, and does without it if it must', async () => {
    const { provider, store } = razorpay();
    await provider.createMandate(REQUEST);
    expect(store.orders[0]?.notes).toEqual({ ref: REF, link: 'inv_1' });
    expect(await provider.resumeApproval(REF)).toEqual({ kind: 'page', url: PAGE });
    expect(await provider.getMandate(REF)).toBe('waiting');

    Object.assign(store.orders[0] ?? {}, { notes: { ref: REF } });
    expect(await provider.getMandate(REF)).toBe('waiting');
    await expect(provider.cancelMandate(REF)).rejects.toMatchObject({ code: 'unavailable' });
    vi.setSystemTime(Date.now() + 3 * 3600_000);
    expect(await provider.getMandate(REF)).toBe('ended');
    await provider.cancelMandate(REF);
  });

  it('knows nothing of an unknown approval, and refuses a page that is not Razorpay’s', async () => {
    const { provider, store } = razorpay();
    expect(await provider.getMandate(REF)).toBe('missing');
    await provider.createMandate(REQUEST);
    for (const url of ['https://rzp.io.example/x', 'http://rzp.io/x', 'https://xrazorpay.com/']) {
      Object.assign(store.invoices[0] ?? {}, { short_url: url });
      await expect(provider.resumeApproval(REF)).rejects.toMatchObject({ code: 'unavailable' });
    }
  });

  it.each([
    ['initiated', 'waiting'],
    ['confirmed', 'active'],
    ['paused', 'paused'],
    ['cancelled', 'ended'],
    ['cancellation_initiated', 'ended'],
    ['rejected', 'ended'],
  ])('reads a token that is %s as %s', async (theirs, ours) => {
    const { provider, store } = await approved();
    store.token = theirs;
    expect(await provider.getMandate(REF)).toBe(ours);
  });

  it('does not guess at a state it does not know', async () => {
    const { provider, store } = await approved();
    store.token = 'something_new';
    await expect(provider.getMandate(REF)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it.each([
    ['card', 'DELETE', '/customers/cust_1/tokens/token_1'],
    ['upi', 'PUT', '/customers/cust_1/tokens/token_1/cancel'],
  ] as const)('ends an approval by %s', async (method, verb, path) => {
    const { provider, sent } = await approved(method);
    await provider.cancelMandate(REF);
    expect(sent).toMatchObject([{ method: verb, path }]);
    if (method === 'card') expect(await provider.getMandate(REF)).toBe('ended');
  });

  it('withdraws the page of an approval that nobody finished', async () => {
    const { provider } = razorpay();
    await provider.createMandate(REQUEST);
    await provider.cancelMandate(REF);
    expect(await provider.getMandate(REF)).toBe('ended');
  });
});

describe('charges', () => {
  it('announces once, takes the money once, and only after the notice', async () => {
    const r = await approved();
    await raise(r);
    await raise(r);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.body).toMatchObject({
      amount: 500000,
      receipt: CHARGE,
      notification: {
        token_id: 'token_1',
        payment_after: Date.parse('2027-01-05T14:00:00+05:30') / 1000,
      },
    });
    await r.provider.collectCharge?.(REF, CHARGE);
    expect(r.sent).toHaveLength(1);
    expect(await r.provider.getCharge(REF, CHARGE)).toMatchObject({ status: 'scheduled' });

    vi.setSystemTime(new Date('2027-01-05T14:07:00+05:30'));
    await r.provider.collectCharge?.(REF, CHARGE);
    await r.provider.collectCharge?.(REF, CHARGE);
    expect(r.sent.slice(1)).toMatchObject([
      {
        path: '/payments/create/recurring',
        body: {
          amount: 500000,
          order_id: 'order_1',
          customer_id: 'cust_1',
          token: 'token_1',
          recurring: true,
          contact: '+919000000000',
        },
      },
    ]);
    expect(await r.provider.getCharge(REF, CHARGE)).toMatchObject({ status: 'scheduled' });
    r.store.payments[1] = order1('captured', {
      created_at: Date.parse('2027-01-05T23:30:00+05:30') / 1000,
    });
    expect(await r.provider.getCharge(REF, CHARGE)).toEqual({
      status: 'paid',
      amountPaise: 500000,
      reference: 'pay_9',
      paidOn: '2027-01-05',
      reason: null,
    });
    // Money that was taken can't be called off, and is not asked for again.
    await r.provider.cancelCharge(REF, CHARGE);
    expect(r.sent).toHaveLength(2);
  });

  it('gives even the latest notice more than the 36 hours and 5 minutes that cards need', () => {
    const latest = Date.parse('2027-01-03T23:59:59+05:30');
    const taken = Date.parse('2027-01-05T14:00:00+05:30');
    expect(taken - latest).toBeGreaterThan((36 * 60 + 5) * 60_000);
  });

  it('never takes a charge that was called off, or one that is days late', async () => {
    const r = await approved();
    await raise(r);
    vi.setSystemTime(new Date('2027-01-09T14:07:00+05:30'));
    await expect(r.provider.collectCharge?.(REF, CHARGE)).rejects.toMatchObject({
      code: 'refused',
    });
    await r.provider.cancelCharge(REF, CHARGE);
    expect(await r.provider.getCharge(REF, CHARGE)).toMatchObject({ status: 'cancelled' });
    vi.setSystemTime(new Date('2027-01-05T14:07:00+05:30'));
    await r.provider.collectCharge?.(REF, CHARGE);
    expect(r.sent.map((s) => s.path)).not.toContain('/payments/create/recurring');
  });

  it('does not call off a charge that is being taken', async () => {
    const r = await approved();
    await raise(r);
    r.store.payments.push(order1('created'));
    await expect(r.provider.cancelCharge(REF, CHARGE)).rejects.toMatchObject({ code: 'refused' });
  });

  it.each([
    ['insufficient_funds', 'low_balance'],
    ['pre_debit_notification_failed', 'notice_not_sent'],
    ['token_not_eligible', 'approval_stopped'],
    ['card_declined', 'bank_declined'],
  ])('says %s as %s', async (error_reason, reason) => {
    const r = await approved();
    await raise(r);
    r.store.payments.push(order1('failed', { error_reason }));
    expect(await r.provider.getCharge(REF, CHARGE)).toMatchObject({ status: 'failed', reason });
  });

  it('raises nothing without an approval', async () => {
    const r = razorpay();
    await expect(raise(r)).rejects.toMatchObject({ code: 'refused' });
    expect(r.sent).toEqual([]);
  });
});

describe('a payment the clinic makes itself', () => {
  const request = {
    id: ID,
    amountPaise: 500000,
    title: 'Soma, payment to AnAtom',
    returnUrl: 'https://web.example.test/back',
  };

  it('keeps one link per payment, and reads it once it is paid', async () => {
    const { provider, sent, store } = razorpay();
    expect(await provider.getPayment(ID)).toBeNull();
    expect(await provider.createPayment(request)).toMatchObject({ status: 'open', url: PAGE });
    await provider.createPayment(request);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      amount: 500000,
      accept_partial: false,
      reference_id: ID,
      callback_url: request.returnUrl,
    });
    // UPI and cards both: nothing narrows the methods of the account.
    expect(sent[0]?.body).not.toHaveProperty('upi_link');
    Object.assign(store.links[0] ?? {}, {
      status: 'paid',
      amount_paid: 500000,
      payments: [{ payment_id: 'pay_5', status: 'captured', created_at: 1798000000 }],
    });
    expect(await provider.getPayment(ID)).toMatchObject({
      status: 'paid',
      amountPaise: 500000,
      reference: 'pay_5',
      paidOn: '2026-12-23',
    });
  });

  it('closes a link', async () => {
    const { provider } = razorpay();
    await provider.createPayment(request);
    await provider.cancelPayment(ID);
    expect(await provider.getPayment(ID)).toMatchObject({ status: 'closed' });
  });
});

describe('keys, trouble and messages', () => {
  it('tells test keys from live ones', () => {
    expect(razorpayKeyFits('rzp_test_x', false)).toBe(true);
    expect(razorpayKeyFits('rzp_live_x', true)).toBe(true);
    expect(razorpayKeyFits('rzp_test_x', true)).toBe(false);
    expect(razorpayKeyFits('rzp_live_x', false)).toBe(false);
  });

  it.each([
    [200, 'ok'],
    [401, 'refused'],
    [503, 'unreachable'],
  ])('answer %i means the keys are %s', async (status, state) => {
    const { provider, store } = razorpay();
    store.status = status;
    expect(await provider.checkKeys()).toBe(state);
  });

  it.each([
    [400, 'refused'],
    [401, 'unavailable'],
    [429, 'unavailable'],
    [500, 'unavailable'],
  ])('answer %i is %s', async (status, code) => {
    const { provider, store } = razorpay();
    store.status = status;
    await expect(provider.createMandate(REQUEST)).rejects.toMatchObject({ code });
  });

  it('believes only a signed message, and takes nothing but a name from it', async () => {
    const r = await approved();
    await raise(r);
    const read = (body: unknown, secret = 'test-only-secret') => {
      const raw = JSON.stringify(body);
      const signature = createHmac('sha256', secret).update(raw).digest('hex');
      return r.provider.readWebhook(new Headers({ 'x-razorpay-signature': signature }), raw);
    };
    const payment = { payload: { payment: { entity: { order_id: 'order_1', amount: 1 } } } };
    expect(await read(payment)).toEqual({ ref: REF });
    expect(await read(payment, 'wrong')).toBeNull();
    expect(await r.provider.readWebhook(new Headers(), '{}')).toBeNull();
    expect(await read({ payload: { payment_link: { entity: { reference_id: ID } } } })).toEqual({
      paymentId: ID,
    });
    expect(await read({ payload: { payment: { entity: { order_id: 'order_x' } } } })).toEqual({});
  });
});
