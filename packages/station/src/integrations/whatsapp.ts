import { normalizeIndianPhone } from '../auth/providers';
import { CONSENT_NOTICES } from '@clinic-os/schemas';
import type { FetchLike } from './email-adapters';

/** One approved template with its blanks filled. The wording itself lives with Meta. */
export interface TemplateMessage {
  name: string;
  language: 'en' | 'hi';
  body: readonly string[];
  /** Fills the end of the button's address. */
  buttonSuffix?: string;
}

/**
 * What happened to one send. `reason` is a code, never Meta's own text (it can repeat the number).
 * `unknown` means Meta may have taken the message, so it must not be sent again.
 */
export type SendOutcome =
  { ok: true; messageId: string } | { ok: false; reason: string; retry: boolean };

type ConsentNotices = Record<'en' | 'hi', { whatsapp_rx: string }>;

/**
 * Meta may handle a message outside India for a short time, also with storage in India. Real
 * messages wait until the text that patients agree to says so, in both languages (T-133).
 */
export function noticeNamesOutsideIndia(notices: ConsentNotices = CONSENT_NOTICES): boolean {
  return (
    /WhatsApp may [^.]*outside India/i.test(notices.en.whatsapp_rx) &&
    /WhatsApp [^।]*भारत के बाहर [^।]*सकता है/.test(notices.hi.whatsapp_rx)
  );
}

export interface WhatsAppProvider {
  readonly id: string;
  readonly kind: 'wa_me' | 'meta_cloud' | 'fake';
  createShareLink(phone: string, text: string): string;
  /** Only providers that can send by themselves have it. Never throws. */
  sendTemplate?(phone: string, message: TemplateMessage, reference: string): Promise<SendOutcome>;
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

/** Accepts every message and sends nothing. For tests and for trying the screens. */
export function createFakeWhatsAppProvider(): WhatsAppProvider {
  return {
    id: 'fake',
    kind: 'fake',
    createShareLink: createWaMeProvider('91').createShareLink,
    sendTemplate: () => Promise.resolve({ ok: true, messageId: `fake.${crypto.randomUUID()}` }),
  };
}

/** Meta's error numbers in our own codes; the same numbers come back in the callback. */
const META_REASONS: Record<number, string> = {
  131026: 'not_on_whatsapp',
  131030: 'test_number_only',
  131050: 'opted_out',
  131042: 'payment_problem',
  131031: 'account_problem',
  368: 'account_problem',
  190: 'account_problem',
  10: 'account_problem',
  131048: 'account_problem',
  133010: 'account_problem',
  131049: 'held_by_whatsapp',
  130472: 'held_by_whatsapp',
};
const META_BUSY = new Set([4, 80007, 130429, 131056, 131057]);

export function metaErrorReason(code: unknown): string {
  if (typeof code !== 'number') return 'meta_error';
  if (META_BUSY.has(code)) return 'busy';
  if (code >= 132000 && code < 133000) return 'template_problem';
  return META_REASONS[code] ?? 'meta_error';
}

export interface MetaCloudWhatsAppOptions {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
  /** With test data, the only numbers that may get a message. Null = no such rule (real data). */
  allowedNumbers: readonly string[] | null;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export const DEFAULT_GRAPH_VERSION = 'v25.0';

/** Meta WhatsApp Cloud API transport (`graph.facebook.com`). Never logs phone numbers or tokens. */
export function createMetaCloudWhatsAppProvider(opts: MetaCloudWhatsAppOptions): WhatsAppProvider {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const version = opts.apiVersion?.trim() || DEFAULT_GRAPH_VERSION;
  const allowed =
    opts.allowedNumbers && new Set(opts.allowedNumbers.map((n) => digitsOnlyPhone(n)));
  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(opts.phoneNumberId)}/messages`;

  return {
    id: 'meta_cloud',
    kind: 'meta_cloud',
    createShareLink: createWaMeProvider('91').createShareLink,
    async sendTemplate(phone, message, reference): Promise<SendOutcome> {
      const to = digitsOnlyPhone(phone, '91');
      if (allowed && !allowed.has(to)) {
        return { ok: false, reason: 'test_number_only', retry: false };
      }
      const components: unknown[] = [
        { type: 'body', parameters: message.body.map((text) => ({ type: 'text', text })) },
      ];
      if (message.buttonSuffix !== undefined) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: message.buttonSuffix }],
        });
      }
      let res: Response;
      let body: { messages?: { id?: unknown }[]; error?: { code?: unknown } } | null;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${opts.accessToken}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to,
            type: 'template',
            template: { name: message.name, language: { code: message.language }, components },
            biz_opaque_callback_data: reference,
          }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
        });
        body = (await res.json()) as typeof body;
      } catch {
        // Timed out, cut off or not readable: Meta may have it.
        return { ok: false, reason: 'unknown', retry: false };
      }
      if (res.ok) {
        const id = body?.messages?.[0]?.id;
        return typeof id === 'string' && id
          ? { ok: true, messageId: id }
          : { ok: false, reason: 'unknown', retry: false };
      }
      const reason = metaErrorReason(body?.error?.code);
      if (res.status === 429 || reason === 'busy')
        return { ok: false, reason: 'busy', retry: true };
      if (res.status >= 500) return { ok: false, reason: 'unknown', retry: false };
      return { ok: false, reason, retry: false };
    },
  };
}
