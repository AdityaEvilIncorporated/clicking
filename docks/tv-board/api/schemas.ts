import { z } from 'zod';

export const DEVICE_CODE_RE = /^tv-[a-z0-9]{6,32}-[a-z0-9]{6,24}$/;
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const CreateDeviceInputSchema = z.strictObject({
  label: z.string().trim().min(1, 'Screen label is required').max(80),
  cabinLabel: z.string().trim().min(1).max(60).optional(),
  clinicName: z.string().trim().min(1).max(120).optional(),
  clinicSlug: z.string().trim().regex(SLUG_RE).max(80).nullable().optional(),
  doctorDisplay: z.string().trim().min(1).max(120).nullable().optional(),
  doctorId: z.uuid().nullable().optional(),
  showPatientName: z.boolean().optional(),
  showQrFooter: z.boolean().optional(),
});

export const UpdateDeviceInputSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(80).optional(),
    cabinLabel: z.string().trim().min(1).max(60).optional(),
    clinicName: z.string().trim().min(1).max(120).optional(),
    clinicSlug: z.string().trim().regex(SLUG_RE).max(80).nullable().optional(),
    doctorDisplay: z.string().trim().min(1).max(120).nullable().optional(),
    doctorId: z.uuid().nullable().optional(),
    showPatientName: z.boolean().optional(),
    showQrFooter: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: 'Provide at least one field to update',
  });

export function generateDeviceCode(clinicId: string): string {
  const clinicHex = clinicId.replace(/-/g, '').toLowerCase();
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let randHex = '';
  for (const b of bytes) {
    randHex += b.toString(16).padStart(2, '0');
  }
  return `tv-${clinicHex}-${randHex}`;
}

export function formatTvToken(prefix: string, tokenNumber: number): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'A';
  return `${cleanPrefix}-${String(tokenNumber).padStart(2, '0')}`;
}
