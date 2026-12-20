import { normalizeIndianPhone } from '../auth/providers';
import type { FetchLike } from './email-adapters';

export interface WhatsAppProvider {
  readonly id: string;
  readonly kind: 'wa_me' | 'meta_cloud';
  createShareLink(phone: string, text: string): string;
  sendText?(phone: string, text: string): Promise<{ messageId?: string }>;
}

export class WhatsAppError extends Error {
  override readonly name = 'WhatsAppError';
  constructor(
    readonly provider: string,
    readonly status: number,
  ) {
    super(`${provider} request failed (${status})`);
  }
}

function digitsOnlyPhone(raw: string, defaultCountryCode = '91'): string {
  const normalized = normalizeIndianPhone(raw);
  const digits = normalized.replace(/[^0-9]/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `${defaultCountryCode}${digits}`;
  }
  return digits;
}

/** Zero-account pilot week 1 WhatsApp deep-link builder (D-028). */
export function createWaMeProvider(defaultCountryCode = '91'): WhatsAppProvider {
  return {
    id: 'wa_me',
    kind: 'wa_me',
    createShareLink(phone: string, text: string): string {
      const digits = digitsOnlyPhone(phone, defaultCountryCode);
      const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
      return `${base}?text=${encodeURIComponent(text)}`;
    },
  };
}

export interface MetaCloudWhatsAppOptions {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
  fetch?: FetchLike;
}

/** Meta WhatsApp Cloud API transport (`graph.facebook.com`). Never logs phone numbers or tokens. */
export function createMetaCloudWhatsAppProvider(
  opts: MetaCloudWhatsAppOptions,
): WhatsAppProvider {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const version = (opts.apiVersion ?? 'v21.0').trim() || 'v21.0';
  const waMe = createWaMeProvider('91');

  return {
    id: 'meta_cloud',
    kind: 'meta_cloud',
    createShareLink: waMe.createShareLink,
    async sendText(phone: string, text: string): Promise<{ messageId?: string }> {
      const to = digitsOnlyPhone(phone, '91');
      const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(opts.phoneNumberId)}/messages`;
      const res = await doFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opts.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: text },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
      };
      if (!res.ok) {
        throw new WhatsAppError('meta_cloud', res.status);
      }
      const messageId = body.messages?.[0]?.id;
      return messageId ? { messageId } : {};
    },
  };
}
