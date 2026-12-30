import type {
  Allergy,
  DoctorProfile,
  Role,
  RxApprover,
  RxDraft,
  Sex,
  Vitals,
} from '@clinic-os/schemas';
import type { LetterheadConfig } from '@clinic-os/station/auth';

export interface PatientSummary {
  id: string;
  clinic_id: string;
  patient_number?: number;
  patient_code?: string;
  phone: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  weight_kg: number | null;
  abha_number: string | null;
  allergies: Allergy[];
  created_at: string;
  last_visit_at: string | null;
  family_count: number;
}

export interface PatientConsentItem {
  id: string;
  purpose: 'ambient_recording' | 'whatsapp_rx' | 'abdm_share';
  granted: boolean;
  notice_version: string;
  language: 'en' | 'hi';
  recorded_at: string;
}

export interface PatientEncounterItem {
  id: string;
  doctor_id: string | null;
  doctor_name?: string | null;
  doctor_cabin?: string | null;
  token_number: number;
  status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
  vitals: Vitals;
  /** Saved in words that can't be read as a measurement. */
  vitals_unread?: string[];
  created_at: string;
}

export interface PatientPrescriptionItem {
  id: string;
  encounter_id: string;
  version: number;
  status: 'draft' | 'approved';
  structured_rx: RxDraft;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name?: string | null;
  /** false: another doctor's patient, so this doctor doesn't print or send it. */
  may_send?: boolean;
  created_at: string;
}

export interface PatientDetailDto {
  patient: Omit<PatientSummary, 'last_visit_at' | 'family_count'>;
  familyMembers: {
    id: string;
    patient_code?: string;
    full_name: string;
    age_years: number | null;
    sex: Sex | null;
  }[];
  consents: PatientConsentItem[];
  encounters: PatientEncounterItem[];
  prescriptions: PatientPrescriptionItem[];
}

export interface ClinicMemberDto {
  id: string;
  user_id: string;
  role: Role;
  doctor_profile: DoctorProfile | null;
  active: boolean;
  created_at: string;
  full_name: string;
  email: string;
}

/** What happened to the invitation email. Only `sent` means that it was sent. */
export type InviteMail = 'sent' | 'failed' | 'not_set_up' | 'wait' | 'limit';

export interface ClinicInviteDto {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  status: 'pending' | 'accepted' | 'revoked';
  created_at: string;
  /** null = the invitation email was never sent. */
  emailed_at: string | null;
}

export interface SettingsResponseDto {
  ok: true;
  role: Role;
  clinic: {
    id: string;
    name: string;
    slug: string;
    city: string | null;
    state: string | null;
    address?: string | null;
    data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
  } | null;
  settings: {
    practice_type: 'solo' | 'polyclinic' | 'specialty';
    phone: string | null;
    patient_id_prefix?: string;
    letterhead: LetterheadConfig;
    owner_doctor_profile: DoctorProfile | null;
    updated_at: string | null;
  };
  members: ClinicMemberDto[];
  invites: ClinicInviteDto[];
  doctors_front_desk?: boolean;
  /** Owner only: the people who see patients. */
  doctor_ids?: string[];
  /** Owner only: whole rupees by user id. Left out: the clinic's consultation fee. */
  doctor_fees?: Record<string, number>;
}

export interface AuditLogEntryDto {
  id: string;
  actor_user_id: string | null;
  actor_label: string;
  actor_role: Role | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, string | number | boolean | null>;
  occurred_at: string;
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

export function resolveSignatureImgSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/api/settings/signature')) return url;
  if (url.startsWith('data:image/')) return url;
  try {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/settings/signature') {
      return `${parsed.pathname}${parsed.search}`;
    }
    return url;
  } catch {
    return null;
  }
}

/** Allows only clinic-scoped logo proxy paths so a printed preview never calls out to external hosts. */
export function resolveLogoImgSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.startsWith('/api/settings/logo?key=') ? url : null;
}

export interface PatientPage {
  patients: PatientSummary[];
  /** Pass to `fetchPatientPage` for the next page. Null on the last page. */
  next_cursor: string | null;
  /** May this person add patients and give tokens? A doctor may not, unless the owner says so. */
  front_desk: boolean;
}

/** One page of all the clinic's patients, newest first. */
export async function fetchPatientPage(
  options: { cursor?: string | null; limit?: number } = {},
): Promise<PatientPage> {
  const params = new URLSearchParams();
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.limit) params.set('limit', String(options.limit));
  const qs = params.toString();
  const res = await fetch(`/api/patients${qs ? `?${qs}` : ''}`, { credentials: 'include' });
  const body = await readJson<{ ok: boolean; error?: string } & Partial<PatientPage>>(res);
  assertOk(res, body, 'Failed to load patients');
  return {
    patients: body.patients ?? [],
    next_cursor: body.next_cursor ?? null,
    front_desk: body.front_desk !== false,
  };
}

