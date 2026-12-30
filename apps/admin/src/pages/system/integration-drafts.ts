// Card titles and the editable draft behind each integration card.
import type { AdminIntegrationKind, AdminIntegrationsResponse } from '../../lib/admin-api';

export const KIND_META: Record<AdminIntegrationKind, { title: string; subtitle: string }> = {
  ai: {
    title: 'AI Scribe Pipeline',
    subtitle: 'Transcription & extraction model (Vertex Mumbai, Azure/Bedrock India, or AI Studio)',
  },
  storage: {
    title: 'Object Storage',
    subtitle: 'Doctor signatures, letterhead assets & Rx PDFs (GCS asia-south1 or Postgres)',
  },
  realtime: {
    title: 'Realtime SSE',
    subtitle: 'Live queue & sidebar sync (Durable Object, Upstash Mumbai, or Postgres polling)',
  },
  whatsapp: {
    title: 'WhatsApp Delivery',
    subtitle: 'Rx card sharing (pilot wa.me links or Meta Cloud API)',
  },
  email: {
    title: 'Email OTP',
    subtitle: 'Staff & Super Admin sign-in codes (ZeptoMail India, Brevo, or dev inbox)',
  },
  payments: {
    title: 'Payments',
    subtitle: 'How clinics pay AnAtom',
  },
};

export const KIND_ORDER: readonly AdminIntegrationKind[] = [
  'ai',
  'storage',
  'realtime',
  'whatsapp',
  'email',
  'payments',
];

export interface CardDraft {
  providerId: string;
  settings: Record<string, string>;
  secrets: Record<string, string>;
}

export function buildInitialDrafts(
  data: AdminIntegrationsResponse,
): Record<AdminIntegrationKind, CardDraft> {
  const out = {} as Record<AdminIntegrationKind, CardDraft>;
  for (const kind of KIND_ORDER) {
    const existing = data.configs.find((c) => c.kind === kind);
    const providers = data.catalog.filter((p) => p.kind === kind);
    const resolvedId = data.resolved[kind]?.provider_id;
    const initialProviderId =
      existing?.provider_id ??
      providers.find((p) => p.providerId === resolvedId)?.providerId ??
      providers[0]?.providerId ??
      '';
    const def = providers.find((p) => p.providerId === initialProviderId);
    const settings: Record<string, string> = {};
    if (def) {
      for (const f of def.fields) {
        if (f.secret) continue;
        const savedVal =
          existing?.provider_id === initialProviderId ? existing.settings[f.name] : undefined;
        settings[f.name] = typeof savedVal === 'string' ? savedVal : (f.defaultValue ?? '');
      }
    }
    out[kind] = { providerId: initialProviderId, settings, secrets: {} };
  }
  return out;
}
