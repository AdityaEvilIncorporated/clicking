import type { ApprovableRx, Language, RxDraft, Sex, Vitals } from '@clinic-os/schemas';
import type { LetterheadAccent, LetterheadStyle } from './letterhead-theme';

export interface RxPdfClinicInfo {
  name: string;
  city?: string | null;
  state?: string | null;
  phone?: string | null;
  address?: string | null;
  /** PNG data URL of the clinic's logo. Printed on blank paper only. */
  logoDataUrl?: string | null;
}

export interface RxPdfDoctorInfo {
  name: string;
  qualifications?: string[];
  registrationNumber?: string | null;
  council?: string | null;
  specialty?: string | null;
  /** Optional base64 data URL or same-origin image URL fetched from GCS/storage. */
  signatureDataUrl?: string | null;
}

export interface RxPdfPatientInfo {
  fullName: string;
  patientCode?: string | null;
  phone?: string | null;
  ageYears?: number | null;
  sex?: Sex | null;
  weightKg?: number | null;
  vitals?: Vitals;
}

export interface RxPdfLetterhead {
  mode: 'blank' | 'preprinted';
  paper_size: 'A4' | 'A5';
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm?: number;
  opening_hours?: string;
  style?: LetterheadStyle;
  accent_color?: LetterheadAccent;
  show_emblem?: boolean;
  header_badge?: string;
  doctor_credentials?: string;
  email?: string;
  footer_note?: string;
  show_drug_count?: boolean;
  valid_days?: number | null;
}

export interface RxPdfInput {
  clinic: RxPdfClinicInfo;
  doctor: RxPdfDoctorInfo;
  patient: RxPdfPatientInfo;
  rx: RxDraft | ApprovableRx;
  language: Language;
  letterhead?: Partial<RxPdfLetterhead>;
  /** ISO timestamp (defaults to current time if omitted). */
  issuedAt?: string;
  rxVersion?: number;
  /** When true, prints subtle mm margin calibration guides for letterhead alignment tests. */
  calibrationTest?: boolean;
}

export interface ResolvedPdfMargins {
  paperSize: 'A4' | 'A5';
  mode: 'blank' | 'preprinted';
  showClinicHeader: boolean;
  topMm: number;
  bottomMm: number;
  leftMm: number;
  rightMm: number;
  paddingTopPt: number;
  paddingBottomPt: number;
  paddingLeftPt: number;
  paddingRightPt: number;
}
