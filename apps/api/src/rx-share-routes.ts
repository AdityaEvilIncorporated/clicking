// Rx PDF share-token & public C2 PIN-gate API routes (T-024).
// - Authenticated clinic endpoints store the client-generated A4/A5 PDF under a non-PII storage
//   key (`clinics/<clinicId>/rx/<prescriptionId>/v<version>.pdf`), create an opaque share token
//   (only SHA-256 hash stored in DB), and return a strictly neutral `wa.me` share link (zero PHI).
// - Public C2 endpoints (`/api/public/rx/:token/*`) require zero clinic session, expose zero PHI
//   before PIN verification, enforce 30-day token expiry and 5-attempt / 15-min brute-force lock.
import { withClinic, type Db } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import {
  auditLogs,
  clinics,
  encounters,
  patients,
  prescriptions,
  rxShareTokens,
  type RxShareDoctorMeta,
} from '@clinic-os/db/schema';
import { FRONT_DESK_ONLY, maySendPrescription, type ClinicRead } from '@clinic-os/dock-sdk/server';
import { LanguageSchema, type RxApprover } from '@clinic-os/schemas';
import { AuthError, assertClinicRole } from '@clinic-os/station/auth';
import {
  DEFAULT_SNAPSHOT,
  type FetchLike,
  type IntegrationEnv,
  type WhatsAppProvider,
} from '@clinic-os/station/integrations';
import {
  addMessage,
  buildMessage,
  finishMessage,
  latestDeliveries,
  type Delivery,
} from '@clinic-os/station/messaging';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { IntegrationRouteVariables } from './admin/integrations-shared';
import { readApproverMember, resolveApprover, type ApproverResult } from './consult-routes';
import type { SettingsRouteVariables } from './settings-routes';

type Variables = SettingsRouteVariables & IntegrationRouteVariables;
type C = Context<{ Variables: Variables }>;

const CLINICAL_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;

export const MAX_PDF_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCK_MINUTES = 15;
export const DEFAULT_SHARE_EXPIRY_DAYS = 30;

const PBKDF2_ITERATIONS = 60_000;
const PBKDF2_PREFIX = 'pbkdf2_sha256';

const PinSchema = z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits');
const HttpUrlSchema = z.url().refine((u) => {
  const protocol = new URL(u).protocol;
  return protocol === 'http:' || protocol === 'https:';
}, 'Origin must use http or https');

const ShareJsonSchema = z.strictObject({
  pdfBase64: z.string().min(8, 'PDF data is required'),
  language: LanguageSchema.optional().default('en'),
  pin: PinSchema.optional(),
  expiresInDays: z.number().int().min(1).max(90).optional().default(DEFAULT_SHARE_EXPIRY_DAYS),
  publicOrigin: HttpUrlSchema.optional(),
  /** Also send the link by itself, when the clinic has that on (T-053). */
  send: z.boolean().optional().default(false),
});

const VerifyPinSchema = z.strictObject({
  pin: PinSchema,
});

const TOKEN_CLINIC_RE = /^([0-9a-f]{32})\.[A-Za-z0-9_-]{24,80}$/i;
const RAW_TOKEN_RE = /^[A-Za-z0-9._-]{24,128}$/;

class DbNotConfiguredError extends Error {}

