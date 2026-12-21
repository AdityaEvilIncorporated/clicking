export interface QrInfoResponse {
  ok: boolean;
  dock: string;
  clinicId: string;
  checkinPathTemplate: string;
  settings: {
    token_prefix: string;
    default_language: 'en' | 'hi';
    symptom_chips: string[];
  };
}

export interface QrSubmissionItem {
  id: string;
  encounterId: string;
  patientId: string;
  patientName: string;
  maskedPhone: string;
  symptomChip: string | null;
  consentWhatsapp: boolean;
  consentAmbient: boolean;
  language: 'en' | 'hi';
  tokenNumber: number;
  tokenLabel: string;
  checkedInAt: string;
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
  if (!res.ok) throw new Error('Failed to load QR self check-in submissions');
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
