// Each clinic's autopay: terms, charges and the switch for real money (T-113).
import { requestJson } from './client';

export type AutopayPeriod = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
/**
 * live_off: live keys are saved, but nobody has turned on real money. test_with_real: practice or
 * test keys next to real data. problem: the saved keys can't be read.
 */
export type AutopayConnection =
  'none' | 'practice' | 'test' | 'live_off' | 'live' | 'test_with_real' | 'problem';
/** What the payment company last said about the saved keys. null = not asked yet. */
export type AutopayKeysState = 'ok' | 'refused' | 'unreachable' | null;
export type AutopaySetupStep = 'webhook' | 'upi' | 'upi_high' | 'tried';

export interface AutopaySetup {
  /** The account the saved keys are for. */
  environment: 'test' | 'live' | null;
  webhook_url: string;
  webhook: boolean;
  upi: boolean;
  upi_high: boolean;
  /** seen: Soma saw a test charge go through. ticked: a Super Admin says so. */
  tried: 'seen' | 'ticked' | null;
}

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
  /**
   * For waiting terms: whether the clinic can see them. held: once real money is on. late: the
   * first charge date is too near for the notice.
   */
  offer?: 'offered' | 'held' | 'late' | 'other_account';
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
  /** Missing from an API older than T-132, like `offer` above. */
  keys_state?: AutopayKeysState;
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
  // Missing from an API older than T-132.
  keys_state?: AutopayKeysState;
  /** Clinics whose waiting terms need a new first charge date. */
  late?: { clinic_id: string; clinic_name: string }[];
  setup?: AutopaySetup;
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

export function tickAutopaySetup(step: AutopaySetupStep, done: boolean): Promise<{ ok: true }> {
  return requestJson('/api/admin/autopay/setup', {
    method: 'PUT',
    body: JSON.stringify({ step, done }),
  });
}

export function getClinicAutopay(clinicId: string): Promise<AdminClinicAutopay> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function proposeAutopay(clinicId: string, terms: AutopayTerms): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), { method: 'POST', body: JSON.stringify(terms) });
}

/** The same, but only if the clinic has no autopay yet. A second click changes nothing. */
export function proposeFirstAutopay(clinicId: string, terms: AutopayTerms): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), {
    method: 'POST',
    body: JSON.stringify({ ...terms, first_only: true }),
  });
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
