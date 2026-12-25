// Paid Google voice for one or two consenting clinics (T-095). Super Admin only.
import { requestJson } from './client';

export interface GoogleScribeSetting {
  enabled: boolean;
  monthly_limit_inr: number | null;
  agreement_in_use: boolean;
  consent_in_use: boolean;
  memory_copy_off: boolean;
}

export interface AdminGoogleScribe extends GoogleScribeSetting {
  /** The account's settings are complete on the server. */
  connected: boolean;
  model: string | null;
  /** On, but the server now uses another model than the one that was tested. */
  model_changed: boolean;
  test_passed: boolean;
  minutes_this_month: number;
  spent_inr_this_month: number;
}

const ofClinic = (clinicId: string) =>
  `/api/admin/clinics/${encodeURIComponent(clinicId)}/google-scribe`;

export function getGoogleScribe(
  clinicId: string,
): Promise<{ ok: true; google: AdminGoogleScribe }> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function saveGoogleScribe(
  clinicId: string,
  setting: GoogleScribeSetting,
): Promise<{ ok: true; google: AdminGoogleScribe }> {
  return requestJson(ofClinic(clinicId), { method: 'PUT', body: JSON.stringify(setting) });
}

/** Sends one made-up sentence to Google. */
export function checkGoogleScribe(): Promise<{
  ok: true;
  accepted: boolean;
  problem: string | null;
}> {
  return requestJson('/api/admin/google-scribe/check', { method: 'POST' });
}
