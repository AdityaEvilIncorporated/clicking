import type { Language, Vitals } from '@clinic-os/schemas';
import { resolveSignatureImgSrc } from '../clinic-api';
import type { ConsultApproveResponseDto, ConsultWorkspaceDto } from '../consult-api';
import { blobToBase64 } from './browser';
import { fetchLogoDataUrl } from './logo';
import type { RxPdfInput } from './types';

export interface RxPdfSource {
  prescription: Pick<
    ConsultApproveResponseDto['prescription'],
    'version' | 'structured_rx' | 'approved_at' | 'approver'
  >;
  patient: ConsultWorkspaceDto['patient'];
  clinic: ConsultWorkspaceDto['clinic'];
  vitals: Vitals;
  language: Language;
  calibrationTest?: boolean;
}

async function fetchSignatureDataUrl(rawUrl: string | null | undefined): Promise<string | null> {
  const resolved = resolveSignatureImgSrc(rawUrl);
  if (!resolved || typeof fetch !== 'function') return null;
  if (resolved.startsWith('data:image/')) return resolved;
  try {
    const res = await fetch(resolved, { credentials: 'include' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? 'image/png';
    if (!contentType.startsWith('image/')) return null;
    const blob = await res.blob();
    const base64 = await blobToBase64(blob);
    return `data:${contentType.split(';')[0]};base64,${base64}`;
  } catch {
    return null;
  }
}

/** What goes on an approved prescription's PDF: stored, printed and shared from the same input. */
export async function rxPdfInput({
  prescription,
  patient,
  clinic,
  vitals,
  language,
  calibrationTest = false,
}: RxPdfSource): Promise<RxPdfInput> {
  // Printed details come from the prescription itself, never from whoever is signed in. The
  // signature and specialty are added only when the signed-in doctor is the approver.
  const { approver } = prescription;
  const ownProfile =
    clinic.doctor_profile?.registration_number === approver.registration_number &&
    clinic.doctor_profile.council === approver.council
      ? clinic.doctor_profile
      : null;
  const signatureDataUrl = await fetchSignatureDataUrl(ownProfile?.signature_url);
  const logoDataUrl =
    clinic.letterhead.mode === 'blank' ? await fetchLogoDataUrl(clinic.letterhead.logo_url) : null;
  return {
    clinic: {
      logoDataUrl,
      address: clinic.address ?? null,
      phone: clinic.phone ?? null,
      name: clinic.name,
      city: clinic.city,
      state: clinic.state,
    },
    doctor: {
      name: approver.name,
      qualifications: approver.qualifications,
      registrationNumber: approver.registration_number,
      council: approver.council,
      specialty: ownProfile?.specialty ?? null,
      signatureDataUrl,
    },
    patient: {
      fullName: patient.full_name,
      patientCode: patient.patient_code ?? null,
      phone: patient.phone ?? null,
      ageYears: patient.age_years,
      sex: patient.sex,
      weightKg: patient.weight_kg,
      vitals,
    },
    rx: prescription.structured_rx,
    language,
    letterhead: clinic.letterhead,
    ...(prescription.approved_at ? { issuedAt: prescription.approved_at } : {}),
    rxVersion: prescription.version,
    calibrationTest,
  };
}
