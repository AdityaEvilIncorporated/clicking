import type { AskedConsent } from '@clinic-os/schemas';
import { z } from 'zod';

/**
 * Normalizes a 10-digit Indian mobile number or E.164 phone string into `+<digits>`,
 * returning `null` if invalid.
 */
export function normalizeIndianPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return `+${digits}`;
  }
  if (trimmed.startsWith('+') && /^\+[1-9][0-9]{7,14}$/.test(`+${digits}`)) {
    return `+${digits}`;
  }
  return null;
}

/** Masks an E.164 phone number down to its last 4 digits for clinic overview tables. */
export function maskPhoneLast4(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '••••';
  return `••••••${digits.slice(-4)}`;
}

/** Formats a queue token as the front desk's list does: clinic prefix, two digits (`A-04`). */
export function formatQueueToken(prefix: string, tokenNumber: number): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'A';
  return `${cleanPrefix}-${String(tokenNumber).padStart(2, '0')}`;
}

/** Check-in numbers shown to visitors (`Q-7`) are a separate series from queue tokens (`A-18`). */
export const CHECKIN_NUMBER_PREFIX = 'Q';

/**
 * Reception's decision on an unverified check-in. `patientId` matches an existing patient; null
 * creates a new one from what the visitor typed. `consents` holds what the patient told reception:
 * true is only accepted for a box they ticked on the phone, false is a no said out loud, and null is
 * no answer, which writes nothing (T-093).
 */
export const ConfirmSubmissionInputSchema = z.strictObject({
  patientId: z.uuid().nullable(),
  consents: z.strictObject({
    whatsapp_rx: z.boolean().nullable(),
    ambient_recording: z.boolean().nullable(),
  } satisfies Record<AskedConsent, z.ZodType>),
});

/** Name search for matching a visitor to a patient. Empty means same-phone matches only. */
export const CandidateSearchSchema = z.strictObject({ q: z.string().max(200).default('') });
