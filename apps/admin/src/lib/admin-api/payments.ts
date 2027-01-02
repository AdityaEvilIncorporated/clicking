// What each clinic has paid and what is due (T-073).
import { requestJson } from './client';

/** How a person records a payment. Autopay and online payments write their own. */
export type PaymentMethod = 'upi' | 'bank_transfer' | 'cash' | 'card';

export interface AdminClinicAccount {
  clinic_id: string;
  clinic_name: string;
  clinic_city: string | null;
  status: 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled' | null;
  billing_period: 'monthly' | 'quarterly' | 'yearly' | null;
  period_paise: number;
  next_due_on: string | null;
  next_due_paise: number;
  due_soon: boolean;
  overdue_paise: number;
  overdue_since: string | null;
  credit_paise: number;
  schedule_from: string | null;
  unpaid_before_paise: number;
}

export interface AdminPayment {
  id: string;
  amount_paise: number;
  paid_on: string;
  method: PaymentMethod | 'autopay' | 'online';
  reference: string | null;
  note: string | null;
  reverses_id: string | null;
  reversed: boolean;
  /** The clinic's bill for it (T-183). null: a practice payment or a reversal. */
  bill: {
    number: string;
    /** The email that still has to go out. */
    mail: 'bill' | 'cancelled' | null;
    mail_tries: number;
    mailed_at: string | null;
    no_details: boolean;
  } | null;
}

/** One payment of any clinic: owed, started or made. The server's words are in payment-list.ts. */
export interface AdminPaymentRow {
  id: string;
  clinic_id: string;
  clinic_name: string;
  status: 'paid' | 'reversed' | 'late' | 'due' | 'started' | 'not_finished' | 'failed';
  amount_paise: number;
  on: string;
  method: AdminPayment['method'] | null;
  reference: string | null;
  practice: boolean;
  started_on: string | null;
  closed: boolean;
}

export interface AdminPaymentList {
  ok: true;
  totals: { received_this_month_paise: number; late_paise: number; due_soon_paise: number };
  payments: AdminPaymentRow[];
}

export function listEveryPayment(): Promise<AdminPaymentList> {
  return requestJson('/api/admin/payments/all', { method: 'GET' });
}

export interface NewPayment {
  id: string;
  amount_paise: number;
  paid_on: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
}

const ofClinic = (clinicId: string) =>
  `/api/admin/clinics/${encodeURIComponent(clinicId)}/payments`;

export function listClinicAccounts(): Promise<{ ok: true; clinics: AdminClinicAccount[] }> {
  return requestJson('/api/admin/payments', { method: 'GET' });
}

export function getClinicPayments(
  clinicId: string,
): Promise<{ ok: true; account: AdminClinicAccount; payments: AdminPayment[] }> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function recordPayment(clinicId: string, payment: NewPayment): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), { method: 'POST', body: JSON.stringify(payment) });
}

export function reversePayment(
  clinicId: string,
  paymentId: string,
  reason: string,
): Promise<{ ok: true }> {
  return requestJson(`${ofClinic(clinicId)}/${encodeURIComponent(paymentId)}/reverse`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

/** The clinic's owner gets the bill by email once more, within a minute or two. */
export function sendBillAgain(clinicId: string, paymentId: string): Promise<{ ok: true }> {
  return requestJson(`${ofClinic(clinicId)}/${encodeURIComponent(paymentId)}/bill-email`, {
    method: 'POST',
    body: '{}',
  });
}
