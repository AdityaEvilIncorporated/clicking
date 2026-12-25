import type { FetchLike } from '../integrations/email-adapters';
import {
  AutopayError,
  type ApprovalStep,
  type AutopayProvider,
  type ChargeFailure,
  type ChargeState,
  type MandateState,
} from './types';

/*
 * Cashfree Subscriptions with ON_DEMAND plans, read from their docs on 2026-12-24
 * (https://www.cashfree.com/docs/api-reference/payments/latest/subscription/overview.md):
 *   - the clinic approves a highest amount, and we raise every charge ourselves;
 *   - Cashfree sends the notice, waits 24 hours, charges, and tries a failed charge again up to 3
 *     times on the same day. If no notice gets through, it does not charge;
 *   - a charge is raised 1 to 14 days ahead; only the day of `payment_schedule_date` counts;
 *   - PAUSE does not exist for ON_DEMAND: we simply raise nothing.
 * Not yet run against a real Cashfree account (none exists): see .collab/reports/T-113.md.
 */

const API_VERSION = '2026-01-01';
/** The approval's own check payment, given back by Cashfree. */
const CHECK_RUPEES = 1;

const MANDATE_STATES: Record<string, MandateState> = {
  INITIALIZED: 'waiting',
  BANK_APPROVAL_PENDING: 'waiting',
  ACTIVE: 'active',
  ON_HOLD: 'paused',
  CUSTOMER_PAUSED: 'paused',
  PAUSED: 'paused',
  COMPLETED: 'ended',
  CUSTOMER_CANCELLED: 'ended',
  CANCELLED: 'ended',
  EXPIRED: 'ended',
  LINK_EXPIRED: 'ended',
};

