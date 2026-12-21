import type { EmailOtpPayload, EmailOtpProvider } from '../auth/providers';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Thrown when an email OTP API rejects delivery. Fixed message, zero PII (AGENTS A1.3). */
export class EmailDeliveryError extends Error {
  override readonly name = 'EmailDeliveryError';
  constructor(
    readonly provider: string,
    readonly status: number,
  ) {
    super(`${provider} OTP delivery failed (${status})`);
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
 * Zoho ZeptoMail India (`api.zeptomail.in/v1.1/email`) OTP transport.
 * Never logs email addresses or OTP codes.
 */
export class ZeptoMailEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'zeptomail';
  private readonly doFetch: FetchLike;
  private readonly endpoint: string;
  private readonly fromName: string;

  constructor(private readonly cfg: ZeptoMailConfig) {
    this.doFetch = cfg.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.endpoint = (cfg.apiEndpoint ?? 'https://api.zeptomail.in/v1.1/email').trim();
    this.fromName = (cfg.fromName ?? 'Clinic OS').trim() || 'Clinic OS';
  }

  isConfigured(): boolean {
    return this.cfg.apiKey.trim() !== '' && this.cfg.fromEmail.trim() !== '';
  }

  async sendOtp(payload: EmailOtpPayload): Promise<void> {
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
        to: [{ email_address: { address: payload.email } }],
        subject: 'Your Clinic OS sign-in code',
        textbody: `Your Clinic OS sign-in code is ${payload.otp}. It expires in 5 minutes.`,
      }),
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
 * Brevo transactional email OTP transport (`api.brevo.com/v3/smtp/email`).
 * Never logs email addresses or OTP codes.
 */
export class BrevoEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'brevo';
  private readonly doFetch: FetchLike;
  private readonly fromName: string;

  constructor(private readonly cfg: BrevoConfig) {
    this.doFetch = cfg.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.fromName = (cfg.fromName ?? 'Clinic OS').trim() || 'Clinic OS';
  }

  isConfigured(): boolean {
    return this.cfg.apiKey.trim() !== '' && this.cfg.fromEmail.trim() !== '';
  }

  async sendOtp(payload: EmailOtpPayload): Promise<void> {
    const res = await this.doFetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': this.cfg.apiKey,
      },
      body: JSON.stringify({
        sender: { email: this.cfg.fromEmail, name: this.fromName },
        to: [{ email: payload.email }],
        subject: 'Your Clinic OS sign-in code',
        textContent: `Your Clinic OS sign-in code is ${payload.otp}. It expires in 5 minutes.`,
      }),
    });
    await res.body?.cancel();
    if (!res.ok) {
      throw new EmailDeliveryError('brevo', res.status);
    }
  }
}
