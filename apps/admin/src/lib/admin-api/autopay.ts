// Each clinic's autopay: terms, charges and the switch for real money (T-113).
import { requestJson } from './client';

export type AutopayPeriod = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
/** live_off: live keys are saved, but nobody has turned on real money. */
export type AutopayConnection = 'none' | 'practice' | 'test' | 'live_off' | 'live' | 'problem';

export interface AutopayTerms {
  amount_paise: number;
  /** The most one charge can be. The clinic approves it. */
  max_paise: number;
  billing_period: AutopayPeriod;
  first_charge_on: string;
  ends_on: string | null;
}

export interface AdminAutopay extends AutopayTerms {
  id: string;
  status: 'awaiting_approval' | 'approving' | 'active' | 'paused' | 'ended';
  paused_by: 'admin' | 'clinic' | null;
  approved_at: string | null;
  live: boolean;
  /** false: made with another payment account, which is not the one connected now. */
  connected: boolean;
}

export interface AutopayCharge {
  id: string;
  period_from: string;
  period_to: string;
  charge_on: string;
  amount_paise: number;
  status: 'planned' | 'scheduled' | 'paid' | 'failed' | 'cancelled' | 'skipped';
  reason: string | null;
}

export interface AutopayDifference {
  id: string;
  kind:
    'approval_missing' | 'paid_only_there' | 'paid_only_here' | 'amount_differs' | 'unknown_charge';
  ours_paise: number | null;
  theirs_paise: number | null;
  found_at: string;
}

export interface AdminClinicAutopay {
  ok: true;
  connection: AutopayConnection;
  current: AdminAutopay | null;
  waiting: AdminAutopay | null;
  last_end: { reason: 'admin' | 'clinic' | 'finished'; at: string } | null;
  /** What the clinic's deal says, to start from. null = no deal. */
  deal: Omit<AutopayTerms, 'ends_on'> | null;
  charges: AutopayCharge[];
  differences: AutopayDifference[];
}

export interface AdminAutopayOverview {
  ok: true;
  connection: AutopayConnection;
  last_check_on: string | null;
  differences: { clinic_id: string; clinic_name: string; count: number }[];
}

const ofClinic = (clinicId: string) => `/api/admin/clinics/${encodeURIComponent(clinicId)}/autopay`;

export function getAutopayOverview(): Promise<AdminAutopayOverview> {
  return requestJson('/api/admin/autopay', { method: 'GET' });
}

export function setAutopayLive(live: boolean): Promise<{ ok: true }> {
  return requestJson('/api/admin/autopay/live', {
    method: 'POST',
    body: JSON.stringify({ live, confirm: true }),
  });
}

export function getClinicAutopay(clinicId: string): Promise<AdminClinicAutopay> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function proposeAutopay(clinicId: string, terms: AutopayTerms): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), { method: 'POST', body: JSON.stringify(terms) });
}

export function changeAutopayAmount(
  clinicId: string,
  autopayId: string,
  amountPaise: number,
): Promise<{ ok: true }> {
  return requestJson(`${ofClinic(clinicId)}/${encodeURIComponent(autopayId)}`, {
    method: 'PUT',
    body: JSON.stringify({ amount_paise: amountPaise }),
  });
}

/** confirmed: false = saved, but the payment company has not answered yet. It is tried again. */
export function setAutopayStatus(
  clinicId: string,
  autopayId: string,
  action: 'pause' | 'resume' | 'cancel',
): Promise<{ ok: true; confirmed: boolean }> {
  return requestJson(`${ofClinic(clinicId)}/${encodeURIComponent(autopayId)}/status`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}
