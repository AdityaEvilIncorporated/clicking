import { randomInt, randomUUID } from 'node:crypto';

export type EmailOtpPurpose =
  | 'sign-in'
  | 'email-verification'
  | 'forget-password'
  | 'change-email';

export interface EmailOtpPayload {
  email: string;
  otp: string;
  type: EmailOtpPurpose;
}

export interface EmailOtpProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendOtp(payload: EmailOtpPayload): Promise<void>;
}

export interface WhatsAppOtpPayload {
  phone: string;
  otp: string;
  clinicName?: string;
}

export interface WhatsAppOtpResult {
  providerMessageId: string;
  status: 'sent' | 'stubbed';
}

export interface WhatsAppOtpProvider {
  readonly name: string;
  isConfigured(): boolean;
  sendOtp(payload: WhatsAppOtpPayload): Promise<WhatsAppOtpResult>;
}

export interface CapturedOtpEntry {
  channel: 'email' | 'whatsapp';
  recipient: string;
  otp: string;
  purpose: string;
  createdAt: string;
}

/**
 * Local/test-only in-memory OTP store. Never enabled in production and never logs PII to console
 * (AGENTS.md A1.3). Allows Playwright E2E and Vitest suites to verify OTP codes deterministically.
 */
export class InMemoryTestOtpInbox {
  private readonly entries = new Map<string, CapturedOtpEntry>();

  private key(channel: 'email' | 'whatsapp', recipient: string): string {
    return `${channel}:${recipient.trim().toLowerCase()}`;
  }

  record(entry: Omit<CapturedOtpEntry, 'createdAt'>): void {
    this.entries.set(this.key(entry.channel, entry.recipient), {
      ...entry,
      createdAt: new Date().toISOString(),
    });
  }

  peek(channel: 'email' | 'whatsapp', recipient: string): CapturedOtpEntry | undefined {
    return this.entries.get(this.key(channel, recipient));
  }

  clear(): void {
    this.entries.clear();
  }
}

export function generateNumericOtp(digits = 6): string {
  const max = 10 ** digits;
  return String(randomInt(0, max)).padStart(digits, '0');
}

export class TestEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'test-email-inbox';

  constructor(private readonly inbox: InMemoryTestOtpInbox) {}

  isConfigured(): boolean {
    return true;
  }

  async sendOtp(payload: EmailOtpPayload): Promise<void> {
    this.inbox.record({
      channel: 'email',
      recipient: payload.email,
      otp: payload.otp,
      purpose: payload.type,
    });
  }
}

export class UnconfiguredEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'unconfigured-email';

  isConfigured(): boolean {
    return false;
  }

  async sendOtp(): Promise<void> {
    throw new Error('Email OTP transport is not configured');
  }
}

/**
 * Stubbed WhatsApp OTP provider until Meta WABA verification is completed (M3).
 * Optionally records OTPs into InMemoryTestOtpInbox in local/test runs.
 */
export class StubWhatsAppOtpProvider implements WhatsAppOtpProvider {
  readonly name = 'waba-stub';

  constructor(private readonly inbox?: InMemoryTestOtpInbox) {}

  isConfigured(): boolean {
    return false;
  }

  async sendOtp(payload: WhatsAppOtpPayload): Promise<WhatsAppOtpResult> {
    if (this.inbox) {
      this.inbox.record({
        channel: 'whatsapp',
        recipient: payload.phone,
        otp: payload.otp,
        purpose: 'sign-in',
      });
    }
    return {
      providerMessageId: `stub-${randomUUID()}`,
      status: 'stubbed',
    };
  }
}
