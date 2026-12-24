import { fetchClinicSlugSummary, fetchQrInfo } from './api-client';

export interface CheckinLink {
  url: string;
  clinicName: string;
  symptomChips: string[];
}

export type CheckinLinkState =
  { status: 'loading' } | { status: 'failed' } | ({ status: 'ready' } & CheckinLink);

/** The clinic's own check-in address, or null. There is deliberately no fallback clinic. */
export async function loadCheckinLink(): Promise<CheckinLink | null> {
  try {
    const [info, clinic] = await Promise.all([fetchQrInfo(), fetchClinicSlugSummary()]);
    if (!info.checkinBaseUrl || !clinic) return null;
    return {
      url: `${info.checkinBaseUrl}/${encodeURIComponent(clinic.slug)}`,
      clinicName: clinic.name,
      symptomChips: info.settings.symptom_chips,
    };
  } catch {
    return null;
  }
}
