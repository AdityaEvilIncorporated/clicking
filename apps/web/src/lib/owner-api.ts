import type { OwnerBill } from '@clinic-os/station/bills';
import type { Role } from '@clinic-os/schemas';

export type OwnerDockTier = 'mvp' | 'v1' | 'v2' | 'shell';

export interface OwnerClinicSummaryDto {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
}

/** The clinic's own deal (T-094). Money is paise per billing period unless the name says month. */
export interface OwnerPlanDto {
  name: string;
  billing_period: 'monthly' | 'quarterly' | 'yearly';
  /** What the clinic pays each billing period now: amount and add-ons, less a running discount. */
  period_price_paise: number;
  monthly_price_paise: number;
  gst: 'none' | 'included' | 'extra';
  renews_on: string | null;
}

export interface OwnerSubscriptionDto {
  id: string;
  status: 'trialing' | 'active' | 'past_due' | 'cancelled';
  starts_at: string;
  ends_at: string | null;
  /** Only the clinic's owner gets it. null for other staff. */
  plan: OwnerPlanDto | null;
}

export interface OwnerUsageMeterDto {
  dock_id: string;
  dock_name: string;
  meter_key: string;
  used: number;
  limit: number | null;
}

export interface OwnerDockCatalogItemDto {
  id: string;
  name: string;
  tier: OwnerDockTier;
  description: string;
  status: 'active' | 'trial' | 'locked';
  source: 'plan' | 'override' | 'trial' | null;
  trial_days_left: number | null;
  expires_at: string | null;
  has_open_request: boolean;
}

export interface OwnerDockRequestDto {
  id: string;
  dock_id: string;
  dock_name: string;
  note: string | null;
  status: 'open' | 'approved' | 'declined';
  created_at: string;
  resolved_at: string | null;
}

export interface OwnerDocksPlanDto {
  ok: true;
  role: Role;
  period_start: string;
  clinic: OwnerClinicSummaryDto | null;
  subscription: OwnerSubscriptionDto | null;
  meters: OwnerUsageMeterDto[];
  docks: OwnerDockCatalogItemDto[];
  requests: OwnerDockRequestDto[];
}

export interface OwnerDailyVolumeItemDto {
  date: string;
  day_label: string;
  count: number;
}

export interface OwnerDiagnosisItemDto {
  text: string;
  count: number;
  pct: number;
}

export interface OwnerDoctorMetricDto {
  doctor_id: string;
  doctor_name: string;
  specialty: string | null;
  cabin: string | null;
  patients_seen: number;
  approved_rx: number;
  scribe_consults: number;
  scribe_adoption_pct: number;
  collections_paise: number;
}

