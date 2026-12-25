import type { AdminIntegrationsResponse, AdminWhatsAppSetup } from '../../lib/admin-api';

/** Meta's charge for one of our messages in India, before tax (T-053 report). */
const PAISE_PER_MESSAGE = 11.5;
export const MAX_LIMIT = 20_000;

export function monthlyCostWords(limit: number): string {
  const rupees = ((limit * PAISE_PER_MESSAGE) / 100).toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  });
  return `At this limit, a month’s messages may cost up to ₹${rupees} before tax (₹0.115 each). This is an estimate.`;
}

export interface WhatsAppReadiness {
  /** Something is set up that automatic messages can go through. */
  connected: boolean;
  /** What is still missing or worth knowing, one line each. */
  lines: string[];
}

export function readiness(
  data: AdminIntegrationsResponse,
  setup: AdminWhatsAppSetup | null,
): WhatsAppReadiness {
  const provider = data.resolved.whatsapp?.provider_id;
  const lines: string[] = [];
  if (data.data_mode === 'real') {
    if (setup?.real_messages) return { connected: true, lines };
    return {
      connected: false,
      lines: [
        setup?.connected
          ? 'Can’t be used yet: real messages are not allowed. A Super Admin allows them under AI and connections.'
          : 'Can’t be used yet: AnAtom’s WhatsApp account is not connected.',
      ],
    };
  }
  if (provider === 'fake') {
    lines.push('Practice sending is set up, so nothing reaches a phone.');
    return { connected: true, lines };
  }
  if (provider !== 'meta_cloud') {
    lines.push('Still missing: AnAtom’s Meta account is not connected.');
    return { connected: false, lines };
  }
  const saved = data.configs.find((c) => c.kind === 'whatsapp' && c.provider_id === 'meta_cloud');
  // A connection set on the server itself has no saved fields to look at.
  if (data.resolved.whatsapp?.source === 'config' && saved) {
    if (!saved.secret_hints.testNumbers) {
      lines.push('Still missing: no test numbers are listed, so no message can go.');
    }
    if (!saved.secret_hints.appSecret || !saved.secret_hints.webhookVerifyToken) {
      lines.push(
        'Still missing: the app secret and verify token, so “Delivered” and “Read” will not show.',
      );
    }
  }
  lines.push('Meta must approve the message texts. Soma can’t check that from here.');
  return { connected: true, lines };
}
