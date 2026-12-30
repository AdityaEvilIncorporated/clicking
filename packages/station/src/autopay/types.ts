/*
 * One payment company behind one interface. All money is whole paise and all days are calendar
 * days in India. `ref` is our name for a clinic's approval, `chargeId` our id for one charge: the
 * company must treat a second charge with the same id as the same charge.
 *
 * The company itself tells the clinic about each charge at least 24 hours before it, with the
 * amount, date and reason, and does not charge if that notice cannot be sent (RBI e-mandate
 * rules). An adapter for a company that does not do this must do both itself.
 */

/** `missing`: the company has never heard of it. */
export type MandateState = 'waiting' | 'active' | 'paused' | 'ended' | 'missing';

/** What the clinic does next: open the company's own page, or nothing more. */
export type ApprovalStep = { kind: 'page'; url: string } | { kind: 'done' };

/** What the clinic approves autopay with. */
export type MandateMethod = 'card' | 'upi';

export interface MandateRequest {
  ref: string;
  method: MandateMethod;
  /** The highest amount one charge may reach. This is what the clinic approves. */
  maxPaise: number;
  endsOn: string | null;
  /** Shown to the clinic, for example "Soma by AnAtom, monthly". */
  title: string;
  /** Passed on and never stored or logged by us. */
  payer: { name: string; email: string; phone: string };
}

/** One payment that a clinic makes itself, on the company's own page. */
export interface PaymentRequest {
  /** Our id. The company keeps one payment per id. */
  id: string;
  amountPaise: number;
  title: string;
  returnUrl: string;
}

export interface PaymentState {
  status: 'open' | 'paid' | 'closed';
  amountPaise: number;
  /** The company's page, where it can be paid. */
  url: string;
  reference: string | null;
  paidOn: string | null;
}

export type ChargeFailure =
  'low_balance' | 'approval_stopped' | 'notice_not_sent' | 'bank_declined' | 'refused';

export interface ChargeState {
  status: 'scheduled' | 'paid' | 'failed' | 'cancelled';
  amountPaise: number;
  /** The company's number for the payment. */
  reference: string | null;
  paidOn: string | null;
  reason: ChargeFailure | null;
}

/** `refused`: the company does not accept our keys. `unreachable`: no clear answer. */
export type KeysState = 'ok' | 'refused' | 'unreachable';

export interface AutopayProvider {
  readonly id: string;
  /** Real money. */
  readonly live: boolean;
  /** Asks the company whether it accepts our keys. Changes nothing there, and never throws. */
  checkKeys(): Promise<KeysState>;
  createMandate(request: MandateRequest): Promise<ApprovalStep>;
  /** The next step again, for an approval that is still waiting. */
  resumeApproval(ref: string): Promise<ApprovalStep>;
  getMandate(ref: string): Promise<MandateState>;
  /** Ends the approval. Charges that have not run yet fall away with it. */
  cancelMandate(ref: string): Promise<void>;
  raiseCharge(charge: {
    ref: string;
    chargeId: string;
    amountPaise: number;
    chargeOn: string;
    reason: string;
  }): Promise<void>;
  /** null: the company has never heard of this charge. */
  getCharge(ref: string, chargeId: string): Promise<ChargeState | null>;
  cancelCharge(ref: string, chargeId: string): Promise<void>;
  /**
   * Takes an announced charge once its time has come. Does nothing before that, or if it was asked
   * before. Two calls at the same moment are not safe: only the hourly job calls it, under a lock.
   * A company that takes the money by itself has no need of it.
   */
  collectCharge?(ref: string, chargeId: string): Promise<void>;
  /**
   * The company's side of an approval's charges, for the daily check. `known` are the charges we
   * have; a company that can list the rest adds them.
   */
  listCharges(
    ref: string,
    known: readonly string[],
  ): Promise<(ChargeState & { chargeId: string })[]>;
  /** The page to pay on. Asking again with the same id gives the same payment. */
  createPayment(request: PaymentRequest): Promise<PaymentState>;
  /** null: the company has never heard of this payment. */
  getPayment(id: string): Promise<PaymentState | null>;
  cancelPayment(id: string): Promise<void>;
  /**
   * null unless the message is proven to come from the company. It only says what to look at: the
   * caller then asks the company itself, so repeats and old messages do no harm.
   */
  readWebhook(headers: Headers, raw: string): Promise<{ ref?: string; paymentId?: string } | null>;
}

/**
 * `refused`: the company said no, and asking again won't help. `unavailable`: no clear answer, so
 * it may or may not have happened. Never carries the company's own text: it can name a person.
 */
export class AutopayError extends Error {
  override readonly name = 'AutopayError';
  constructor(
    readonly code: 'refused' | 'unavailable',
    /** For whoever looks into it: which call, and its status. Ids and their words never get in. */
    readonly why = '',
  ) {
    super(code);
  }
}