export interface OwnerOverviewDto {
  ok: true;
  role: Role;
  clinic: OwnerClinicSummaryDto | null;
  patients_seen: number;
  patients_seen_delta_pct: number | null;
  total_collections_paise: number;
  upi_pct: number;
  cash_pct: number;
  fee_tally_available: boolean;
  avg_wait_minutes: number;
  scribe_consults: number;
  scribe_adoption_pct: number;
  daily_volume: OwnerDailyVolumeItemDto[];
  top_diagnoses: OwnerDiagnosisItemDto[];
  digest_enabled: boolean;
  by_doctor?: OwnerDoctorMetricDto[];
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

function assertOk<T extends { ok?: boolean; error?: string }>(
  res: Response,
  body: T,
  fallback: string,
): T {
  if (!res.ok || !body.ok) {
    throw new Error(body.error || fallback);
  }
  return body;
}

export function formatInrFromPaise(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(rupees)}`;
}

const PERIOD_WORDS = { monthly: 'a month', quarterly: 'a quarter', yearly: 'a year' } as const;

/** The exact price, for example "₹1,999.50 a month" or "₹2,499 a month, GST extra". */
export function formatPlanPrice(plan: OwnerPlanDto): string {
  const paise = plan.period_price_paise;
  const price = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);
  const gst = plan.gst === 'none' ? '' : `, GST ${plan.gst}`;
  return `₹${price} ${PERIOD_WORDS[plan.billing_period]}${gst}`;
}

export function formatIstDate(iso: string | null | undefined): string {
  if (!iso) return 'Ongoing';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

export function initialsFromName(name: string | null | undefined): string {
  if (!name) return 'CO';
  const parts = name
    .replace(/^dr\.?\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'CO';
  const first = parts[0]?.[0] ?? 'C';
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '');
  return `${first}${second}`.toUpperCase();
}

export async function fetchOwnerDocksPlan(): Promise<OwnerDocksPlanDto> {
  const res = await fetch('/api/owner/docks-plan', { credentials: 'include' });
  const body = await readJson<OwnerDocksPlanDto | { ok: false; error?: string }>(res);
  assertOk(res, body, 'Failed to load docks & plan');
  return body as OwnerDocksPlanDto;
}

export async function createOwnerDockRequest(payload: {
  dock_id: string;
  note?: string | null;
}): Promise<OwnerDockRequestDto> {
  const res = await fetch('/api/owner/dock-requests', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    request?: OwnerDockRequestDto;
  }>(res);
  assertOk(res, body, 'Could not submit feature request');
  if (!body.request) throw new Error('Feature request missing in response');
  return body.request;
}

export async function fetchOwnerOverview(): Promise<OwnerOverviewDto> {
  const res = await fetch('/api/owner/overview', { credentials: 'include' });
  const body = await readJson<OwnerOverviewDto | { ok: false; error?: string }>(res);
  assertOk(res, body, 'Failed to load clinic overview');
  return body as OwnerOverviewDto;
}

export async function updateOwnerDigest(enabled: boolean): Promise<boolean> {
  const res = await fetch('/api/owner/digest', {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  const body = await readJson<{ ok: boolean; error?: string; digest_enabled?: boolean }>(res);
  assertOk(res, body, 'Could not update WhatsApp digest setting');
  return Boolean(body.digest_enabled);
}

export type AutopayMethod = 'card' | 'upi';

/** The clinic's autopay (T-113). Days are calendar days in India, money is paise. */
export interface OwnerAutopayTermsDto {
  id: string;
  status: 'awaiting_approval' | 'approving' | 'active' | 'paused';
  paused_by: 'admin' | 'clinic' | null;
  amount_paise: number;
  max_paise: number;
  billing_period: 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
  first_charge_on: string;
  ends_on: string | null;
  /** No money moves. */
  practice: boolean;
  /** What these terms can be approved with. */
  methods: AutopayMethod[];
}

export interface OwnerAutopayDto {
  ok: true;
  current: OwnerAutopayTermsDto | null;
  waiting: OwnerAutopayTermsDto | null;
  stopped_by: 'admin' | 'clinic' | 'replaced' | 'finished' | null;
  /** Announced and on its way. */
  upcoming: { charge_on: string; amount_paise: number; period_from: string } | null;
  next_on: string | null;
  charges: { id: string; charge_on: string; amount_paise: number; status: 'paid' | 'failed' }[];
}

export async function fetchOwnerAutopay(): Promise<OwnerAutopayDto> {
  const res = await fetch('/api/owner/autopay', { credentials: 'include' });
  const body = await readJson<OwnerAutopayDto | { ok: false; error?: string }>(res);
  return assertOk(res, body, 'Autopay did not load') as OwnerAutopayDto;
}

async function postAutopay<T>(path: string, payload: object, fallback: string): Promise<T> {
  const res = await fetch(`/api/owner/autopay/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  return assertOk(res, body, fallback) as T;
}

/** page: the payment company's page for the approval; null = approved already. */
export const approveOwnerAutopay = (autopayId: string, phone: string, method: AutopayMethod) =>
  postAutopay<{ page: string | null }>(
    'approve',
    { autopay_id: autopayId, phone, method },
    'The approval did not start. Try again.',
  );

export const stopOwnerAutopay = () =>
  postAutopay<{ confirmed: boolean }>('stop', {}, 'Autopay was not stopped. Try again.');

/** What the clinic owes AnAtom and can pay online now (T-180). */
export interface OwnerPayDto {
  ok: true;
  due: { amount_paise: number; due_on: string | null; late: boolean } | null;
  /** No money moves. */
  practice: boolean;
  last_paid: { amount_paise: number; on: string } | null;
  /** A new clinic: closed until its first payment has come in. */
  waiting?: boolean;
  /** The payment page was opened, and the payment company has no payment yet. */
  started?: boolean;
}

export async function fetchOwnerPay(): Promise<OwnerPayDto> {
  const res = await fetch('/api/owner/pay', { credentials: 'include' });
  const body = await readJson<OwnerPayDto | { ok: false; error?: string }>(res);
  return assertOk(res, body, 'Your bill did not load') as OwnerPayDto;
}

/** One bill from AnAtom, with everything that its PDF shows (T-183). */
export type OwnerBillDto = OwnerBill;

export async function fetchOwnerBills(): Promise<OwnerBillDto[]> {
  const res = await fetch('/api/owner/bills', { credentials: 'include' });
  const body = await readJson<{ ok: boolean; bills: OwnerBillDto[]; error?: string }>(res);
  return (assertOk(res, body, 'Your bills did not load') as { bills: OwnerBillDto[] }).bills;
}

/** The payment company's page for exactly this amount. */
export async function startOwnerPayment(amountPaise: number): Promise<{ url: string }> {
  const res = await fetch('/api/owner/pay', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amount_paise: amountPaise }),
  });
  const body = await readJson<{ ok: boolean; url: string; error?: string }>(res);
  return assertOk(res, body, 'The payment page did not open. Try again.') as { url: string };
}
