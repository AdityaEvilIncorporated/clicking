import type { EmailOtpPayload, EmailOtpProvider, PlainEmail } from '../auth/providers';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** A provider that does not answer must not keep the person's screen waiting. */
const SEND_TIMEOUT_MS = 10_000;

/** Thrown when an email API rejects delivery. Fixed message, zero PII (AGENTS A1.3). */
export class EmailDeliveryError extends Error {
  override readonly name = 'EmailDeliveryError';
  constructor(
    readonly provider: string,
    readonly status: number,
  ) {
    super(`${provider} email delivery failed (${status})`);
  }
}

export interface ZeptoMailConfig {
  apiKey: string;
  fromEmail: string;
  fromName?: string;
  apiEndpoint?: string;
  fetch?: FetchLike;
}

/**
 * Zoho ZeptoMail India (`api.zeptomail.in/v1.1/email`): sign-in codes and staff invitations.
 * Never logs email addresses, codes or the text of an email.
 */
export class ZeptoMailEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'zeptomail';
  private readonly doFetch: FetchLike;
  private readonly endpoint: string;
  private readonly fromName: string;

  constructor(private readonly cfg: ZeptoMailConfig) {
    this.doFetch = cfg.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.endpoint = (cfg.apiEndpoint ?? 'https://api.zeptomail.in/v1.1/email').trim();
    this.fromName = (cfg.fromName ?? 'Soma').trim() || 'Soma';
  }

  isConfigured(): boolean {
    return this.cfg.apiKey.trim() !== '' && this.cfg.fromEmail.trim() !== '';
  }

  sendOtp(payload: EmailOtpPayload): Promise<void> {
    return this.sendPlain({
      to: payload.email,
      subject: `${payload.otp} is your Soma sign-in code`,
      text: `Your Soma sign-in code is ${payload.otp}. It expires in 5 minutes.`,
    });
  }

  async sendPlain(mail: PlainEmail): Promise<void> {
    const authHeader = this.cfg.apiKey.startsWith('Zoho-enczapikey')
      ? this.cfg.apiKey
      : `Zoho-enczapikey ${this.cfg.apiKey}`;
    const res = await this.doFetch(this.endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: authHeader,
      },
      body: JSON.stringify({
        from: { address: this.cfg.fromEmail, name: this.fromName },
        to: [{ email_address: { address: mail.to } }],
        subject: mail.subject,
        textbody: mail.text,
        ...(mail.html ? { htmlbody: mail.html } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) {
      throw new EmailDeliveryError('zeptomail', res.status);
    }
  }
}

export interface BrevoConfig {
  apiKey: string;
  fromEmail: string;
  fromName?: string;
  fetch?: FetchLike;
}

/**
 * Brevo transactional email (`api.brevo.com/v3/smtp/email`): sign-in codes and staff invitations.
 * Never logs email addresses, codes or the text of an email.
 */
export class BrevoEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'brevo';
  private readonly doFetch: FetchLike;
  private readonly fromName: string;

  constructor(private readonly cfg: BrevoConfig) {
    this.doFetch = cfg.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.fromName = (cfg.fromName ?? 'Soma').trim() || 'Soma';
  }

  isConfigured(): boolean {
    return this.cfg.apiKey.trim() !== '' && this.cfg.fromEmail.trim() !== '';
  }

  sendOtp(payload: EmailOtpPayload): Promise<void> {
    return this.sendPlain({
      to: payload.email,
      subject: `${payload.otp} is your Soma sign-in code`,
      text: `Your Soma sign-in code is ${payload.otp}. It expires in 5 minutes.`,
    });
  }

  async sendPlain(mail: PlainEmail): Promise<void> {
    const res = await this.doFetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': this.cfg.apiKey,
      },
      body: JSON.stringify({
        sender: { email: this.cfg.fromEmail, name: this.fromName },
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
        ...(mail.html ? { htmlContent: mail.html } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) {
      throw new EmailDeliveryError('brevo', res.status);
    }
  }
}
