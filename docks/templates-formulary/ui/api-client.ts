import type { RxDraft } from '@clinic-os/schemas';
import type {
  DrugSearchResult,
  FormularyItem,
  TemplateCreateInput,
  TemplateRecord,
  TemplateUpdateInput,
  UploadConfirmInput,
  UploadConfirmResponse,
  UploadDoctor,
  UploadPreviewResponse,
} from '../api/schemas';

const BASE = '/api/d/templates-formulary';

export interface ApplyTemplateResponse {
  ok: true;
  template_id: string;
  template_name: string;
  use_count: number;
  draft: RxDraft;
}

export class TemplatesApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly problems: readonly string[] = [],
  ) {
    super(code);
    this.name = 'TemplatesApiError';
  }
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const res = await fetcher(`${BASE}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
  if (!res.ok || !data) {
    throw new TemplatesApiError(res.status, data?.error ?? `http_${res.status}`);
  }
  return data;
}

export async function listTemplates(
  params: { tag?: string; q?: string } = {},
  fetcher?: typeof fetch,
): Promise<{ templates: TemplateRecord[]; count: number }> {
  const qs = new URLSearchParams();
  if (params.tag) qs.set('tag', params.tag);
  if (params.q) qs.set('q', params.q);
  const query = qs.toString();
  const data = await requestJson<{ ok: true; templates: TemplateRecord[]; count: number }>(
    `/templates${query ? `?${query}` : ''}`,
    undefined,
    fetcher,
  );
  return { templates: data.templates, count: data.count };
}

export async function createTemplate(
  input: TemplateCreateInput,
  fetcher?: typeof fetch,
): Promise<TemplateRecord> {
  const data = await requestJson<{ ok: true; template: TemplateRecord }>(
    '/templates',
    { method: 'POST', body: JSON.stringify(input) },
    fetcher,
  );
  return data.template;
}

export async function updateTemplate(
  id: string,
  input: TemplateUpdateInput,
  fetcher?: typeof fetch,
): Promise<TemplateRecord> {
  const data = await requestJson<{ ok: true; template: TemplateRecord }>(
    `/templates/${encodeURIComponent(id)}`,
    { method: 'PUT', body: JSON.stringify(input) },
    fetcher,
  );
  return data.template;
}

export async function cloneTemplate(id: string, fetcher?: typeof fetch): Promise<TemplateRecord> {
  const data = await requestJson<{ ok: true; template: TemplateRecord }>(
    `/templates/${encodeURIComponent(id)}/clone`,
    { method: 'POST' },
    fetcher,
  );
  return data.template;
}

export async function deleteTemplate(id: string, fetcher?: typeof fetch): Promise<string> {
  const data = await requestJson<{ ok: true; id: string }>(
    `/templates/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    fetcher,
  );
  return data.id;
}

export async function applyTemplate(
  id: string,
  fetcher?: typeof fetch,
): Promise<ApplyTemplateResponse> {
  return requestJson<ApplyTemplateResponse>(
    `/templates/${encodeURIComponent(id)}/apply`,
    { method: 'POST' },
    fetcher,
  );
}

export async function listFormulary(
  q = '',
  fetcher?: typeof fetch,
): Promise<{ items: FormularyItem[]; count: number }> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const data = await requestJson<{ ok: true; items: FormularyItem[]; count: number }>(
    `/formulary${qs}`,
    undefined,
    fetcher,
  );
  return { items: data.items, count: data.count };
}

export async function searchDrugs(q: string, fetcher?: typeof fetch): Promise<DrugSearchResult[]> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const data = await requestJson<{ ok: true; drugs: DrugSearchResult[] }>(
    `/formulary/search${qs}`,
    undefined,
    fetcher,
  );
  return data.drugs;
}

export async function addFormularyDrug(
  drugId: string,
  fetcher?: typeof fetch,
): Promise<FormularyItem> {
  const data = await requestJson<{ ok: true; item: FormularyItem }>(
    '/formulary',
    { method: 'POST', body: JSON.stringify({ drug_id: drugId }) },
    fetcher,
  );
  return data.item;
}

export async function removeFormularyDrug(drugId: string, fetcher?: typeof fetch): Promise<string> {
  const data = await requestJson<{ ok: true; drug_id: string }>(
    `/formulary/${encodeURIComponent(drugId)}`,
    { method: 'DELETE' },
    fetcher,
  );
  return data.drug_id;
}

export function sampleUploadUrl(format: 'csv' | 'xlsx'): string {
  return `${BASE}/formulary/upload/sample?format=${format}`;
}

export async function listUploadDoctors(fetcher?: typeof fetch): Promise<UploadDoctor[]> {
  const data = await requestJson<{ ok: true; doctors: UploadDoctor[] }>(
    '/formulary/upload/doctors',
    undefined,
    fetcher,
  );
  return data.doctors;
}

export async function previewMedicineUpload(
  file: File,
  fetcher: typeof fetch = fetch,
): Promise<UploadPreviewResponse> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetcher(`${BASE}/formulary/upload/preview`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: form,
  });
  const data = (await res.json().catch(() => null)) as
    ({ error?: string; problems?: string[] } & UploadPreviewResponse) | null;
  if (!res.ok || !data || !data.ok) {
    throw new TemplatesApiError(res.status, data?.error ?? `http_${res.status}`, data?.problems);
  }
  return data;
}

export async function confirmMedicineUpload(
  input: UploadConfirmInput,
  fetcher?: typeof fetch,
): Promise<UploadConfirmResponse> {
  return requestJson<UploadConfirmResponse>(
    '/formulary/upload/confirm',
    { method: 'POST', body: JSON.stringify(input) },
    fetcher,
  );
}
