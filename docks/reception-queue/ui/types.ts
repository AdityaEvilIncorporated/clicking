import {
  createCapabilityRegistry,
  type CapabilityMap,
  type DockManifest,
} from '@clinic-os/dock-sdk';
import type { Allergy, Sex, Vitals } from '@clinic-os/schemas';
import type {} from '../manifest';

export type FeeStatus = 'upi' | 'cash' | 'due';
/** What can be chosen at check-in. `split` is part cash, part UPI. */
export type CheckInPayment = FeeStatus | 'split';

export interface PatientMatchDto {
  id: string;
  phone: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
  allergies: Allergy[];
  ambient_consent_granted: boolean | null;
  whatsapp_consent_granted: boolean | null;
  consent_language: 'en' | 'hi' | null;
}

export interface QueueItemDto {
  encounter_id: string;
  patient_id: string;
  doctor_id: string | null;
  token_number: number;
  status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
  queue_position: number | null;
  vitals: Vitals;
  created_at: string;
  patient_name: string;
  patient_age_years: number | null;
  patient_sex: Sex | null;
  patient_phone: string;
  allergies: Allergy[];
  fee_status: FeeStatus | null;
  fee_amount_paise: number | null;
  consent_ambient: boolean | null;
  consent_whatsapp: boolean | null;
  consent_language: 'en' | 'hi' | null;
}

export interface PrintTrayItemDto {
  prescription_id: string;
  encounter_id: string;
  patient_id: string;
  patient_name: string;
  patient_age_years: number | null;
  patient_sex: Sex | null;
  patient_phone: string;
  approved_at: string;
  medication_count: number;
  tray_status: 'ready' | 'printed';
  printed_at: string | null;
  whatsapp_sent_at: string | null;
  whatsapp_consent_granted: boolean | null;
  structured_rx: Record<string, unknown>;
}

export interface DoctorOptionDto {
  id: string;
  name: string;
}

export interface ReceptionStateDto {
  settings: {
    default_fee_inr: number;
    token_prefix: string;
    consent_notice_version: string;
    require_ambient_consent: boolean;
  };
  doctors: DoctorOptionDto[];
  in_cabin: QueueItemDto[];
  waiting: QueueItemDto[];
  print_tray: PrintTrayItemDto[];
  /** QR check-ins nobody has confirmed. null or missing: the clinic has no QR check-in. */
  qr_checkins_waiting?: number | null;
  /** The clinic's money dock can save one fee paid part in cash and part by UPI. */
  takes_split?: boolean;
  stats: {
    total_waiting: number;
    in_cabin_count: number;
    avg_wait_minutes: number;
  };
}

export const CONSENT_NOTICES: Record<
  'en' | 'hi',
  {
    ambientLabel: string;
    whatsappLabel: string;
    retentionNote: string;
  }
> = {
  en: {
    ambientLabel: 'Voice scribe consent (DPDP · audio deleted within 5 minutes)',
    whatsappLabel: 'Send approved prescription on WhatsApp',
    retentionNote: 'Consult recording stays disabled unless consent is granted.',
  },
  hi: {
    ambientLabel: 'आवाज़ रिकॉर्डिंग सहमति (DPDP · ऑडियो 5 मिनट में हटा दिया जाएगा)',
    whatsappLabel: 'स्वीकृत पर्चा WhatsApp पर भेजें',
    retentionNote: 'सहमति के बिना परामर्श ऑडियो रिकॉर्डिंग बंद रहेगी।',
  },
};

export function formatToken(tokenNumber: number, prefix = 'A'): string {
  return `${prefix}-${String(tokenNumber).padStart(2, '0')}`;
}

export function formatAgeSex(ageYears: number | null, sex: Sex | null): string {
  const agePart = ageYears === null ? '' : String(ageYears);
  const sexPart = sex === 'male' ? 'M' : sex === 'female' ? 'F' : sex === 'other' ? 'O' : '';
  return `${agePart}${sexPart}`;
}