const CHARGE_STATES: Record<string, ChargeState['status']> = {
  INITIALIZED: 'scheduled',
  PENDING: 'scheduled',
  SUCCESS: 'paid',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

interface Payment {
  payment_id?: unknown;
  payment_type?: unknown;
  payment_status?: unknown;
  payment_amount?: unknown;
  cf_payment_id?: unknown;
  payment_schedule_date?: unknown;
  failure_details?: { failure_reason?: unknown } | null;
}

const text = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

/** Their sentence in our own words. The sentence itself is dropped. */
function failureOf(sentence: string): ChargeFailure {
  if (/insufficient|balance|funds/i.test(sentence)) return 'low_balance';
  if (/notif/i.test(sentence)) return 'notice_not_sent';
  if (/mandate|revoke|cancel|paus/i.test(sentence)) return 'approval_stopped';
  return 'bank_declined';
}

function chargeOf(p: Payment): ChargeState {
  const status = CHARGE_STATES[text(p.payment_status)];
  // A status we don't know must not count as paid or failed.
  if (!status) throw new AutopayError('unavailable');
  const day = text(p.payment_schedule_date).slice(0, 10);
  return {
    status,
    amountPaise: Math.round(Number(p.payment_amount) * 100),
    reference: text(p.cf_payment_id) || null,
    paidOn: /^\d{4}-\d\d-\d\d$/.test(day) ? day : null,
    reason: status === 'failed' ? failureOf(text(p.failure_details?.failure_reason)) : null,
  };
}

export interface CashfreeOptions {
  live: boolean;
  clientId: string;
  clientSecret: string;
  /** Cashfree signs its messages with the secret key unless it shows a separate one. */
  webhookSecret?: string;
  fetch?: FetchLike;
}

export function createCashfreeAutopayProvider(options: CashfreeOptions): AutopayProvider {
  const { live, clientId, clientSecret } = options;
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const base = `https://${live ? 'api' : 'sandbox'}.cashfree.com/pg/subscriptions`;

  const send = (method: 'GET' | 'POST', path: string, body?: object, key?: string) =>
    doFetch(`${base}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-api-version': API_VERSION,
        'x-client-id': clientId,
        'x-client-secret': clientSecret,
        ...(key ? { 'x-idempotency-key': key } : {}),
      },
      signal: AbortSignal.timeout(15_000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  /** null = 404. */
  async function call(method: 'GET' | 'POST', path: string, body?: object, key?: string) {
    let res: Response;
    try {
      res = await send(method, path, body, key);
    } catch {
      throw new AutopayError('unavailable');
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) return null;
      // Wrong keys, too many calls and a reused key say nothing about the request itself.
      const unclear = res.status >= 500 || [401, 403, 408, 409, 422, 429].includes(res.status);
      throw new AutopayError(unclear ? 'unavailable' : 'refused');
    }
    return (await res.json().catch(() => {
      throw new AutopayError('unavailable');
    })) as unknown;
  }

  const at = (ref: string) => `/${encodeURIComponent(ref)}`;
  const checkoutOf = (subscription: unknown): ApprovalStep => {
    const session = text(
      (subscription as { subscription_session_id?: unknown })?.subscription_session_id,
    );
    if (!session) throw new AutopayError('unavailable');
    return { kind: 'checkout', session };
  };

  return {
    id: 'cashfree',
    live,
    async checkKeys() {
      try {
        // Asking for an approval that doesn't exist: any answer about it means the keys are good.
        const res = await send('GET', '/soma-connection-test');
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) return 'refused';
        return res.ok || res.status === 400 || res.status === 404 ? 'ok' : 'unreachable';
      } catch {
        return 'unreachable';
      }
    },
    async createMandate(r) {
      const created = await call(
        'POST',
        '',
        {
          subscription_id: r.ref,
          customer_details: {
            customer_name: r.payer.name,
            customer_email: r.payer.email,
            customer_phone: r.payer.phone,
          },
          plan_details: {
            plan_name: r.title.slice(0, 40),
            plan_type: 'ON_DEMAND',
            plan_currency: 'INR',
            plan_max_amount: r.maxPaise / 100,
          },
          authorization_details: {
            authorization_amount: CHECK_RUPEES,
            authorization_amount_refund: true,
            payment_methods: ['upi'],
          },
          subscription_meta: { return_url: r.returnUrl },
          ...(r.endsOn ? { subscription_expiry_time: `${r.endsOn}T23:59:59+05:30` } : {}),
        },
        r.ref.replace(/^soma-/, ''),
      );
      return checkoutOf(created);
    },
    async resumeApproval(ref) {
      return checkoutOf(await call('GET', at(ref)));
    },
    async getMandate(ref) {
      const found = await call('GET', at(ref));
      if (found === null) return 'missing';
      const state =
        MANDATE_STATES[text((found as { subscription_status?: unknown }).subscription_status)];
      if (!state) throw new AutopayError('unavailable');
      return state;
    },
    async cancelMandate(ref) {
      await call('POST', `${at(ref)}/manage`, { subscription_id: ref, action: 'CANCEL' });
    },
    async raiseCharge(c) {
      const raised = await call(
        'POST',
        '/pay',
        {
          subscription_id: c.ref,
          payment_id: c.chargeId,
          payment_type: 'CHARGE',
          payment_amount: c.amountPaise / 100,
          payment_schedule_date: `${c.chargeOn}T10:00:00+05:30`,
          payment_remarks: c.reason,
        },
        c.chargeId,
      );
      if (raised === null) throw new AutopayError('refused');
    },
    async getCharge(ref, chargeId) {
      const found = await call('GET', `${at(ref)}/payments/${encodeURIComponent(chargeId)}`);
      return found === null ? null : chargeOf(found as Payment);
    },
    async cancelCharge(ref, chargeId) {
      await call('POST', `${at(ref)}/payments/${encodeURIComponent(chargeId)}/manage`, {
        subscription_id: ref,
        payment_id: chargeId,
        action: 'CANCEL',
      });
    },
    async listCharges(ref) {
      const found = await call('GET', `${at(ref)}/payments`);
      if (found === null) return [];
      if (!Array.isArray(found)) throw new AutopayError('unavailable');
      return (found as Payment[])
        .filter((p) => p.payment_type !== 'AUTH')
        .map((p) => ({ chargeId: text(p.payment_id), ...chargeOf(p) }));
    },
    async readWebhook(headers, raw) {
      const signed = await verifyTimestampSignature(
        options.webhookSecret || clientSecret,
        headers.get('x-webhook-timestamp') ?? '',
        raw,
        headers.get('x-webhook-signature') ?? '',
      );
      if (!signed) return null;
      try {
        const { data } = JSON.parse(raw) as {
          data?: {
            subscription_id?: unknown;
            subscription_details?: { subscription_id?: unknown };
          };
        };
        const ref =
          text(data?.subscription_id) || text(data?.subscription_details?.subscription_id);
        return { ref };
      } catch {
        return null;
      }
    },
  };
}

/** base64(HMAC-SHA256(secret, timestamp + body)), compared in constant time. */
export async function verifyTimestampSignature(
  secret: string,
  timestamp: string,
  raw: string,
  signature: string,
): Promise<boolean> {
  if (!secret || !timestamp || !signature) return false;
  let given: Uint8Array<ArrayBuffer>;
  try {
    given = Uint8Array.from(atob(signature), (ch) => ch.charCodeAt(0));
  } catch {
    return false;
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, given, enc.encode(timestamp + raw));
}
