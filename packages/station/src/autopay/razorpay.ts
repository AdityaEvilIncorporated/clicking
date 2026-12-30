import type { FetchLike } from '../integrations/email-adapters';
import { verifyHmac } from './signature';
import {
  AutopayError,
  type ApprovalStep,
  type AutopayProvider,
  type ChargeFailure,
  type ChargeState,
  type MandateState,
  type PaymentState,
} from './types';

/*
 * Razorpay, read from their docs on 2026-12-30 (https://razorpay.com/docs/llms.txt).
 *
 * Autopay uses Recurring Payments, not Subscriptions: a clinic's price can change and a charge can
 * be less than the usual amount, and Subscriptions charge a fixed plan by themselves.
 *   - Approval: a registration link, which is an invoice on Razorpay's own page, with an order.
 *     Paying ₹1 there makes the token that later charges use. No script of theirs runs on a page of
 *     ours. Their list of invoices leaves these links out (seen with test keys on 2026-12-30), so we
 *     find the order by its receipt, our name for the approval, and keep the link's id in its notes.
 *   - Charge: an order that carries `notification`. Razorpay then tells the clinic, and takes
 *     nothing until we ask, once the notice period is over. Until then the charge can be called
 *     off, which an order without `notification` does not allow. Razorpay does not retry these.
 *   - A payment that the clinic makes itself: a Payment Link, with UPI and every other method that
 *     is switched on in the Razorpay account.
 *
 * Receipts are not unique at Razorpay and there is no idempotency key, so we look before we make
 * something. A second order would only be a second notice; the money is asked for once per order.
 */

const BASE = 'https://api.razorpay.com/v1';
/** Asked for once, to check the card or UPI ID. */
const CHECK_PAISE = 100;
/** Cards need 36 hours and 5 minutes of notice. Two days ahead, 14:00 in India is always enough. */
const TAKEN_AT = 'T14:00:00+05:30';
const TAKE_WITHIN_SECONDS = 3 * 86_400;
const APPROVE_WITHIN_SECONDS = 2 * 3600;
const PAY_WITHIN_SECONDS = 86_400;
const TEN_YEARS_SECONDS = 10 * 365 * 86_400;

const TOKEN_STATES: Record<string, MandateState> = {
  initiated: 'waiting',
  confirmed: 'active',
  paused: 'paused',
  rejected: 'ended',
  cancelled: 'ended',
  cancellation_initiated: 'ended',
  expired: 'ended',
};
const INVOICE_OVER = ['cancelled', 'expired', 'deleted'];
const LINK_STATES: Record<string, PaymentState['status']> = {
  created: 'open',
  paid: 'paid',
  cancelled: 'closed',
  expired: 'closed',
};
/** Money that came in. A later refund is written in the ledger by a person. */
const RECEIVED = ['captured', 'refunded'];

type Json = Record<string, unknown>;
const text = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const object = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const now = () => Math.floor(Date.now() / 1000);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const dayInIndia = (at: unknown): string | null =>
  typeof at === 'number' && at > 0
    ? new Date((at + 330 * 60) * 1000).toISOString().slice(0, 10)
    : null;

/** Only ever send a clinic to Razorpay's own pages. */
function pageOf(url: unknown): string {
  if (!/^https:\/\/(?:rzp\.io|(?:[a-z0-9-]+\.)*razorpay\.com)\//.test(text(url))) {
    throw new AutopayError('unavailable');
  }
  return text(url);
}

/** Their reason in our own words. Their sentence is never read. */
function failureOf(reason: string): ChargeFailure {
  if (/insufficient|funds/.test(reason)) return 'low_balance';
  if (/notification/.test(reason)) return 'notice_not_sent';
  if (/token|mandate|recurring/.test(reason)) return 'approval_stopped';
  return 'bank_declined';
}

export interface RazorpayOptions {
  live: boolean;
  keyId: string;
  keySecret: string;
  /** Chosen by us and entered at Razorpay with the webhook address. */
  webhookSecret?: string;
  fetch?: FetchLike;
}

/** Test and live keys say which they are, so one can't be saved as the other. */
export const razorpayKeyFits = (keyId: string, live: boolean) =>
  keyId.startsWith(live ? 'rzp_live_' : 'rzp_test_');