/** Parses compact strings like `62M`, `58F`, `8 M`, `41`. */
export function parseAgeSex(raw: string): { age_years: number | null; sex: Sex | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { age_years: null, sex: null };
  const match = /^(\d{1,3})\s*([mMfFoO])?$/.exec(trimmed);
  if (!match) return { age_years: null, sex: null };
  const ageNum = Number(match[1]);
  const age_years = Number.isInteger(ageNum) && ageNum >= 0 && ageNum <= 130 ? ageNum : null;
  const code = match[2]?.toUpperCase();
  const sex: Sex | null =
    code === 'M' ? 'male' : code === 'F' ? 'female' : code === 'O' ? 'other' : null;
  return { age_years, sex };
}

/** Allergy names as shown in the form's one field. */
export const allergyNames = (allergies: readonly Allergy[]): string =>
  allergies.map((a) => a.substance).join(', ');

/**
 * Reads the allergy field back into a list. Only the names are sent: the server keeps the reaction
 * and severity on record. A known name with a comma in it stays one allergy.
 */
export function parseAllergies(text: string, known: readonly Allergy[]): Allergy[] {
  const split = (s: string) =>
    s
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  const words = split(text);
  const names = known
    .map((a) => ({ substance: a.substance, words: split(a.substance) }))
    .sort((a, b) => b.words.length - a.words.length);
  const found: Allergy[] = [];
  for (let i = 0; i < words.length;) {
    const name = names.find(
      (n) =>
        n.words.length > 0 &&
        n.words.every((word, j) => word.toLowerCase() === words[i + j]?.toLowerCase()),
    );
    found.push({ substance: name?.substance ?? words[i] ?? '', reaction: null, severity: null });
    i += name?.words.length ?? 1;
  }
  return found;
}

export function parseVitalsDraft(draft: {
  bp: string;
  temp: string;
  pulse: string;
  weight: string;
}): Vitals | undefined {
  const out: Vitals = {};
  const bpMatch = /^(\d{2,3})\s*\/\s*(\d{2,3})$/.exec(draft.bp.trim());
  if (bpMatch) {
    const sys = Number(bpMatch[1]);
    const dia = Number(bpMatch[2]);
    if (sys >= 40 && sys <= 300 && dia >= 20 && dia <= 200 && dia < sys) {
      out.bp_systolic = sys;
      out.bp_diastolic = dia;
    }
  }
  const tempNum = Number(draft.temp.replace(/[^\d.]/g, ''));
  if (draft.temp.trim() && tempNum >= 85 && tempNum <= 115) out.temperature_f = tempNum;
  const pulseNum = Number(draft.pulse.trim());
  if (draft.pulse.trim() && Number.isInteger(pulseNum) && pulseNum >= 20 && pulseNum <= 250) {
    out.pulse_bpm = pulseNum;
  }
  const weightNum = Number(draft.weight.trim());
  if (draft.weight.trim() && weightNum > 0 && weightNum <= 400) out.weight_kg = weightNum;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function formatWaitMinutes(createdAtIso: string, nowMs: number = Date.now()): number {
  const createdMs = Date.parse(createdAtIso);
  if (Number.isNaN(createdMs)) return 0;
  return Math.max(0, Math.round((nowMs - createdMs) / 60_000));
}

export type RecordPaymentCapability = CapabilityMap['payments.record'];

/**
 * Resolves `payments.record` through the Dock SDK capability registry.
 * Returns null when no enabled dock provides it (e.g. `fee-tally` is off), so the UI keeps
 * working cleanly with its built-in Cash/UPI/Due check-in toggle.
 */
export function resolvePaymentCapability(
  manifests: readonly DockManifest[],
  enabledDocks: ReadonlySet<string>,
  providerImpl?: RecordPaymentCapability,
): RecordPaymentCapability | null {
  const registry = createCapabilityRegistry(manifests);
  const providerId = registry.providerOf('payments.record');
  if (!providerId || !providerImpl) return null;
  registry.provide(providerId, 'payments.record', providerImpl);
  return registry.resolve('payments.record', enabledDocks);
}
