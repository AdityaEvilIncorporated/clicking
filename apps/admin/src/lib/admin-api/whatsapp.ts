// Each clinic's automatic WhatsApp messages (T-053, T-124). Super Admin only.
import { requestJson } from './client';

export interface AdminClinicWhatsApp {
  enabled: boolean;
  monthly_limit: number;
}

const ofClinic = (clinicId: string) =>
  `/api/admin/clinics/${encodeURIComponent(clinicId)}/whatsapp`;

export function getClinicWhatsApp(
  clinicId: string,
): Promise<{ ok: true; whatsapp: AdminClinicWhatsApp }> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function saveClinicWhatsApp(
  clinicId: string,
  whatsapp: AdminClinicWhatsApp,
): Promise<{ ok: true; whatsapp: AdminClinicWhatsApp }> {
  return requestJson(ofClinic(clinicId), { method: 'PUT', body: JSON.stringify(whatsapp) });
}

export type WhatsAppSetupStep = 'business' | 'storage' | 'webhook' | 'texts' | 'arrived';
export type WhatsAppBlocker = 'no_keys' | 'no_replies' | 'storage' | 'consent_text';
export type WhatsAppTestState = 'waiting' | 'sent' | 'delivered' | 'read' | 'failed';

export interface WhatsAppText {
  name: string;
  /** What {{1}}, {{2}} and {{3}} stand for. */
  blanks: ('clinic' | 'date' | 'time')[];
  button_url: string | null;
  text: Record<'en' | 'hi', { body: string; footer: string; button?: string }>;
}

/** How far the set-up at Meta is, and whether real messages are allowed (T-133). */
export interface AdminWhatsAppSetup {
  ok: true;
  real_data: boolean;
  connected: boolean;
  server_keys: boolean;
  real_messages: boolean;
  /** Why real messages can't be allowed yet. */
  blockers: WhatsAppBlocker[];
  setup: {
    webhook_url: string;
    /** The app secret and the verify token are saved, so replies and delivery reach Soma. */
    replies: boolean;
    test_number: boolean;
    business: boolean;
    storage: boolean;
    webhook: 'seen' | 'ticked' | null;
    texts: boolean;
    arrived: 'seen' | 'ticked' | null;
  };
  test: { state: WhatsAppTestState; reason: string | null; at: string } | null;
  texts: WhatsAppText[];
}

export function getWhatsAppSetup(): Promise<AdminWhatsAppSetup> {
  return requestJson('/api/admin/whatsapp', { method: 'GET' });
}

export function tickWhatsAppSetup(step: WhatsAppSetupStep, done: boolean): Promise<{ ok: true }> {
  return requestJson('/api/admin/whatsapp/setup', {
    method: 'PUT',
    body: JSON.stringify({ step, done }),
  });
}

export function sendWhatsAppTest(): Promise<{ ok: true }> {
  return requestJson('/api/admin/whatsapp/test', { method: 'POST' });
}

export function setWhatsAppLive(live: boolean): Promise<{ ok: true }> {
  return requestJson('/api/admin/whatsapp/live', {
    method: 'POST',
    body: JSON.stringify({ live, confirm: true }),
  });
}