/** Searches all the clinic's patients (at most 50, best first). No text: the newest patients. */
export async function fetchPatients(query = ''): Promise<PatientSummary[]> {
  const q = query.trim();
  if (!q) return (await fetchPatientPage()).patients;
  // Search text goes in the body, never in the address, which can end up in logs (T-080).
  const res = await fetch('/api/patients/search', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q }),
  });
  const body = await readJson<{ ok: boolean; error?: string; patients?: PatientSummary[] }>(res);
  assertOk(res, body, 'Failed to load patients');
  return body.patients ?? [];
}

export async function createPatient(payload: {
  full_name: string;
  phone: string;
  age_years: number | null;
  sex: Sex | null;
  weight_kg?: number | null;
  abha_number?: string | null;
  allergies?: Allergy[];
}): Promise<PatientSummary> {
  const res = await fetch('/api/patients', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ ok: boolean; error?: string; patient?: PatientSummary }>(res);
  assertOk(res, body, 'Could not create patient');
  if (!body.patient) throw new Error('Patient missing in response');
  return body.patient;
}

export async function updatePatientDetails(
  id: string,
  payload: {
    full_name?: string;
    phone?: string;
    age_years?: number | null;
    sex?: Sex | null;
    weight_kg?: number | null;
    abha_number?: string | null;
  },
): Promise<PatientSummary> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ ok: boolean; error?: string; patient?: PatientSummary }>(res);
  assertOk(res, body, 'Could not update patient details');
  if (!body.patient) throw new Error('Patient missing in response');
  return body.patient;
}

/** Adds one allergy. The server never changes or removes one here. Returns the whole list. */
export async function addPatientAllergy(id: string, substance: string): Promise<Allergy[]> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}/allergies`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ substance }),
  });
  const body = await readJson<{ ok: boolean; error?: string; allergies?: Allergy[] }>(res);
  assertOk(res, body, 'The allergy was not saved. Try again.');
  return body.allergies ?? [];
}

/** Settings > Team: may doctors also work at the front desk? */
export async function saveDoctorsFrontDesk(doctors: boolean): Promise<void> {
  const res = await fetch('/api/settings/front-desk', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ doctors }),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'This was not saved. Try again.');
}

export async function saveDoctorFees(fees: Record<string, number>): Promise<void> {
  const res = await fetch('/api/settings/doctor-fees', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fees }),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'The fees were not saved. Try again.');
}

export async function fetchPatientDetail(id: string): Promise<PatientDetailDto> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}`, { credentials: 'include' });
  const body = await readJson<(PatientDetailDto & { ok: true }) | { ok: false; error?: string }>(
    res,
  );
  assertOk(res, body, 'Failed to load patient chart');
  return body as PatientDetailDto;
}

export async function addPatientToQueue(id: string): Promise<{ token_number: number }> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}/queue`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    encounter?: { token_number: number };
  }>(res);
  assertOk(res, body, 'Could not add patient to queue');
  return body.encounter ?? { token_number: 1 };
}

export async function exportPatientBundle(id: string): Promise<Record<string, unknown>> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}/export`, {
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string; export?: Record<string, unknown> }>(
    res,
  );
  assertOk(res, body, 'Could not export patient record');
  return body.export ?? {};
}

