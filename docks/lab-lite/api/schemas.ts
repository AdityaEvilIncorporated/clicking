import type { Delivery } from '@clinic-os/station/messaging/delivery';
import { z } from 'zod';

/* Shared by the API and the UI: no server imports here. */

export const ORDER_STATUSES = [
  'ordered',
  'collected',
  'resulted',
  'shared',
  'reviewed',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_FULFILLMENTS = ['in_clinic', 'outside'] as const;
export type OrderFulfillment = (typeof ORDER_FULFILLMENTS)[number];

export const UuidParamSchema = z.uuid();

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const SaveTestInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  sample_type: z.string().trim().min(1).max(40),
  unit: optionalText(40),
  /** Plain text the clinic typed. Shown next to the value, never compared with it. */
  reference_range: optionalText(200),
  price_paise: z.number().int().min(0).max(50_000_000).default(0),
});
export type SaveTestInput = z.input<typeof SaveTestInputSchema>;

export const CreateOrderInputSchema = z
  .strictObject({
    encounter_id: z.uuid(),
    /** When the page knows the patient, it must match the visit's patient. */
    patient_id: z.uuid().optional(),
    test_ids: z.array(z.uuid()).max(30).default([]),
    /** Tests that are not on the clinic's list. */
    other_tests: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
    /** Optional: omitted defaults to `'in_clinic'` on the server. */
    fulfillment: z.enum(ORDER_FULFILLMENTS).optional(),
  })
  .refine((o) => o.test_ids.length + o.other_tests.length > 0, { message: 'pick a test' })
  .refine((o) => new Set(o.test_ids).size === o.test_ids.length, { message: 'repeated test' });
export type CreateOrderInput = z.input<typeof CreateOrderInputSchema>;

export const CancelOrderInputSchema = z.strictObject({
  reason: z.string().trim().min(1).max(240),
});

/** The `data` part of the results form. The optional report is the `file` part. */
export const SaveResultsInputSchema = z
  .strictObject({
    /** The version the person was looking at, so two people can't overwrite each other. */
    base_version: z.number().int().min(0),
    values: z
      .array(
        z.strictObject({
          item_id: z.uuid(),
          value: z.string().trim().min(1).max(500),
          abnormal: z.boolean().default(false),
        }),
      )
      .max(40),
    /** A correction keeps the current report file unless a new one is sent or this is false. */
    keep_file: z.boolean().default(false),
  })
  .refine((o) => new Set(o.values.map((v) => v.item_id)).size === o.values.length, {
    message: 'repeated item',
  });
export type SaveResultsInput = z.input<typeof SaveResultsInputSchema>;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export type ReportFileType = 'application/pdf' | 'image/png' | 'image/jpeg';
export const FILE_EXTENSION: Record<ReportFileType, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

const SIGNATURES: readonly [ReportFileType, readonly number[]][] = [
  ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]], // %PDF-
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
];

/**
 * The type from the file's own first bytes. The name and the browser's Content-Type are ignored.
 * Anything else (SVG, HTML, Office files) is null and refused.
 */
export function sniffReportType(bytes: Uint8Array): ReportFileType | null {
  for (const [type, signature] of SIGNATURES) {
    if (signature.every((b, i) => bytes[i] === b)) return type;
  }
  return null;
}

/** `by_hand`: staff want the wa.me link even when Soma could send the message itself. */
export const ShareInputSchema = z.strictObject({ by_hand: z.boolean().optional().default(false) });

/** Says only that a report is ready. Never a name, test or value (AGENTS A1.3). */
export const SHARE_MESSAGE =
  'Hello, a report is ready for you at the clinic. Please visit or call the clinic to collect it.';

export function buildShareUrl(phone: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(SHARE_MESSAGE)}`;
}

/** "120", "120.5" or "120.50" rupees to integer paise; null when it isn't an amount. */
export function rupeesToPaise(text: string): number | null {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return paise <= 50_000_000 ? paise : null;
}

export function formatPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

// ───────────── What the API returns ─────────────

export interface LabTest {
  id: string;
  name: string;
  sample_type: string;
  unit: string | null;
  reference_range: string | null;
  price_paise: number;
}

/** What the signed-in person may do. The API checks again on every call. */
export interface LabPermissions {
  order: boolean;
  edit_tests: boolean;
  record: boolean;
  cancel: boolean;
  share: boolean;
  see_results: boolean;
}

export interface LabOrderSummary {
  id: string;
  order_number: number;
  patient_id: string;
  patient_name: string;
  patient_age: number | null;
  patient_sex: string | null;
  encounter_id: string | null;
  fulfillment: OrderFulfillment;
  status: OrderStatus;
  test_names: string[];
  ordered_at: string;
}

/** One of today's visits, for ordering from the lab page. */
export interface LabVisit {
  encounter_id: string;
  token_number: number;
  patient_name: string;
}

export interface LabResultValue {
  item_id: string;
  value: string;
  abnormal: boolean;
}

export interface LabResultVersion {
  version: number;
  entered_at: string;
  values: LabResultValue[];
  file: { id: string; type: ReportFileType; size: number } | null;
}

export interface LabOrderItem {
  id: string;
  test_name: string;
  sample_type: string;
  unit: string | null;
  reference_range: string | null;
  price_paise: number;
}

export interface LabOrderDetail extends LabOrderSummary {
  result_version: number;
  shared_version: number | null;
  collected_at: string | null;
  reviewed_at: string | null;
  shared_at: string | null;
  cancel_reason: string | null;
  whatsapp_consent: boolean;
  /** The automatic message, if the patient was told that way. */
  delivery?: Delivery | null;
  items: LabOrderItem[];
  /** Newest first. Empty for someone who may not see results. */
  results: LabResultVersion[];
}