function fail(
  c: C,
  status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503,
  code: string,
  error: string,
  extra?: Record<string, unknown>,
) {
  return c.json({ ok: false, code, error, ...extra }, status);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof AuthError) return fail(c, err.status, err.code, err.message);
  if (err instanceof z.ZodError) {
    const path = err.issues[0]?.path.join('.') ?? '';
    return fail(c, 400, 'VALIDATION_ERROR', path ? `Check the field: ${path}` : 'Invalid input');
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'FORBIDDEN', 'You do not have access to this clinic');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64Bytes(raw: string): Uint8Array<ArrayBuffer> | null {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
  try {
    const bin = atob(cleaned);
    const buf = new ArrayBuffer(bin.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(bytes.byteLength);
  const out = new Uint8Array(buf);
  out.set(bytes);
  return out;
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

/**
 * Generates an opaque, URL-safe, zero-PHI share token.
 * When `clinicId` is provided, prefixes the 32-hex clinic UUID so public C2 lookups can route to
 * BYO patient DBs as well as the shared patient DB. The entire token is SHA-256 hashed in DB.
 */
export function generateShareToken(clinicId?: string): string {
  const randomBytes = new Uint8Array(new ArrayBuffer(24));
  crypto.getRandomValues(randomBytes);
  const secret = toBase64Url(randomBytes);
  if (clinicId && /^[0-9a-f-]{36}$/i.test(clinicId)) {
    return `${clinicId.replaceAll('-', '').toLowerCase()}.${secret}`;
  }
  return secret;
}

/** Extracts the routing clinic UUID from a prefixed share token, or null if bare. */
export function extractClinicIdFromToken(token: string): string | null {
  const match = TOKEN_CLINIC_RE.exec(token);
  const hex = match?.[1]?.toLowerCase();
  if (!hex) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** SHA-256 lowercase hex digest of the opaque share token (stored in DB, never the raw token). */
export async function hashShareToken(token: string): Promise<string> {
  const encoded = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', toOwnedBytes(encoded));
  return toHex(new Uint8Array(digest));
}

/** Salted PBKDF2-SHA256 hash of a 4-digit PIN (Web Crypto; Worker + Node compatible). */
export async function hashPin(pin: string, saltHex?: string): Promise<string> {
  const salt = saltHex ? fromHex(saltHex) : null;
  let saltBytes: Uint8Array<ArrayBuffer>;
  if (salt && salt.byteLength >= 8) {
    saltBytes = salt;
  } else {
    saltBytes = new Uint8Array(new ArrayBuffer(16));
    crypto.getRandomValues(saltBytes);
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    toOwnedBytes(new TextEncoder().encode(pin)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${toHex(saltBytes)}$${toHex(new Uint8Array(derived))}`;
}

/** Constant-time PIN verification against a stored PBKDF2-SHA256 hash string. */
export async function verifyPin(pin: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) return false;
  const iterations = Number(parts[1]);
  const saltBytes = fromHex(parts[2] ?? '');
  const expectedBytes = fromHex(parts[3] ?? '');
  if (
    !Number.isInteger(iterations) ||
    iterations < 1_000 ||
    iterations > 500_000 ||
    !saltBytes ||
    !expectedBytes ||
    expectedBytes.byteLength === 0
  ) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    toOwnedBytes(new TextEncoder().encode(pin)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
      keyMaterial,
      expectedBytes.byteLength * 8,
    ),
  );
  if (derived.byteLength !== expectedBytes.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < derived.byteLength; i++) {
    diff |= (derived[i] ?? 0) ^ (expectedBytes[i] ?? 0);
  }
  return diff === 0;
}

/** Extracts the last 4 digits of a patient phone number for the default C2 PIN. */
export function deriveDefaultPinFromPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return null;
  return digits.slice(-4);
}

/**
 * Builds a `wa.me` deep link carrying a strictly neutral message + the opaque C2 share URL.
 * ZERO PHI: never includes patient name, diagnosis, medicines, or PIN (AGENTS A1.3).
 */
export function buildWhatsAppShareUrl(phone: string, shareUrl: string, clinicName: string): string {
  const digits = phone.replace(/\D/g, '');
  const cleanClinic = clinicName.replace(/[\r\n]+/g, ' ').trim() || 'your clinic';
  const message = `Your prescription from ${cleanClinic} is ready. View & download: ${shareUrl}`;
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

interface LookupShareRow {
  id: string;
  clinic_id: string;
  prescription_id: string;
  patient_id: string;
  pin_hash: string;
  pdf_storage_key: string;
  language: 'en' | 'hi';
  clinic_name: string;
  doctor_meta: RxShareDoctorMeta;
  failed_attempts: number;
  locked_until: string | Date | null;
  expires_at: string | Date;
  created_at: string | Date;
  last_accessed_at: string | Date | null;
  prescription_version: number;
  structured_rx: Record<string, unknown>;
  approved_at: string | Date | null;
  patient_full_name: string;
  patient_age_years: number | null;
  patient_sex: string | null;
}

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toEpochMs(value: string | Date | null | undefined): number {
  if (!value) return 0;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

async function resolvePublicPatientDb(
  c: C,
  token: string,
): Promise<{ db: Db; tokenHash: string } | null> {
  if (!RAW_TOKEN_RE.test(token)) return null;
  const dbs = needDbs(c);
  const clinicId = extractClinicIdFromToken(token);
  const tokenHash = await hashShareToken(token);
  if (clinicId) {
    try {
      const db = await dbs.clinicDb.getClinicDb(clinicId);
      return { db, tokenHash };
    } catch (err) {
      if (err instanceof ClinicDbError && err.code === 'clinic_not_found') {
        return null;
      }
      throw err;
    }
  }
  return { db: dbs.getDefaultPatientDb(), tokenHash };
}

async function lookupShareToken(db: Db, tokenHash: string): Promise<LookupShareRow | null> {
  const rows = await db.execute<Record<string, unknown>>(
    sql`SELECT * FROM app.lookup_rx_share_token(${tokenHash})`,
  );
  const r = rows[0];
  if (!r) return null;
  return r as unknown as LookupShareRow;
}

/**
 * Counts this try first, then checks the PIN, so simultaneous tries can't share one count. The try
 * is taken back only when the PIN is right.
 */
async function tryPin(
  db: Db,
  tokenHash: string,
  pin: string,
  pinHash: string,
): Promise<{ matched: boolean; failedAttempts: number; lockedUntil: string | null }> {
  const [r] = await db.execute<Record<string, unknown>>(
    sql`SELECT allowed, failed_attempts, locked_until
          FROM app.begin_rx_share_attempt(${tokenHash}, ${MAX_PIN_ATTEMPTS}, ${PIN_LOCK_MINUTES})`,
  );
  const matched = r?.allowed === true && (await verifyPin(pin, pinHash));
  if (matched) {
    await db.execute(sql`SELECT 1 FROM app.record_rx_share_attempt(${tokenHash}, ${true})`);
  }
  return {
    matched,
    failedAttempts: Number(r?.failed_attempts ?? MAX_PIN_ATTEMPTS),
    lockedUntil: toIso(r?.locked_until as string | Date | null | undefined),
  };
}

/** The details saved at approval; for older prescriptions, the approver's own current details. */
async function approverOf(
  dbs: ReturnType<typeof needDbs>,
  ctx: { userId: string; clinicId: string },
  rx: { approved_by: string | null; approver: RxApprover | null },
): Promise<ApproverResult> {
  if (rx.approver) return { ok: true, approver: rx.approver };
  const approverId = rx.approved_by ?? '';
  const member = await readApproverMember(dbs.control.db, ctx, approverId);
  return dbs.clinicDb.withClinic(ctx, (tx) =>
    resolveApprover(tx, ctx.clinicId, approverId, member),
  );
}

export interface RxShareRouteOptions {
  /** Override clock for deterministic expiry/lockout testing. */
  now?: () => number;
  /** The WhatsApp connection's environment. Without it nothing is sent by itself. */
  getEnv?: (c: C) => IntegrationEnv;
  fetch?: FetchLike;
}

export function registerRxShareRoutes<E extends { Variables: Variables }>(
  app: Hono<E>,
  opts: RxShareRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: Variables }>;
  const nowMs = opts.now ?? (() => Date.now());

  const senderOf = async (c: C): Promise<WhatsAppProvider['sendTemplate'] | null> => {
    const registry = c.get('integrationRegistry');
    if (!registry || !opts.getEnv) return null;
    try {
      const { provider } = await registry.resolveWhatsAppProvider(
        opts.getEnv(c),
        c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT,
        opts.fetch ? { fetch: opts.fetch } : {},
      );
      return provider.sendTemplate?.bind(provider) ?? null;
    } catch {
      return null;
    }
  };

  /**
   * Sends the link in this request, because the link exists nowhere else afterwards. The database
   * checks consent, STOP, the switch and the limit, and lets one version of a prescription go out
   * once. Whatever the answer, staff still get the link to send by hand.
   */
  const sendLink = async (
    c: C,
    ctx: { userId: string; clinicId: string },
    rx: { id: string; version: number; patient_id: string; patient_phone: string },
    language: 'en' | 'hi',
    token: string,
  ): Promise<Delivery | null> => {
    const dbs = needDbs(c);
    const send = await senderOf(c);
    if (!send) return { state: 'failed', reason: 'off' };
    const added = await dbs.clinicDb.withClinic(ctx, (tx) =>
      addMessage(tx, {
        kind: 'rx_ready',
        entityId: rx.id,
        patientId: rx.patient_id,
        language,
        key: `rx_ready:${rx.id}:v${rx.version}`,
      }),
    );
    if (added.outcome === 'ok' && added.messageId) {
      const { messageId } = added;
      const message = buildMessage({
        kind: 'rx_ready',
        language,
        clinicName: added.clinicName ?? '',
        linkToken: token,
      });
      const outcome = await send(rx.patient_phone, message, messageId);
      await dbs.clinicDb.withClinic(ctx, (tx) => finishMessage(tx, messageId, outcome));
    } else if (added.outcome !== 'already' && added.outcome !== 'unknown') {
      return { state: 'failed', reason: added.outcome };
    }
    return deliveryOf(c, ctx, rx.id);
  };

  const deliveryOf = async (
    c: C,
    ctx: { userId: string; clinicId: string },
    prescriptionId: string,
  ): Promise<Delivery | null> => {
    const found = await needDbs(c).clinicDb.withClinic(ctx, (tx) =>
      latestDeliveries(tx, 'rx_ready', [prescriptionId]),
    );
    const d = found.get(prescriptionId);
    return d ? { state: d.state, reason: d.reason } : null;
  };

  // ── 1. Authenticated clinic endpoint: upload PDF & mint PIN-gated share token ──
  r.post('/api/rx/:prescriptionId/share', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const prescriptionIdParsed = z.uuid().safeParse(c.req.param('prescriptionId'));
      if (!prescriptionIdParsed.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid prescription id');
      }
      const prescriptionId = prescriptionIdParsed.data;

      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }
      const dbs = needDbs(c);
      const inClinic: ClinicRead = (fn) => dbs.clinicDb.withClinic(ctx, fn);
      if (!(await maySendPrescription(ctx, prescriptionId, inClinic))) {
        return fail(c, 403, FRONT_DESK_ONLY, 'You can send your own patients’ prescriptions only');
      }

      // Web addresses end up in logs and browser history, so a PIN never travels in one.
      if (c.req.query('pin') !== undefined) {
        return fail(
          c,
          400,
          'PIN_IN_URL',
          'Never put the PIN in a web address; send it in the X-Rx-Pin header',
        );
      }

      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      let pdfBytes: Uint8Array<ArrayBuffer> | null = null;
      let language: 'en' | 'hi' = 'en';
      let explicitPin: string | undefined;
      let expiresInDays = DEFAULT_SHARE_EXPIRY_DAYS;
      let publicOrigin: string | undefined;
      let sendNow = false;

      if (contentType.includes('application/json')) {
        const raw: unknown = await c.req.json().catch(() => ({}));
        const parsed = ShareJsonSchema.parse(raw);
        pdfBytes = decodeBase64Bytes(parsed.pdfBase64);
        language = parsed.language;
        explicitPin = parsed.pin;
        expiresInDays = parsed.expiresInDays;
        publicOrigin = parsed.publicOrigin;
        sendNow = parsed.send;
      } else if (contentType.includes('multipart/form-data')) {
        const body = await c.req.parseBody();
        const file = body['file'];
        if (!(file instanceof File)) {
          return fail(c, 400, 'VALIDATION_ERROR', 'PDF file is required');
        }
        pdfBytes = toOwnedBytes(new Uint8Array(await file.arrayBuffer()));
        if (typeof body['language'] === 'string') {
          language = LanguageSchema.parse(body['language']);
        }
        if (typeof body['pin'] === 'string' && body['pin'].length > 0) {
          explicitPin = PinSchema.parse(body['pin']);
        }
        if (typeof body['expiresInDays'] === 'string' && body['expiresInDays'].length > 0) {
          expiresInDays = z.coerce.number().int().min(1).max(90).parse(body['expiresInDays']);
        }
        if (typeof body['publicOrigin'] === 'string' && body['publicOrigin'].length > 0) {
          publicOrigin = HttpUrlSchema.parse(body['publicOrigin']);
        }
      } else if (contentType.includes('application/pdf')) {
        pdfBytes = toOwnedBytes(new Uint8Array(await c.req.arrayBuffer()));
        const qLang = c.req.query('language');
        if (qLang) language = LanguageSchema.parse(qLang);
        const headerPin = c.req.header('x-rx-pin');
        if (headerPin) explicitPin = PinSchema.parse(headerPin);
        const qDays = c.req.query('expiresInDays');
        if (qDays) expiresInDays = z.coerce.number().int().min(1).max(90).parse(qDays);
      } else {
        return fail(
          c,
          400,
          'VALIDATION_ERROR',
          'Send application/json (pdfBase64), multipart/form-data (file), or application/pdf',
        );
      }

      if (!pdfBytes || pdfBytes.byteLength === 0) {
        return fail(c, 400, 'INVALID_PDF', 'PDF payload is empty or invalid base64');
      }
      if (pdfBytes.byteLength > MAX_PDF_BYTES) {
        return fail(c, 413, 'FILE_TOO_LARGE', 'Prescription PDF must be 2 MB or smaller');
      }
      if (!isPdfBytes(pdfBytes)) {
        return fail(c, 400, 'INVALID_PDF', 'Uploaded bytes are not a valid PDF document');
      }

      // Fetch prescription + patient under clinic RLS.
      const rx = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const rows = await tx
          .select({
            id: prescriptions.id,
            version: prescriptions.version,
            status: prescriptions.status,
            approved_by: prescriptions.approved_by,
            approver: prescriptions.approver,
            patient_id: patients.id,
            patient_phone: patients.phone,
          })
          .from(prescriptions)
          .innerJoin(encounters, eq(encounters.id, prescriptions.encounter_id))
          .innerJoin(patients, eq(patients.id, encounters.patient_id))
          .where(
            and(eq(prescriptions.id, prescriptionId), eq(prescriptions.clinic_id, ctx.clinicId)),
          )
          .limit(1);
        return rows[0] ?? null;
      });

      if (!rx) {
        return fail(c, 404, 'NOT_FOUND', 'Prescription not found');
      }
      if (rx.status !== 'approved') {
        return fail(
          c,
          400,
          'PRESCRIPTION_NOT_APPROVED',
          'Only approved prescriptions can be shared with patients',
        );
      }

      const resolvedApprover = await approverOf(dbs, ctx, rx);
      if (!resolvedApprover.ok) {
        return fail(c, 409, resolvedApprover.code, resolvedApprover.error);
      }
      const doctorMeta: RxShareDoctorMeta = resolvedApprover.approver;

      const controlMeta = await withClinic(dbs.control.db, ctx, async (tx) => {
        const [clinicRow] = await tx
          .select({ name: clinics.name })
          .from(clinics)
          .where(eq(clinics.id, ctx.clinicId))
          .limit(1);

        return {
          clinicName: clinicRow?.name ?? 'Clinic',
        };
      });

      const pin = explicitPin ?? deriveDefaultPinFromPhone(rx.patient_phone);
      if (!pin) {
        return fail(
          c,
          400,
          'PIN_REQUIRED',
          'Could not derive a 4-digit PIN from patient phone; supply a 4-digit pin',
        );
      }
      const pinHint = explicitPin
        ? '4-digit PIN issued by clinic'
        : 'Last 4 digits of registered phone';

      // Non-PII object key (AGENTS A1.3).
      const pdfStorageKey = `clinics/${ctx.clinicId}/rx/${rx.id}/v${rx.version}.pdf`;
      await storage.put(pdfStorageKey, pdfBytes, { contentType: 'application/pdf' });

      const token = generateShareToken(ctx.clinicId);
      const tokenHash = await hashShareToken(token);
      const pinHash = await hashPin(pin);
      const expiresAt = new Date(nowMs() + expiresInDays * 86_400_000).toISOString();

      await dbs.clinicDb.withClinic(ctx, async (tx) => {
        await tx.insert(rxShareTokens).values({
          clinic_id: ctx.clinicId,
          prescription_id: rx.id,
          patient_id: rx.patient_id,
          token_hash: tokenHash,
          pin_hash: pinHash,
          pdf_storage_key: pdfStorageKey,
          language,
          clinic_name: controlMeta.clinicName,
          doctor_meta: doctorMeta,
          expires_at: expiresAt,
          created_by: ctx.userId,
        });

        await tx.insert(auditLogs).values({
          clinic_id: ctx.clinicId,
          actor_user_id: ctx.userId,
          action: 'rx.shared',
          entity_type: 'prescription',
          entity_id: rx.id,
          metadata: {
            version: rx.version,
            language,
            storage_kind: storage.kind,
            expires_in_days: expiresInDays,
          },
        });
      });

      const sharePath = `/p/rx/${token}`;
      const baseOrigin = publicOrigin ?? new URL(c.req.url).origin;
      const shareUrl = `${baseOrigin.replace(/\/+$/, '')}${sharePath}`;
      const whatsappUrl = buildWhatsAppShareUrl(rx.patient_phone, shareUrl, controlMeta.clinicName);
      // A failure here must not take the link away: staff can still send it by hand.
      const delivery = sendNow
        ? await sendLink(c, ctx, rx, language, token).catch((): Delivery => ({
            state: 'failed',
            reason: 'unknown',
          }))
        : null;

      return c.json(
        {
          ok: true,
          token,
          sharePath,
          shareUrl,
          expiresAt,
          language,
          pinHint,
          pdfStorageKey,
          whatsappUrl,
          ...(sendNow ? { delivery } : {}),
        },
        201,
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 1b. Authenticated clinic endpoint: did the message arrive? ──
  r.get('/api/rx/:prescriptionId/delivery', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const id = z.uuid().safeParse(c.req.param('prescriptionId'));
      if (!id.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid prescription id');
      return c.json({ ok: true, delivery: await deliveryOf(c, ctx, id.data) }, 200, {
        'cache-control': 'private, no-store',
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 2. Authenticated clinic endpoint: download stored Rx PDF ──
  r.get('/api/rx/:prescriptionId/pdf', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const prescriptionIdParsed = z.uuid().safeParse(c.req.param('prescriptionId'));
      if (!prescriptionIdParsed.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid prescription id');
      }
      const prescriptionId = prescriptionIdParsed.data;
      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }
      const dbs = needDbs(c);

      const lookup = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [rx] = await tx
          .select({ id: prescriptions.id, version: prescriptions.version })
          .from(prescriptions)
          .where(
            and(eq(prescriptions.id, prescriptionId), eq(prescriptions.clinic_id, ctx.clinicId)),
          )
          .limit(1);
        if (!rx) return null;
        const [latestShare] = await tx
          .select({ pdf_storage_key: rxShareTokens.pdf_storage_key })
          .from(rxShareTokens)
          .where(
            and(
              eq(rxShareTokens.clinic_id, ctx.clinicId),
              eq(rxShareTokens.prescription_id, prescriptionId),
            ),
          )
          .orderBy(desc(rxShareTokens.created_at))
          .limit(1);
        return {
          version: rx.version,
          key:
            latestShare?.pdf_storage_key ??
            `clinics/${ctx.clinicId}/rx/${rx.id}/v${rx.version}.pdf`,
        };
      });

      if (!lookup) return fail(c, 404, 'NOT_FOUND', 'Prescription not found');
      const obj = await storage.get(lookup.key);
      if (!obj) return fail(c, 404, 'PDF_NOT_FOUND', 'Stored prescription PDF not found');

      return new Response(new Uint8Array(obj.body), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="prescription-v${lookup.version}.pdf"`,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 2b. Authenticated clinic endpoint: whose details to print on a reprint ──
  r.get('/api/rx/:prescriptionId/approver', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const id = z.uuid().safeParse(c.req.param('prescriptionId'));
      if (!id.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid prescription id');
      const dbs = needDbs(c);
      const rx = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const [row] = await tx
          .select({ approved_by: prescriptions.approved_by, approver: prescriptions.approver })
          .from(prescriptions)
          .where(
            and(
              eq(prescriptions.id, id.data),
              eq(prescriptions.clinic_id, ctx.clinicId),
              eq(prescriptions.status, 'approved'),
            ),
          )
          .limit(1);
        return row ?? null;
      });
      if (!rx) return fail(c, 404, 'NOT_FOUND', 'Prescription not found');
      const resolved = await approverOf(dbs, ctx, rx);
      if (!resolved.ok) return fail(c, 409, resolved.code, resolved.error);
      return c.json({ ok: true, approver: resolved.approver }, 200, {
        'cache-control': 'private, no-store',
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 3. Public C2 endpoint: non-PHI metadata before PIN entry ──
  r.get('/api/public/rx/:token/meta', async (c) => {
    try {
      const token = c.req.param('token');
      const resolved = await resolvePublicPatientDb(c, token);
      if (!resolved) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }
      const row = await lookupShareToken(resolved.db, resolved.tokenHash);
      if (!row) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }

      const now = nowMs();
      const expired = toEpochMs(row.expires_at) <= now;
      const lockedIso =
        row.locked_until && toEpochMs(row.locked_until) > now ? toIso(row.locked_until) : null;

      // ZERO PHI: never return patient name, phone, doctor diagnosis, or medicines here.
      return c.json(
        {
          ok: true,
          clinicName: row.clinic_name || 'Clinic',
          expired,
          lockedUntil: lockedIso,
          language: row.language,
        },
        200,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 4. Public C2 endpoint: verify 4-digit PIN and return Rx Card data ──
  r.post('/api/public/rx/:token/verify', async (c) => {
    try {
      const token = c.req.param('token');
      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = VerifyPinSchema.safeParse(raw);
      if (!parsed.success) {
        return fail(c, 400, 'INVALID_PIN_FORMAT', 'Enter a 4-digit PIN');
      }

      const resolved = await resolvePublicPatientDb(c, token);
      if (!resolved) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }
      const row = await lookupShareToken(resolved.db, resolved.tokenHash);
      if (!row) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }

      const now = nowMs();
      if (toEpochMs(row.expires_at) <= now) {
        return fail(c, 410, 'TOKEN_EXPIRED', 'This prescription link has expired');
      }
      if (row.locked_until && toEpochMs(row.locked_until) > now) {
        return fail(
          c,
          429,
          'PIN_LOCKED',
          'Too many incorrect PIN attempts. Please try again later.',
          { lockedUntil: toIso(row.locked_until), attemptsRemaining: 0 },
        );
      }

      const attempt = await tryPin(resolved.db, resolved.tokenHash, parsed.data.pin, row.pin_hash);
      if (!attempt.matched) {
        const { failedAttempts, lockedUntil } = attempt;
        if (lockedUntil && toEpochMs(lockedUntil) > now) {
          return fail(
            c,
            429,
            'PIN_LOCKED',
            'Too many incorrect PIN attempts. Locked for 15 minutes.',
            { lockedUntil, attemptsRemaining: 0 },
          );
        }
        return fail(c, 401, 'INVALID_PIN', 'Incorrect PIN', {
          attemptsRemaining: Math.max(0, MAX_PIN_ATTEMPTS - failedAttempts),
        });
      }

      return c.json(
        {
          ok: true,
          prescription: {
            id: row.prescription_id,
            version: row.prescription_version,
            approvedAt: toIso(row.approved_at),
            language: row.language,
            clinic: {
              name: row.clinic_name || 'Clinic',
            },
            doctor: {
              name: row.doctor_meta?.name ?? null,
              qualifications: Array.isArray(row.doctor_meta?.qualifications)
                ? row.doctor_meta.qualifications
                : [],
              registrationNumber: row.doctor_meta?.registration_number ?? null,
              council: row.doctor_meta?.council ?? null,
            },
            patient: {
              fullName: row.patient_full_name,
              ageYears: row.patient_age_years,
              sex: row.patient_sex,
            },
            rx: row.structured_rx,
          },
          pdfPath: `/api/public/rx/${encodeURIComponent(token)}/pdf`,
        },
        200,
        { 'cache-control': 'no-store' },
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ── 5. Public C2 endpoint: stream stored PDF after verifying X-Rx-Pin header ──
  r.get('/api/public/rx/:token/pdf', async (c) => {
    try {
      const token = c.req.param('token');
      const pinHeader = (c.req.header('x-rx-pin') ?? '').trim();
      const parsedPin = PinSchema.safeParse(pinHeader);
      if (!parsedPin.success) {
        return fail(c, 401, 'PIN_REQUIRED', 'Valid 4-digit X-Rx-Pin header is required');
      }

      const storage = c.get('storage');
      if (!storage) {
        return fail(c, 503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured');
      }

      const resolved = await resolvePublicPatientDb(c, token);
      if (!resolved) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }
      const row = await lookupShareToken(resolved.db, resolved.tokenHash);
      if (!row) {
        return fail(c, 404, 'TOKEN_NOT_FOUND', 'Prescription link not found');
      }

      const now = nowMs();
      if (toEpochMs(row.expires_at) <= now) {
        return fail(c, 410, 'TOKEN_EXPIRED', 'This prescription link has expired');
      }
      if (row.locked_until && toEpochMs(row.locked_until) > now) {
        return fail(
          c,
          429,
          'PIN_LOCKED',
          'Too many incorrect PIN attempts. Please try again later.',
          { lockedUntil: toIso(row.locked_until), attemptsRemaining: 0 },
        );
      }

      const attempt = await tryPin(resolved.db, resolved.tokenHash, parsedPin.data, row.pin_hash);
      if (!attempt.matched) {
        const { failedAttempts, lockedUntil } = attempt;
        if (lockedUntil && toEpochMs(lockedUntil) > now) {
          return fail(
            c,
            429,
            'PIN_LOCKED',
            'Too many incorrect PIN attempts. Locked for 15 minutes.',
            { lockedUntil, attemptsRemaining: 0 },
          );
        }
        return fail(c, 401, 'INVALID_PIN', 'Incorrect PIN', {
          attemptsRemaining: Math.max(0, MAX_PIN_ATTEMPTS - failedAttempts),
        });
      }

      const obj = await storage.get(row.pdf_storage_key);
      if (!obj) {
        return fail(c, 404, 'PDF_NOT_FOUND', 'Stored prescription PDF not found');
      }

      return new Response(new Uint8Array(obj.body), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="prescription-v${row.prescription_version}.pdf"`,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
