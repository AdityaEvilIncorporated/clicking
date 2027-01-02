import type { Role } from '@clinic-os/schemas';
import { createAuthClient } from 'better-auth/react';
import { emailOTPClient, twoFactorClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  baseURL: typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:5173',
  basePath: '/api/auth',
  plugins: [emailOTPClient(), twoFactorClient()],
});

const beforeSignOut = new Set<() => Promise<void>>();

/** Work to finish, or to forget, before the next person can use this computer. */
export const onSignOut = (run: () => Promise<void>): void => {
  beforeSignOut.add(run);
};

/** Why this clinic can't be left yet, in words for the screen. */
export class NotReadyToLeave extends Error {
  override readonly name = 'NotReadyToLeave';
  constructor(
    message: string,
    /** The person may leave all the same: what is not saved is then lost. */
    readonly mayLeave: boolean,
  ) {
    super(message);
  }
}

const beforeLeaving = new Set<(anyway: boolean) => Promise<void>>();

/** Work to finish before another clinic opens. It rejects with NotReadyToLeave when it can't. */
export const onLeaveClinic = (run: (anyway: boolean) => Promise<void>): void => {
  beforeLeaving.add(run);
};

/** Held while a voice recording runs or is written up. Every tab of the browser can see it. */
const VOICE_LOCK = 'soma.voice';

/** Until the returned function runs, no tab of this browser opens another clinic. */
export function holdClinicForVoice(): () => void {
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  void navigator.locks?.request(VOICE_LOCK, { mode: 'shared' }, () => done).catch(() => undefined);
  return release;
}

/** Saves this clinic's unfinished work, then forgets it. Call it before any change of clinic. */
export async function leaveClinic(anyway = false): Promise<void> {
  const locks = await navigator.locks?.query().catch(() => null);
  if (locks?.held?.some((l) => l.name === VOICE_LOCK)) {
    throw new NotReadyToLeave('A recording is running. Finish it first, then switch.', false);
  }
  for (const run of beforeLeaving) await run(anyway);
  await Promise.all([...beforeSignOut].map((run) => run()));
}

export async function signOut() {
  await Promise.all([...beforeSignOut].map((run) => run()));
  return authClient.signOut();
}

export interface WorkspaceMembershipDto {
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string | null;
  role: Role;
}

export interface ClinicAccessDto {
  kind: 'ok' | 'due_notice' | 'blocked';
  status: 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled' | null;
  reason?: 'paused' | 'cancelled' | 'past_due_expired' | 'agreement' | 'price' | 'payment';
  ends_at: string | null;
  ends_on: string | null;
  days_left: number | null;
  notice_sent_at: string | null;
  notice_note: string | null;
}

export interface MeResponseDto {
  ok: true;
  user: {
    id: string;
    email: string;
    full_name: string;
    is_super_admin: boolean;
    two_factor_enabled: boolean;
  };
  memberships: WorkspaceMembershipDto[];
  activeClinicId: string | null;
  activeRole: Role | null;
  clinicAccess?: ClinicAccessDto;
  /** The clinic's owner is asked to agree to the price and terms (T-182). */
  agreementAsked?: boolean;
  /** This owner may add another clinic (T-184). */
  mayAddClinic?: boolean;
}

export interface OnboardingPayload {
  /** Finishes a clinic that was created without its records (see ClinicUnfinished). */
  clinic_id?: string;
  clinic_name: string;
  city: string | null;
  state: string | null;
  data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
  practice_type: 'solo' | 'polyclinic' | 'specialty';
  phone: string | null;
  doctor: {
    full_name: string;
    registration_number: string;
    council: string;
    qualifications: string[];
    specialty: string | null;
    signature_url: string | null;
  } | null;
  letterhead: {
    mode: 'blank' | 'preprinted';
    paper_size: 'A4' | 'A5';
    top_margin_mm: number;
    bottom_margin_mm: number;
    left_margin_mm?: number;
  };
}

export interface ClinicBootstrapDto {
  ok: true;
  role: Role;
  clinic: {
    id: string;
    name: string;
    slug: string;
    city: string | null;
    state: string | null;
    data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
  } | null;
  settings: {
    practice_type: 'solo' | 'polyclinic' | 'specialty';
    phone: string | null;
    letterhead: {
      mode: 'blank' | 'preprinted';
      paper_size: 'A4' | 'A5';
      top_margin_mm: number;
      bottom_margin_mm: number;
      left_margin_mm?: number;
    };
  } | null;
  queueCount: number;
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export async function fetchMe(): Promise<MeResponseDto | null> {
  const res = await fetch('/api/me', { credentials: 'include' });
  if (res.status === 401) return null;
  const body = await readJson<MeResponseDto | { ok: false; error?: string }>(res);
  if (!res.ok || !('ok' in body) || !body.ok) {
    throw new Error(('error' in body && body.error) || 'Failed to load account');
  }
  return body;
}

export async function selectWorkspace(clinicId: string): Promise<void> {
  const res = await fetch('/api/workspaces/select', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clinic_id: clinicId }),
  });
  if (!res.ok) {
    const body = await readJson<{ error?: string }>(res);
    throw new Error(body.error || 'Could not select clinic workspace');
  }
}