export async function deleteOrErasePatient(id: string): Promise<'deleted' | 'erased'> {
  const res = await fetch(`/api/patients/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string; mode?: 'deleted' | 'erased' }>(res);
  assertOk(res, body, 'Could not remove patient data');
  return body.mode ?? 'erased';
}

/** The approving doctor's details for a reprint; rejects with a clear message if there are none. */
export async function fetchRxApprover(prescriptionId: string): Promise<RxApprover> {
  const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/approver`, {
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string; approver?: RxApprover }>(res);
  assertOk(res, body, 'Could not load the prescribing doctor');
  if (!body.approver) throw new Error('Could not load the prescribing doctor');
  return body.approver;
}

/** Makes the patient's link to the stored prescription PDF and the WhatsApp message carrying it. */
export async function createRxLink(prescriptionId: string): Promise<string> {
  const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/share`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ language: 'en' }),
  });
  const body = await readJson<{ ok: boolean; error?: string; whatsappUrl?: string }>(res);
  assertOk(res, body, 'Could not make the WhatsApp message');
  if (!body.whatsappUrl) throw new Error('Could not make the WhatsApp message');
  return body.whatsappUrl;
}

export async function fetchSettings(): Promise<SettingsResponseDto> {
  const res = await fetch('/api/settings', { credentials: 'include' });
  const body = await readJson<SettingsResponseDto | { ok: false; error?: string }>(res);
  assertOk(res, body, 'Failed to load clinic settings');
  return body as SettingsResponseDto;
}

export async function saveSettings(payload: {
  clinic?: { name: string; city: string | null; state: string | null; address?: string | null };
  practice_type?: 'solo' | 'polyclinic' | 'specialty';
  phone?: string | null;
  patient_id_prefix?: string;
  letterhead?: LetterheadConfig;
  owner_doctor_profile?: DoctorProfile;
  doctor_full_name?: string;
}): Promise<SettingsResponseDto['settings']> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    settings?: SettingsResponseDto['settings'];
  }>(res);
  assertOk(res, body, 'Could not save settings');
  if (!body.settings) throw new Error('Settings missing in response');
  return body.settings;
}

/** `linked`: it is saved in the person's own details, so their prescriptions carry it. */
export async function uploadSignatureFile(
  file: File,
): Promise<{ key: string; signature_url: string; linked: boolean }> {
  const form = new FormData();
  form.set('file', file);
  const res = await fetch('/api/settings/signature', {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    key?: string;
    signature_url?: string;
    linked?: boolean;
  }>(res);
  assertOk(res, body, 'Could not upload signature');
  return {
    key: body.key ?? '',
    signature_url: body.signature_url ?? '',
    linked: body.linked === true,
  };
}

export async function inviteClinicStaff(payload: {
  email: string;
  full_name: string;
  role: Role;
  doctor_profile: DoctorProfile | null;
}): Promise<{ outcome: string; mail: InviteMail }> {
  const res = await fetch('/api/settings/staff/invite', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{
    ok: boolean;
    error?: string;
    outcome?: string;
    mail?: InviteMail;
  }>(res);
  assertOk(res, body, 'Could not save the invitation');
  return { outcome: body.outcome ?? 'invited', mail: body.mail ?? 'failed' };
}

/** Sends the invitation email again. */
export async function sendClinicInvite(id: string): Promise<InviteMail> {
  const res = await fetch(`/api/settings/staff/invites/${encodeURIComponent(id)}/send`, {
    method: 'POST',
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string; mail?: InviteMail }>(res);
  assertOk(res, body, 'The email was not sent. Try again.');
  return body.mail ?? 'failed';
}

/** The signed-in person's own name. */
export async function saveMyName(fullName: string): Promise<void> {
  const res = await fetch('/api/settings/my-name', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ full_name: fullName }),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Your name was not saved. Try again.');
}

/** Saves the clinic's prescription letterhead (owner or doctor, T-157). */
export async function saveLetterhead(letterhead: LetterheadConfig): Promise<LetterheadConfig> {
  const res = await fetch('/api/settings/letterhead', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(letterhead),
  });
  const body = await readJson<{ ok: boolean; error?: string; letterhead?: LetterheadConfig }>(res);
  assertOk(res, body, 'Could not save letterhead');
  return body.letterhead ?? letterhead;
}

export async function revokeClinicInvite(id: string): Promise<void> {
  const res = await fetch(`/api/settings/staff/invites/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not revoke invite');
}

export async function changeStaffRole(
  memberId: string,
  payload: { role: Role; doctor_profile: DoctorProfile | null },
): Promise<void> {
  const res = await fetch(`/api/settings/staff/members/${encodeURIComponent(memberId)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not change the role');
}

/** Corrects a doctor's registration details; their role and signature stay as they are (T-114). */
export async function changeDoctorDetails(
  memberId: string,
  details: Omit<DoctorProfile, 'signature_url'>,
): Promise<void> {
  const res = await fetch(`/api/settings/staff/members/${encodeURIComponent(memberId)}/doctor`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(details),
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not save the details');
}

export interface FeatureSettingDto {
  dock_id: string;
  key: string;
  label: string;
  help?: string;
  warning?: { on: boolean; title: string; text: string; accept: string };
  kind: 'switch' | 'number' | 'choice' | 'list' | 'text';
  options?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
  value: unknown;
}

export interface FeatureSettingsDto {
  can_edit: boolean;
  groups: { id: string; name: string; fields: FeatureSettingDto[] }[];
}

export async function fetchFeatureSettings(): Promise<FeatureSettingsDto> {
  const res = await fetch('/api/settings/features', { credentials: 'include' });
  const body = await readJson<FeatureSettingsDto & { ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not load feature settings');
  return body;
}

export async function saveFeatureSettings(
  changes: { dock_id: string; key: string; value: unknown }[],
): Promise<FeatureSettingsDto> {
  const res = await fetch('/api/settings/features', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ changes }),
  });
  const body = await readJson<FeatureSettingsDto & { ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not save settings');
  return body;
}

export async function removeStaffMember(memberId: string): Promise<void> {
  const res = await fetch(`/api/settings/staff/members/${encodeURIComponent(memberId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const body = await readJson<{ ok: boolean; error?: string }>(res);
  assertOk(res, body, 'Could not remove this person');
}

export async function fetchAuditLogs(filters?: {
  action?: string;
  entity_type?: string;
}): Promise<AuditLogEntryDto[]> {
  const params = new URLSearchParams();
  if (filters?.action) params.set('action', filters.action);
  if (filters?.entity_type) params.set('entity_type', filters.entity_type);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetch(`/api/audit-logs${qs}`, { credentials: 'include' });
  const body = await readJson<{ ok: boolean; error?: string; logs?: AuditLogEntryDto[] }>(res);
  assertOk(res, body, 'Failed to load audit log');
  return body.logs ?? [];
}

export async function fetchEnabledDocks(): Promise<string[]> {
  const res = await fetch('/api/docks', { credentials: 'include' });
  if (!res.ok) return [];
  const body = await readJson<{ enabled?: string[] }>(res);
  return Array.isArray(body.enabled) ? body.enabled : [];
}
