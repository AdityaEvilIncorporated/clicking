import { isOffline } from '@clinic-os/offline';
import type { Role } from '@clinic-os/schemas';
import { createAuthClient } from 'better-auth/react';
import { emailOTPClient, twoFactorClient } from 'better-auth/client/plugins';
import { forgetThisDay, personAnswered } from './offline';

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

const SIGN_OUT_OWED = 'soma.sign-out-owed';
const owe = (owed: boolean): void => {
  try {
    if (owed) window.localStorage.setItem(SIGN_OUT_OWED, '1');
    else window.localStorage.removeItem(SIGN_OUT_OWED);
  } catch {
    // No storage: the server's own time limit ends the session.
  }
};
const owed = (): boolean => {
  try {
    return window.localStorage.getItem(SIGN_OUT_OWED) !== null;
  } catch {
    return false;
  }
};

export async function signOut() {
  await Promise.all([...beforeSignOut].map((run) => run()));
  await forgetThisDay();
  // Without internet the server can't end the session now. It is ended before anything else is
  // asked, so the next person does not find this one signed in.
  if (isOffline()) owe(true);
  return authClient.signOut();
}

/** Somebody signed in after all, so there is no older session left to end. */
export const signedIn = (): void => owe(false);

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
  reason?: 'paused' | 'cancelled' | 'past_due_expired';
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
}

export interface OnboardingPayload {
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
  if (owed()) {
    if (isOffline()) return null;
    const ended = await authClient.signOut();
    if (ended.error) throw new Error('Could not sign out');
    owe(false);
  }
  const res = await fetch('/api/me', { credentials: 'include' });
  if (res.status === 401) {
    personAnswered(null);
    return null;
  }
  const body = await readJson<MeResponseDto | { ok: false; error?: string }>(res);
  if (!res.ok || !('ok' in body) || !body.ok) {
    throw new Error(('error' in body && body.error) || 'Failed to load account');
  }
  personAnswered(body);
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
export async function switchClinic(clinicId: string, path: string): Promise<void> {
  await Promise.all([...beforeSignOut].map((run) => run()));
  await forgetThisDay();
  await selectWorkspace(clinicId);
  startInClinic(path);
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
  }>(res);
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