const CLINIC_CHANGED = 'soma.clinic-changed';

/**
 * Opens a page in the clinic that is now chosen, by loading the app again: patients, features and
 * live updates of the clinic before it are all forgotten. Other tabs share the choice of clinic, so
 * they are told to do the same.
 */
export function startInClinic(path: string): void {
  try {
    window.localStorage.setItem(CLINIC_CHANGED, String(Date.now()));
  } catch {
    // No storage: only this tab changes.
  }
  window.location.assign(path);
}

/** Runs `changed` when another tab of this browser opened another clinic. */
export function onClinicChangedElsewhere(changed: () => void): () => void {
  const listener = (e: StorageEvent) => {
    if (e.key === CLINIC_CHANGED && e.newValue) changed();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/** From one clinic to another: unfinished work is saved first, in the clinic it belongs to. */
export async function switchClinic(clinicId: string, path: string, anyway = false): Promise<void> {
  await leaveClinic(anyway);
  await selectWorkspace(clinicId);
  startInClinic(path);
}

/** The clinic exists, but its records could not be set up yet. Sending its id again finishes it. */
export class ClinicUnfinished extends Error {
  override readonly name = 'ClinicUnfinished';
  constructor(
    message: string,
    readonly clinicId: string,
  ) {
    super(message);
  }
}

export async function completeOnboarding(payload: OnboardingPayload): Promise<{
  clinic: { id: string; name: string; slug: string };
}> {
  const res = await fetch('/api/onboarding/complete', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    clinic?: { id: string; name: string; slug: string };
    clinic_id?: string;
  }>(res);
  if (!res.ok && body.clinic_id) {
    throw new ClinicUnfinished(body.error || 'Could not complete clinic setup', body.clinic_id);
  }
  if (!res.ok || !body.ok || !body.clinic) {
    throw new Error(body.error || 'Could not complete clinic setup');
  }
  return { clinic: body.clinic };
}

export async function sendWhatsAppOtp(
  phone: string,
): Promise<{ status: string; provider: string }> {
  const res = await fetch('/api/auth/whatsapp-otp/send', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  const body = await readJson<{ ok: boolean; error?: string; status?: string; provider?: string }>(
    res,
  );
  if (!res.ok || !body.ok) {
    throw new Error(body.error || 'Could not send WhatsApp OTP');
  }
  return { status: body.status ?? 'stubbed', provider: body.provider ?? 'waba-stub' };
}

export interface DoctorProfileSummaryDto {
  registration_number: string;
  council: string;
  qualifications: string[];
  specialty: string | null;
  cabin: string | null;
  has_signature: boolean;
}

export interface WorkspaceSummaryItemDto {
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string | null;
  state: string | null;
  role: Role;
  /** Closed until AnAtom has set its price, its owner has agreed, or its first payment is in. */
  opens_after?: 'price' | 'agreement' | 'payment' | null;
  doctor_profile_summary: DoctorProfileSummaryDto | null;
  waiting_count: number | null;
  in_consult_count: number | null;
  completed_today: number | null;
  appointments_today: number | null;
}

export interface WorkspacesSummaryDto {
  ok: true;
  activeClinicId: string | null;
  owned_count: number;
  max_owned_clinics: number;
  may_add_clinic: boolean;
  clinics: WorkspaceSummaryItemDto[];
}

export async function fetchWorkspacesSummary(): Promise<WorkspacesSummaryDto> {
  const res = await fetch('/api/workspaces/summary', { credentials: 'include' });
  const body = await readJson<WorkspacesSummaryDto | { ok: false; error?: string }>(res);
  if (!res.ok || !('ok' in body) || !body.ok) {
    throw new Error(('error' in body && body.error) || 'Failed to load clinics');
  }
  return body;
}

export async function syncDoctorProfileAcrossClinics(
  sourceClinicId?: string,
): Promise<{ updated_count: number }> {
  const res = await fetch('/api/workspaces/sync-doctor-profile', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sourceClinicId ? { source_clinic_id: sourceClinicId } : {}),
  });
  const body = await readJson<{ ok: boolean; error?: string; updated_count?: number }>(res);
  if (!res.ok || !body.ok) {
    throw new Error(body.error || 'Could not sync credentials');
  }
  return { updated_count: Number(body.updated_count ?? 0) };
}

export async function fetchClinicBootstrap(): Promise<ClinicBootstrapDto> {
  const res = await fetch('/api/clinic/bootstrap', { credentials: 'include' });
  const body = await readJson<ClinicBootstrapDto | { ok: false; error?: string }>(res);
  if (!res.ok || !('ok' in body) || !body.ok) {
    throw new Error(('error' in body && body.error) || 'Failed to load clinic workspace');
  }
  return body;
}
