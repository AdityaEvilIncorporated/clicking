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

/** Formats a queue token integer with clinic prefix (`A-18`). */
export function formatQueueToken(prefix: string, tokenNumber: number): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'A';
  return `${cleanPrefix}-${tokenNumber}`;
}

export const QrCheckinLookupInputSchema = z.strictObject({
  phone: z.string().trim().min(7).max(24),
});

export const QrCheckinSubmitInputSchema = z.strictObject({
  phone: z.string().trim().min(7).max(24),
  patientId: z.uuid().optional(),
  fullName: z.string().trim().min(1).max(120).optional(),
  ageYears: z.number().int().min(0).max(130).nullable().optional(),
  sex: z.enum(['male', 'female', 'other']).nullable().optional(),
  symptomChip: z.string().trim().max(80).nullable().optional(),
  consentWhatsapp: z.boolean().default(false),
  consentAmbient: z.boolean().default(false),
  language: z.enum(['en', 'hi']).default('en'),
});
