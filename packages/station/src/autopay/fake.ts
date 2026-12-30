import { verifyHmac } from './signature';
import {
  AutopayError,
  type AutopayProvider,
  type ChargeFailure,
  type ChargeState,
  type MandateState,
  type PaymentState,
} from './types';

interface FakeCharge extends ChargeState {
  chargeOn: string;
}

/** What the stand-in company knows. Tests change it to play the clinic and the bank. */
export interface FakeCompany {
  mandates: Map<
    string,
    { state: MandateState; maxPaise: number; charges: Map<string, FakeCharge> }
  >;
  payments: Map<string, PaymentState>;
  /** Today at the company, YYYY-MM-DD in India. Charges run when their day has come. */
  today: () => string;
  /** false: approvals wait until a test sets the state. */
  approvesAtOnce: boolean;
  /** Charges end like this when their day comes. null = paid. */
  nextFailure: ChargeFailure | null;
  /** Every call fails as if the network were down. */
  down: boolean;
  webhookSecret: string;
}

export function createFakeCompany(options: Partial<FakeCompany> = {}): FakeCompany {
  return {
    mandates: new Map(),
    payments: new Map(),
    today: () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    approvesAtOnce: true,
    nextFailure: null,
    down: false,
    webhookSecret: '',
    ...options,
  };
}

/** The one behind the practice connection. It lives as long as the server process. */
const practice = createFakeCompany();

/** Follows the same rules as a real company and moves no money. */
export function createFakeAutopayProvider(company: FakeCompany = practice): AutopayProvider {
  const find = (ref: string) => {
    if (company.down) throw new AutopayError('unavailable');
    return company.mandates.get(ref);
  };
  /** Runs what is due, then answers. */
  const settled = (ref: string) => {
    const mandate = find(ref);
    for (const [id, c] of mandate?.charges ?? []) {
      if (c.status !== 'scheduled') continue;
      if (mandate?.state !== 'active') {
        Object.assign(c, { status: 'failed', reason: 'approval_stopped' });
      } else if (c.chargeOn <= company.today()) {
        const reason = company.nextFailure;
        Object.assign(
          c,
          reason
            ? { status: 'failed', reason }
            : { status: 'paid', reference: `practice-${id.slice(0, 8)}`, paidOn: c.chargeOn },
        );
      }
    }
    return mandate;
  };

  return {
    id: 'fake',
    live: false,
    checkKeys: async () => (company.down ? 'unreachable' : 'ok'),
    createMandate: async (r) => {
      find(r.ref);
      company.mandates.set(r.ref, {
        state: company.approvesAtOnce ? 'active' : 'waiting',
        maxPaise: r.maxPaise,
        charges: new Map(),
      });
      return company.approvesAtOnce
        ? { kind: 'done' }
        : { kind: 'page', url: `https://practice.invalid/${r.ref}` };
    },
    resumeApproval: async (ref) => {
      if (!find(ref)) throw new AutopayError('refused');
      return { kind: 'page', url: `https://practice.invalid/${ref}` };
    },
    getMandate: async (ref) => find(ref)?.state ?? 'missing',
    cancelMandate: async (ref) => {
      const mandate = find(ref);
      if (!mandate) return;
      mandate.state = 'ended';
      for (const c of mandate.charges.values()) {
        if (c.status === 'scheduled') Object.assign(c, { status: 'cancelled' });
      }
    },
    raiseCharge: async (c) => {
      const mandate = find(c.ref);
      if (mandate?.charges.has(c.chargeId)) return;
      if (mandate?.state !== 'active' || c.amountPaise > mandate.maxPaise) {
        throw new AutopayError('refused');
      }
      if (c.chargeOn <= company.today()) throw new AutopayError('refused');
      mandate.charges.set(c.chargeId, {
        status: 'scheduled',
        amountPaise: c.amountPaise,
        chargeOn: c.chargeOn,
        reference: null,
        paidOn: null,
        reason: null,
      });
    },
    getCharge: async (ref, chargeId) => settled(ref)?.charges.get(chargeId) ?? null,
    cancelCharge: async (ref, chargeId) => {
      const charge = settled(ref)?.charges.get(chargeId);
      if (charge?.status !== 'scheduled') throw new AutopayError('refused');
      charge.status = 'cancelled';
    },
    listCharges: async (ref) =>
      [...(settled(ref)?.charges ?? [])].map(([chargeId, c]) => ({ chargeId, ...c })),
    // Paid at once, and straight back: there is no practice bank to visit.
    createPayment: async (r) => {
      if (company.down) throw new AutopayError('unavailable');
      const known = company.payments.get(r.id);
      if (known) return known;
      const paid = company.approvesAtOnce;
      const payment: PaymentState = {
        status: paid ? 'paid' : 'open',
        amountPaise: r.amountPaise,
        url: r.returnUrl,
        reference: paid ? `practice-${r.id.slice(0, 8)}` : null,
        paidOn: paid ? company.today() : null,
      };
      company.payments.set(r.id, payment);
      return payment;
    },
    getPayment: async (id) => {
      if (company.down) throw new AutopayError('unavailable');
      return company.payments.get(id) ?? null;
    },
    cancelPayment: async (id) => {
      if (company.down) throw new AutopayError('unavailable');
      const payment = company.payments.get(id);
      if (payment?.status === 'open') payment.status = 'closed';
    },
    readWebhook: async (headers, raw) => {
      const signature = headers.get('x-webhook-signature') ?? '';
      if (!(await verifyHmac(company.webhookSecret, raw, signature, 'base64'))) return null;
      const { ref, paymentId } = JSON.parse(raw) as { ref?: string; paymentId?: string };
      return { ...(ref ? { ref } : {}), ...(paymentId ? { paymentId } : {}) };
    },
  };
}
