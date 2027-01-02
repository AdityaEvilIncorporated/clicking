import type { AgreementTextPart } from '@clinic-os/ui';
import type { InviteMail } from './clinic-api';

export interface AgreementDocumentDto {
  version: string;
  title: string;
  first: AgreementTextPart[];
  terms: AgreementTextPart[];
  statement: string;
  voice: string | null;
}

export interface OpenAgreementDto {
  request_id: string;
  must_agree_first: boolean;
  document: AgreementDocumentDto;
  sha256: string;
  clinic_address: string | null;
}

export interface AgreedAgreementDto {
  id: string;
  document: AgreementDocumentDto;
  sha256: string;
  email: string;
  full_name: string;
  clinic_address: string;
  voice_outside_india: boolean | null;
  agreed_at: string;
  copy_emailed_at: string | null;
}

export interface AgreementDto {
  open: OpenAgreementDto | null;
  agreed: AgreedAgreementDto | null;
  me: { full_name: string; email: string };
}

/** The words on the screen are not the newest ones any more. */
export class AgreementChangedError extends Error {}

async function call<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
  if (!res.ok) {
    const words = typeof body.error === 'string' ? body.error : fallback;
    throw body.code === 'AGREEMENT_CHANGED' ? new AgreementChangedError(words) : new Error(words);
  }
  return body as T;
}

export const fetchAgreement = () =>
  call<AgreementDto>('/api/agreement', { method: 'GET' }, 'The agreement did not load');

export const agree = (input: {
  request_id: string;
  sha256: string;
  full_name: string;
  clinic_address: string;
  agree: true;
  voice_outside_india: boolean | null;
}) =>
  call<{ agreed: AgreedAgreementDto; mail: InviteMail; pay_first?: boolean }>(
    '/api/agreement',
    { method: 'POST', body: JSON.stringify(input) },
    'Your agreement was not saved. Try again.',
  );

export const emailAgreementCopy = () =>
  call<{ mail: InviteMail }>(
    '/api/agreement/email',
    { method: 'POST', body: '{}' },
    'The copy was not sent. Try again.',
  );