export function createRazorpayProvider(options: RazorpayOptions): AutopayProvider {
  const { live, keyId, keySecret } = options;
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const send = (method: string, path: string, body?: object) =>
    doFetch(`${BASE}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      signal: AbortSignal.timeout(15_000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  /** null = Razorpay has no such thing. */
  async function call(method: string, path: string, body?: object): Promise<Json | null> {
    const what = `${method} ${path.replace(/\?.*$/, '').replace(/[a-z]+_[A-Za-z0-9]{14}/g, ':id')}`;
    let res: Response;
    try {
      res = await send(method, path, body);
    } catch {
      throw new AutopayError('unavailable', `${what} no answer`);
    }
    const answer = (await res.json().catch(() => null)) as unknown;
    if (res.ok) {
      // Only a deletion may answer with nothing.
      if (answer === null && method !== 'DELETE') {
        throw new AutopayError('unavailable', `${what} empty`);
      }
      return object(answer);
    }
    if (res.status === 404) return null;
    // Wrong keys and too many calls say nothing about the request itself.
    if (res.status >= 500 || [401, 403, 408, 409, 429].includes(res.status)) {
      throw new AutopayError('unavailable', `${what} ${res.status}`);
    }
    // An unknown id is a 400 here, told apart only by this sentence.
    if (/does not exist/i.test(text(object(object(answer).error).description))) return null;
    throw new AutopayError('refused', `${what} ${res.status}`);
  }

  const must = async (...args: Parameters<typeof call>) => {
    const answer = await call(...args);
    if (answer === null) throw new AutopayError('refused');
    return answer;
  };
  const id = (v: unknown) => encodeURIComponent(text(v));
  const receiptOf = (ref: string) => ref.replace(/^soma-/, '');
  const byReceipt = async (receipt: string) =>
    list((await must('GET', `/orders?receipt=${id(receipt)}`)).items).find(
      (x) => x.receipt === receipt,
    ) ?? null;
  const paymentsOf = async (orderId: unknown) =>
    list((await must('GET', `/orders/${id(orderId)}/payments`)).items);

  /** The approval as far as it got: its page, and its token once the clinic approved. */
  async function mandate(ref: string) {
    const order = await byReceipt(receiptOf(ref));
    if (!order) return null;
    const payment = (await paymentsOf(order.id)).find(
      (p) => (RECEIVED.includes(text(p.status)) || p.status === 'authorized') && text(p.token_id),
    );
    if (payment) {
      const token = {
        id: text(payment.token_id),
        customer: text(payment.customer_id),
        method: text(payment.method),
      };
      return { token, link: null, over: false };
    }
    const linkId = object(order.notes).link;
    const link = linkId ? await must('GET', `/invoices/${id(linkId)}`) : null;
    // Without its link we still know when the page stops working.
    const over = link
      ? INVOICE_OVER.includes(text(link.status))
      : now() > Number(order.created_at) + APPROVE_WITHIN_SECONDS;
    return { token: null, link, over };
  }

  /** What came of an order. Its notes are ours: see raiseCharge. */
  async function chargeOf(order: Json): Promise<ChargeState> {
    const payments = await paymentsOf(order.id);
    const charge = {
      amountPaise: Number(order.amount),
      reference: null,
      paidOn: null,
      reason: null,
    };
    const received = payments.find((p) => RECEIVED.includes(text(p.status)));
    if (received) {
      return {
        ...charge,
        status: 'paid',
        reference: text(received.id) || null,
        paidOn: dayInIndia(received.created_at),
      };
    }
    const failed = payments.find((p) => p.status === 'failed');
    if (failed && payments.every((p) => p.status === 'failed')) {
      return { ...charge, status: 'failed', reason: failureOf(text(failed.error_reason)) };
    }
    const calledOff = payments.length === 0 && object(order.notes).called_off;
    return { ...charge, status: calledOff ? 'cancelled' : 'scheduled' };
  }

  const linkState = (link: Json): PaymentState => {
    const status = LINK_STATES[text(link.status)];
    // A status we don't know must not count as paid or closed.
    if (!status) throw new AutopayError('unavailable');
    const payment = list(link.payments).find((p) => RECEIVED.includes(text(p.status)));
    return {
      status,
      amountPaise: Number(status === 'paid' ? link.amount_paid : link.amount),
      url: pageOf(link.short_url),
      reference: text(payment?.payment_id) || null,
      paidOn: status === 'paid' ? dayInIndia(payment?.created_at ?? link.updated_at) : null,
    };
  };
  const findLink = async (paymentId: string) =>
    list((await must('GET', `/payment_links?reference_id=${id(paymentId)}`)).payment_links).find(
      (x) => x.reference_id === paymentId,
    ) ?? null;

  const approvalPage = (invoice: Json): ApprovalStep => ({
    kind: 'page',
    url: pageOf(invoice.short_url),
  });

  return {
    id: 'razorpay',
    live,
    async checkKeys() {
      if (!razorpayKeyFits(keyId, live)) return 'refused';
      try {
        const res = await send('GET', '/orders?count=1');
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) return 'refused';
        return res.ok ? 'ok' : 'unreachable';
      } catch {
        return 'unreachable';
      }
    },

    async createMandate(r) {
      if (!live) {
        // PROBE
        const R = receiptOf(r.ref);
        const lines: string[] = [];
        const look = async (name: string, method: string, path: string, body?: object) => {
          const res = await send(method, path, body);
          const j = object(await res.json().catch(() => null));
          const items = Array.isArray(j.items) ? list(j.items) : [j];
          lines.push(
            `${name} ${res.status} n${items.length} ` +
              items
                .slice(0, 6)
                .map(
                  (x) =>
                    `[${text(x.status)} mine=${x.receipt === R} rec=${x.receipt === null ? 'null' : typeof x.receipt} note=${object(x.notes).ref === r.ref} link=${Boolean(object(x.notes).link)} amt=${text(x.amount)}]`,
                )
                .join('') +
              text(object(j.error).description),
          );
          return items;
        };
        await look('receipt', 'GET', `/orders?receipt=${R}`);
        await look('receipt+auth0', 'GET', `/orders?receipt=${R}&authorized=0`);
        const all = await look('orders', 'GET', '/orders?count=10');
        await look('auth0', 'GET', '/orders?count=10&authorized=0');
        await look('expand', 'GET', '/orders?count=10&expand[]=payments');
        await look('linklist', 'GET', '/subscription_registration/auth_links?count=5');
        await look('invoices', 'GET', '/invoices?count=10&type=invoice');
        await look('again', 'POST', '/subscription_registration/auth_links', {
          customer: { name: r.payer.name, email: r.payer.email, contact: r.payer.phone },
          type: 'link',
          amount: CHECK_PAISE,
          currency: 'INR',
          description: r.title,
          subscription_registration: { method: r.method, max_amount: r.maxPaise },
          receipt: R,
          email_notify: false,
          sms_notify: false,
          expire_by: now() + APPROVE_WITHIN_SECONDS,
        });
        void all;
        throw new AutopayError('unavailable', lines.join('; '));
      }
      const made = await must('POST', '/subscription_registration/auth_links', {
        customer: { name: r.payer.name, email: r.payer.email, contact: r.payer.phone },
        type: 'link',
        amount: CHECK_PAISE,
        currency: 'INR',
        description: r.title,
        subscription_registration: {
          method: r.method,
          max_amount: r.maxPaise,
          expire_at: r.endsOn ? seconds(`${r.endsOn}T23:59:59+05:30`) : now() + TEN_YEARS_SECONDS,
          // Not "monthly": the day and the amount can move, and Razorpay would then refuse.
          frequency: 'as_presented',
        },
        receipt: receiptOf(r.ref),
        // The clinic is on its way to the page already.
        email_notify: false,
        sms_notify: false,
        expire_by: now() + APPROVE_WITHIN_SECONDS,
        notes: { ref: r.ref },
      });
      // Only for coming back to the page, or withdrawing it, before anyone has approved.
      await call('PATCH', `/orders/${id(made.order_id)}`, {
        notes: { ref: r.ref, link: text(made.id) },
      }).catch(() => null);
      return approvalPage(made);
    },
    async resumeApproval(ref) {
      const found = await mandate(ref);
      if (!found) throw new AutopayError('refused');
      if (found.token) return { kind: 'done' };
      if (!found.link) throw new AutopayError('unavailable', 'approval page unknown');
      return approvalPage(found.link);
    },
    async getMandate(ref) {
      const found = await mandate(ref);
      if (!found) return 'missing';
      if (!found.token) return found.over ? 'ended' : 'waiting';
      const token = await call(
        'GET',
        `/customers/${id(found.token.customer)}/tokens/${id(found.token.id)}`,
      );
      if (!token) return 'ended';
      const theirs = text(object(token.recurring_details).status);
      const state = TOKEN_STATES[theirs];
      if (!state) {
        const word = /^[a-z_]{0,30}$/.test(theirs) ? theirs : 'other';
        throw new AutopayError(
          'unavailable',
          `token "${word}" recurring ${token.recurring === true}`,
        );
      }
      return state;
    },
    async cancelMandate(ref) {
      const found = await mandate(ref);
      if (!found) return;
      if (!found.token) {
        if (found.over) return;
        // Asked again later, until the page stops working by itself.
        if (!found.link) throw new AutopayError('unavailable', 'approval page unknown');
        await call('POST', `/invoices/${id(found.link.id)}/cancel`);
        return;
      }
      const token = `/customers/${id(found.token.customer)}/tokens/${id(found.token.id)}`;
      if (found.token.method === 'upi') await call('PUT', `${token}/cancel`);
      else await call('DELETE', token);
    },

    async raiseCharge(c) {
      if (await byReceipt(c.chargeId)) return;
      const token = (await mandate(c.ref))?.token;
      if (!token) throw new AutopayError('refused');
      const after = seconds(`${c.chargeOn}${TAKEN_AT}`);
      await must('POST', '/orders', {
        amount: c.amountPaise,
        currency: 'INR',
        payment_capture: true,
        receipt: c.chargeId,
        notification: { token_id: token.id, payment_after: after },
        // What collectCharge needs. Ids only.
        notes: {
          ref: c.ref,
          reason: c.reason,
          customer: token.customer,
          token: token.id,
          method: token.method,
          after: String(after),
        },
      });
    },
    async getCharge(_ref, chargeId) {
      const order = await byReceipt(chargeId);
      return order && chargeOf(order);
    },
    async cancelCharge(_ref, chargeId) {
      const order = await byReceipt(chargeId);
      if (!order || (await chargeOf(order)).status !== 'scheduled') return;
      if ((await paymentsOf(order.id)).length > 0) throw new AutopayError('refused');
      await must('PATCH', `/orders/${id(order.id)}`, {
        notes: { ...object(order.notes), called_off: 'yes' },
      });
    },
    async collectCharge(_ref, chargeId) {
      const order = await byReceipt(chargeId);
      if (!order) return;
      const notes = object(order.notes);
      const after = Number(notes.after);
      if (!(now() >= after) || notes.called_off) return;
      if ((await paymentsOf(order.id)).length > 0) return;
      // Days after the date the clinic was told, it would be a surprise.
      if (now() > after + TAKE_WITHIN_SECONDS) throw new AutopayError('refused');
      // Razorpay wants both again with every charge. We don't keep them; it does.
      const customer = await must('GET', `/customers/${id(notes.customer)}`);
      await must('POST', '/payments/create/recurring', {
        email: customer.email,
        contact: customer.contact,
        amount: order.amount,
        currency: 'INR',
        order_id: order.id,
        customer_id: notes.customer,
        token: notes.token,
        recurring: true,
        ...(notes.method === 'upi' ? { method: 'upi' } : {}),
        description: notes.reason,
      });
    },
    async listCharges(_ref, known) {
      const out: (ChargeState & { chargeId: string })[] = [];
      for (const chargeId of known) {
        const order = await byReceipt(chargeId);
        if (order) out.push({ chargeId, ...(await chargeOf(order)) });
      }
      return out;
    },

    async createPayment(r) {
      const known = await findLink(r.id);
      if (known) return linkState(known);
      try {
        return linkState(
          await must('POST', '/payment_links', {
            amount: r.amountPaise,
            currency: 'INR',
            accept_partial: false,
            reference_id: r.id,
            description: r.title,
            notify: { sms: false, email: false },
            reminder_enable: false,
            expire_by: now() + PAY_WITHIN_SECONDS,
            callback_url: r.returnUrl,
            callback_method: 'get',
          }),
        );
      } catch (err) {
        // The other of two clicks made it first: Razorpay keeps one link per reference.
        const made =
          err instanceof AutopayError && err.code === 'refused' && (await findLink(r.id));
        if (made) return linkState(made);
        throw err;
      }
    },
    async getPayment(paymentId) {
      const link = await findLink(paymentId);
      return link && linkState(link);
    },
    async cancelPayment(paymentId) {
      const link = await findLink(paymentId);
      if (link?.status === 'created') await call('POST', `/payment_links/${id(link.id)}/cancel`);
    },

    async readWebhook(headers, raw) {
      const signature = headers.get('x-razorpay-signature') ?? '';
      if (!(await verifyHmac(options.webhookSecret ?? '', raw, signature, 'hex'))) return null;
      let payload: Json;
      try {
        payload = object(object(JSON.parse(raw)).payload);
      } catch {
        return null;
      }
      const entity = (name: string) => object(object(payload[name]).entity);
      const paymentId = text(entity('payment_link').reference_id);
      if (paymentId) return UUID.test(paymentId) ? { paymentId } : {};
      // A payment names its order. The order, asked for at Razorpay, names our approval.
      const orderId = text(entity('payment').order_id);
      const order = orderId ? await call('GET', `/orders/${id(orderId)}`) : null;
      if (!order) return {};
      const ref = text(object(order.notes).ref);
      if (ref) return { ref };
      return UUID.test(text(order.receipt)) ? { ref: `soma-${text(order.receipt)}` } : {};
    },
  };
}
