// Support & Contact Enquiries inbox (T-161).
import { requestJson } from './client';

export type SupportKind = 'contact' | 'problem';
export type SupportStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
export type SupportCategory =
  | 'demo'
  | 'pricing'
  | 'general'
  | 'bug'
  | 'billing_print'
  | 'scribe'
  | 'appointments'
  | 'lab'
  | 'other';

export interface AdminSupportSubmission {
  id: string;
  kind: SupportKind;
  status: SupportStatus;
  clinic_id: string | null;
  user_id: string | null;
  reporter_role: string | null;
  reporter_name: string;
  reporter_email: string | null;
  contact_number: string | null;
  clinic_name: string | null;
  category: SupportCategory;
  page_path: string | null;
  subject: string;
  message: string;
  admin_note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminSupportCounts {
  open_total: number;
  open_contact: number;
  open_problem: number;
}

export interface AdminSupportListResponse {
  ok: true;
  items: AdminSupportSubmission[];
  counts: AdminSupportCounts;
}

export function listAdminSupport(params?: {
  kind?: 'all' | SupportKind;
  status?: 'all' | 'active' | SupportStatus;
}): Promise<AdminSupportListResponse> {
  const sp = new URLSearchParams();
  if (params?.kind) sp.set('kind', params.kind);
  if (params?.status) sp.set('status', params.status);
  const qs = sp.toString();
  return requestJson(`/api/admin/support${qs ? `?${qs}` : ''}`, { method: 'GET' });
}

export function updateAdminSupport(
  id: string,
  body: { status?: SupportStatus; admin_note?: string | null },
): Promise<{ ok: true; item: AdminSupportSubmission }> {
  return requestJson(`/api/admin/support/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}
