// Browser client for the consult routes (T-022). Same-origin cookies; errors carry no Rx content.
import type { SafetyAlert } from '@clinic-os/safety';
import type { Allergy, RxDraft, Sex } from '@clinic-os/schemas';
import type { ApprovalBlocker, OverrideReason, ScribeDraft } from '@clinic-os/scribe';

export interface ConsultQueueItem {
  encounter_id: string;
  token_number: number;
  status: 'waiting' | 'in_consult';
  created_at: string;
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
}

export interface ConsultView {
  encounter: {
    id: string;
    token_number: number;
    status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
    vitals: Record<string, string | number>;
    created_at: string;
  };
  patient: {
    id: string;
    full_name: string;
    age_years: number | null;
    sex: Sex | null;
    weight_kg: number | null;
    allergies: Allergy[];
  };
  prescription: {
    id: string;
    version: number;
    status: 'draft' | 'approved';
    structured_rx: RxDraft;
    approved_at: string | null;
  } | null;
  ai_draft: ScribeDraft | null;
  clinic: { name: string | null };
  doctor: {
    full_name: string | null;
    qualifications: string[];
    registration_number: string | null;
    council: string | null;
    specialty: string | null;
  };
  scribe: { mode: 'ambient' | 'dictation_or_manual' };
}

export interface DrugOption {
  drug_id: string;
  brand: string;
  generic_salt: string;
  strength: string | null;
  form: string | null;
  score: number;
  band: 'GREEN' | 'AMBER' | 'RED';
}

export interface RxPayload {
  rx: RxDraft;
  drug_ids: (string | null)[];
  overrides: Record<string, OverrideReason>;
}

export class ConsultApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ConsultApiError';
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    ...(init.body ? { headers: { 'content-type': 'application/json' } } : {}),
  });
  const text = await res.text();
  const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!res.ok || body.ok !== true) {
    throw new ConsultApiError(
      res.status,
      typeof body.code === 'string' ? body.code : 'ERROR',
      typeof body.error === 'string' ? body.error : 'Something went wrong',
      body,
    );
  }
  return body as T;
}

const enc = encodeURIComponent;

export const consultApi = {
  queue: () => call<{ queue: ConsultQueueItem[] }>('/api/consult/queue').then((b) => b.queue),
  view: (id: string) => call<ConsultView & { ok: true }>(`/api/consult/${enc(id)}`),
  start: (id: string) =>
    call<{ status: string }>(`/api/consult/${enc(id)}/start`, { method: 'POST', body: '{}' }),
  drugs: (q: string) =>
    call<{ drugs: DrugOption[] }>(`/api/consult/drugs?q=${enc(q)}`).then((b) => b.drugs),
  check: (id: string, payload: RxPayload) =>
    call<{ alerts: SafetyAlert[]; blockers: ApprovalBlocker[] }>(`/api/consult/${enc(id)}/check`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveDraft: (id: string, payload: RxPayload) =>
    call<{ prescription: { id: string; version: number } }>(`/api/consult/${enc(id)}/draft`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  approve: (id: string, payload: RxPayload) =>
    call<{ prescription: { id: string; version: number; approved_at: string } }>(
      `/api/consult/${enc(id)}/approve`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
};
