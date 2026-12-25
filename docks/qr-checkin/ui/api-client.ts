import type { AskedConsent, ConsentAnswer } from '@clinic-os/schemas';

export interface QrInfoResponse {
  ok: boolean;
  dock: string;
  clinicId: string;
  /** `<public site>/p/checkin`, or null when the public site's address is not configured. */
  checkinBaseUrl: string | null;
  settings: {
    token_prefix: string;
    default_language: 'en' | 'hi';
    symptom_chips: string[];
  };
}

export type Sex = 'male' | 'female' | 'other';

export interface QrSubmissionItem {
  id: string;
  status: 'unverified' | 'confirmed' | 'dismissed';
  /** As typed by the visitor. Nobody has checked it while status is `unverified`. */
  fullName: string;
  ageYears: number | null;
  sex: Sex | null;
  maskedPhone: string;
  symptomChip: string | null;
  requestedWhatsapp: boolean;
  requestedAmbient: boolean;
  language: 'en' | 'hi';
  checkinNumber: string;
  queueToken: string | null;
  patientId: string | null;
  patientName: string | null;
  encounterId: string | null;
  checkedInAt: string;
}

export interface PatientCandidate {
  id: string;
  fullName: string;
  ageYears: number | null;
  sex: Sex | null;
  maskedPhone: string;
  samePhone: boolean;
  /** Their latest answer to each question; null when never answered. */
  consents?: Partial<Record<AskedConsent, ConsentAnswer | null>>;
}

export interface ConfirmInput {
  /** Existing patient to link, or null to create one from what the visitor typed. */
  patientId: string | null;
  /** What the patient told reception. null: no answer, so nothing is saved. */
  consents: Record<AskedConsent, boolean | null>;
}

/** The visit made from a check-in. */
export interface ConfirmedCheckin {
  queueToken: string;
  encounterId: string;
}

export interface ClinicSlugSummary {
  slug: string;
  name: string;
}

export async function fetchQrInfo(): Promise<QrInfoResponse> {
  const res = await fetch('/api/d/qr-checkin/qr-info', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load QR self check-in info');
  return (await res.json()) as QrInfoResponse;
}

export async function fetchQrSubmissions(): Promise<QrSubmissionItem[]> {
  const res = await fetch('/api/d/qr-checkin/submissions', { credentials: 'include' });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      err.error === 'front_desk_only'
        ? 'front_desk_only'
        : 'Failed to load QR self check-in submissions',
    );
  }
  const body = (await res.json()) as { submissions?: QrSubmissionItem[] };
  return body.submissions ?? [];
}

export async function fetchClinicSlugSummary(): Promise<ClinicSlugSummary | null> {
  try {
    const res = await fetch('/api/settings', { credentials: 'include' });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      clinic?: { slug?: string; name?: string };
    };
    if (body.clinic?.slug) {
      return {
        slug: body.clinic.slug,
        name: body.clinic.name ?? 'Clinic',
      };
    }
    return null;
  } catch {
    return null;
  }
}

const submissionUrl = (id: string) => `/api/d/qr-checkin/submissions/${encodeURIComponent(id)}`;

export async function fetchCandidates(id: string, q: string): Promise<PatientCandidate[]> {
  const res = await fetch(`${submissionUrl(id)}/candidates`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q }),
  });
  if (!res.ok) throw new Error('Could not load matching patients');
  const body = (await res.json()) as { candidates?: PatientCandidate[] };
  return body.candidates ?? [];
}

export async function confirmSubmission(
  id: string,
  input: ConfirmInput,
): Promise<ConfirmedCheckin> {
  const res = await fetch(`${submissionUrl(id)}/confirm`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (res.status === 409) throw new Error('Someone else has already handled this check-in.');
  if (!res.ok) throw new Error('Could not add this check-in to the queue. Try again.');
  return (await res.json()) as ConfirmedCheckin;
}

export async function dismissSubmission(id: string): Promise<void> {
  const res = await fetch(`${submissionUrl(id)}/dismiss`, {
    method: 'POST',
    credentials: 'include',
  });
  if (res.status === 409) throw new Error('Someone else has already handled this check-in.');
  if (!res.ok) throw new Error('Could not remove this check-in. Try again.');
}
