import type {
  CreateOrderInput,
  LabOrderDetail,
  LabOrderSummary,
  LabPermissions,
  LabTest,
  LabVisit,
  SaveResultsInput,
  SaveTestInput,
} from '../api/schemas';

const BASE = '/api/d/lab-lite';

export class LabApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'LabApiError';
  }
}

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: isForm ? body : JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
  if (!res.ok || !data) throw new LabApiError(res.status, data?.error ?? `http_${res.status}`);
  return data;
}

export interface TestList {
  tests: LabTest[];
  settings: { sample_types: string[]; own_test_list_only: boolean; has_in_clinic_lab?: boolean };
  can: LabPermissions;
}
type OneOrder = { order: LabOrderDetail; can?: LabPermissions };

export const fetchTests = () => call<TestList>('/tests');
export const saveTest = (input: SaveTestInput, id?: string) =>
  call<{ id: string }>(id ? `/tests/${id}` : '/tests', id ? 'PUT' : 'POST', input);
export const removeTest = (id: string) => call<object>(`/tests/${id}`, 'DELETE');

export const fetchOrders = () =>
  call<{ orders: LabOrderSummary[]; can: LabPermissions }>('/orders');
export const fetchVisits = () => call<{ visits: LabVisit[] }>('/visits');
export const fetchPatientOrders = (patientId: string) =>
  call<{ orders: LabOrderSummary[]; can?: LabPermissions }>(`/patients/${patientId}/orders`);
export const fetchEncounterOrders = (encounterId: string) =>
  call<{ orders: LabOrderSummary[] }>(`/encounters/${encounterId}/orders`);
export const fetchOrder = (id: string) => call<OneOrder>(`/orders/${id}`);
export const createOrder = (input: CreateOrderInput) => call<OneOrder>('/orders', 'POST', input);
export const collectOrder = (id: string) => call<OneOrder>(`/orders/${id}/collect`, 'POST');
export const reviewOrder = (id: string) => call<OneOrder>(`/orders/${id}/review`, 'POST');
export const cancelOrder = (id: string, reason: string) =>
  call<OneOrder>(`/orders/${id}/cancel`, 'POST', { reason });
/** `wa_me_url` is null when Soma sends the message itself. */
export const shareOrder = (id: string, byHand = false) =>
  call<OneOrder & { wa_me_url: string | null }>(`/orders/${id}/share`, 'POST', {
    by_hand: byHand,
  });
export function saveResults(id: string, input: SaveResultsInput, file: File | null) {
  const form = new FormData();
  form.set('data', JSON.stringify(input));
  if (file) form.set('file', file);
  return call<OneOrder>(`/orders/${id}/results`, 'POST', form);
}
export const fileUrl = (orderId: string, fileId: string) =>
  `${BASE}/orders/${orderId}/files/${fileId}`;

const MESSAGES: Record<string, string> = {
  changed_meanwhile: 'Someone else changed this order. It has been reloaded.',
  wrong_status: 'Someone else changed this order. It has been reloaded.',
  whatsapp_consent_required: 'The patient has not agreed to WhatsApp messages.',
  whatsapp_opted_out: 'The patient asked for no more messages.',
  file_too_large: 'The file is larger than 5 MB.',
  file_type_not_allowed: 'Only PDF, PNG and JPEG files can be added.',
  storage_full: 'The clinic has no file space left.',
  storage_unavailable: 'Files cannot be saved right now. Try again later.',
  result_incomplete: 'Enter a value for every test, or add the report file.',
  test_name_exists: 'A test with this name is already on the list.',
  meter_exhausted: 'The monthly limit for lab orders has been reached.',
  role_not_allowed: 'Your role cannot do this.',
  outside_order_no_collect: 'Outside lab orders do not need sample collection.',
  only_outside_order_reviewable: 'Only outside lab orders can be marked done on paper.',
};
export function errorText(err: unknown, fallback: string): string {
  return (err instanceof LabApiError && MESSAGES[err.code]) || fallback;
}
