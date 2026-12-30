// The agreement that a clinic's owner accepts in Soma (T-182).
import type { AgreementTextPart } from '@clinic-os/ui';
import { requestJson } from './client';

export interface AgreementDetails {
  owner_name: string;
  address: string;
  contact_number: string;
  email: string;
  courts: string;
  support_hours: string;
  gstin: string | null;
}

export interface AgreementTerms {
  price_fixed_months: number;
  medicine_details_signed: boolean;
}

export interface AgreementDocument {
  version: string;
  title: string;
  first: AgreementTextPart[];
  terms: AgreementTextPart[];
  statement: string;
  voice: string | null;
}

export interface AdminClinicAgreement {
  ok: true;
  /** AnAtom's own details, the same in every clinic's agreement. */
  details: AgreementDetails | null;
  missing: 'details' | 'price' | null;
  /** The clinic can't be used before its owner has agreed. */
  first: boolean;
  /** Its owner added it, and it is closed already. */
  to_open?: boolean;
  request: (AgreementTerms & { asked_at: string }) | null;
  preview: AgreementDocument | null;
  deal_changed: boolean;
  agreed: {
    id: string;
    text_version: string;
    document: AgreementDocument;
    sha256: string;
    email: string;
    full_name: string;
    clinic_address: string;
    voice_outside_india: boolean | null;
    ip_address: string | null;
    browser: string | null;
    agreed_at: string;
    copy_emailed_at: string | null;
  }[];
}

const ofClinic = (clinicId: string) =>
  `/api/admin/clinics/${encodeURIComponent(clinicId)}/agreement`;

/** With terms, the preview is what the owner would see if asked with them. */
export function getClinicAgreement(
  clinicId: string,
  terms: AgreementTerms | null,
): Promise<AdminClinicAgreement> {
  const query = terms
    ? `?${new URLSearchParams({
        price_fixed_months: String(terms.price_fixed_months),
        medicine_details_signed: String(terms.medicine_details_signed),
      }).toString()}`
    : '';
  return requestJson(`${ofClinic(clinicId)}${query}`, { method: 'GET' });
}

export function askClinicToAgree(clinicId: string, terms: AgreementTerms): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), { method: 'POST', body: JSON.stringify(terms) });
}

export function takeAgreementBack(clinicId: string): Promise<{ ok: true }> {
  return requestJson(ofClinic(clinicId), { method: 'DELETE' });
}

export function saveAgreementDetails(details: AgreementDetails): Promise<{ ok: true }> {
  return requestJson('/api/admin/agreement-details', {
    method: 'PUT',
    body: JSON.stringify(details),
  });
}
