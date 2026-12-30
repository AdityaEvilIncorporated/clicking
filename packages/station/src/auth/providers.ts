// OTP delivery behind provider interfaces (T-009). Worker-safe: Web Crypto only, no node:*.
// No provider ever logs a code, an email address or a phone number (AGENTS A1.3).

export type EmailOtpPurpose =
  'sign-in' | 'email-verification' | 'forget-password' | 'change-email' | (string & {});

export interface EmailOtpPayload {
  email: string;
  otp: string;
  type: EmailOtpPurpose;
}

/** A short email to a member of staff. Never a sign-in code or anything about a patient. */
export interface PlainEmail {
  to: string;
  subject: string;
  text: string;
  /** The same words with a layout. Everything that a person typed must be escaped in it. */
  html?: string;
}

/** Sends sign-in codes and staff invitations. Production transport: see integrations/email-adapters.ts. */
export interface EmailOtpProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendOtp(payload: EmailOtpPayload): Promise<void>;
  /** Resolves only when the provider accepted the email. */
  sendPlain(mail: PlainEmail): Promise<void>;
}

export interface WhatsAppOtpPayload {
  /** E.164, +91… */
  phone: string;
  otp: string;
}

/** Sends a sign-in code on WhatsApp. Real transport: Meta Cloud API after WABA verification (M3). */
export interface WhatsAppOtpProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendOtp(payload: WhatsAppOtpPayload): Promise<void>;
}

/** Thrown when a transport is not configured. The message is fixed and carries no PII. */
export class OtpProviderNotConfiguredError extends Error {
  override readonly name = 'OtpProviderNotConfiguredError';
  constructor(readonly channel: 'email' | 'whatsapp') {
    super(`${channel} OTP transport is not configured`);
  }
}

export interface CapturedOtp {
  channel: 'email' | 'whatsapp';
  otp: string;
  purpose: string;
}

/**
 * Local/test-only in-memory OTP inbox, so Vitest, the workerd test and Playwright can read the
 * code a sign-in produced. It never logs. Codes are consumed on read and expire after 5 minutes.
 * The API only creates one when AUTH_OTP_PROVIDER=test, which it refuses in production/preview.
 */
export class TestOtpInbox {
  private readonly entries = new Map<string, CapturedOtp & { at: number }>();
  /** Invitations "sent" by the test provider, oldest first. Only tests read them. */
  readonly mails: PlainEmail[] = [];

  private static key(channel: CapturedOtp['channel'], recipient: string): string {
    return `${channel}:${recipient.trim().toLowerCase()}`;
  }

  record(recipient: string, entry: CapturedOtp): void {
    this.entries.set(TestOtpInbox.key(entry.channel, recipient), { ...entry, at: Date.now() });
  }

  /** Returns and forgets the latest code for a recipient. */
  take(channel: CapturedOtp['channel'], recipient: string): CapturedOtp | undefined {
    const k = TestOtpInbox.key(channel, recipient);
    const e = this.entries.get(k);
    this.entries.delete(k);
    if (!e || Date.now() - e.at > 5 * 60_000) return undefined;
    return { channel: e.channel, otp: e.otp, purpose: e.purpose };
  }

  recordMail(mail: PlainEmail): void {
    this.mails.push(mail);
    if (this.mails.length > 50) this.mails.shift();
  }

  clear(): void {
    this.entries.clear();
    this.mails.length = 0;
  }
}

export class TestEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'test-inbox';
  constructor(private readonly inbox: TestOtpInbox) {}
  isConfigured(): boolean {
    return true;
  }
  async sendOtp(p: EmailOtpPayload): Promise<void> {
    this.inbox.record(p.email, { channel: 'email', otp: p.otp, purpose: p.type });
  }
  async sendPlain(mail: PlainEmail): Promise<void> {
    this.inbox.recordMail(mail);
  }
}

export class TestWhatsAppOtpProvider implements WhatsAppOtpProvider {
  readonly name = 'test-inbox';
  constructor(private readonly inbox: TestOtpInbox) {}
  isConfigured(): boolean {
    return true;
  }
  async sendOtp(p: WhatsAppOtpPayload): Promise<void> {
    this.inbox.record(p.phone, { channel: 'whatsapp', otp: p.otp, purpose: 'sign-in' });
  }
}

export class UnconfiguredEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'unconfigured';
  isConfigured(): boolean {
    return false;
  }
  async sendOtp(): Promise<void> {
    throw new OtpProviderNotConfiguredError('email');
  }
  async sendPlain(): Promise<void> {
    throw new OtpProviderNotConfiguredError('email');
  }
}

/** Until Meta WABA verification (M3): WhatsApp OTP is refused, sign in with email OTP. */
export class StubWhatsAppOtpProvider implements WhatsAppOtpProvider {
  readonly name = 'waba-stub';
  isConfigured(): boolean {
    return false;
  }
  async sendOtp(): Promise<void> {
    throw new OtpProviderNotConfiguredError('whatsapp');
  }
}

/** Uniform random numeric code from Web Crypto (rejection sampling, no modulo bias). */
export function generateNumericOtp(digits = 6): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 9) throw new RangeError('digits 4..9');
  const max = 10 ** digits;
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const v = buf[0] ?? 0;
    if (v < limit) return String(v % max).padStart(digits, '0');
  }
}

/** Normalises a 10-digit Indian mobile number (or E.164 input) to +91… E.164. */
export function normalizeIndianPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  if (/^\+[1-9][0-9]{7,14}$/.test(cleaned)) return cleaned;
  if (/^[6-9][0-9]{9}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^91[6-9][0-9]{9}$/.test(cleaned)) return `+${cleaned}`;
  return cleaned;
}
