// Drug master (T-039, Stitch b6).
import { requestJson } from './client';

export type AdminDrugScheduleFilter = 'all' | 'H' | 'H1' | 'X' | 'otc';

export interface AdminDrugItem {
  id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  manufacturer: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
  source: 'cdci' | 'snomed_ct_india' | 'brand_csv' | 'custom';
  aliases: string[];
}

export interface AdminDrugsResponse {
  ok: true;
  stats: {
    total_drugs: number;
    total_salts: number;
    total_aliases: number;
    schedule_counts: {
      H: number;
      H1: number;
      X: number;
      otc: number;
    };
  };
  items: AdminDrugItem[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export function getAdminSystemDrugs(params: {
  q?: string;
  schedule?: AdminDrugScheduleFilter;
  page?: number;
  pageSize?: number;
}): Promise<AdminDrugsResponse> {
  const sp = new URLSearchParams();
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.schedule && params.schedule !== 'all') sp.set('schedule', params.schedule);
  if (params.page) sp.set('page', String(params.page));
  if (params.pageSize) sp.set('pageSize', String(params.pageSize));
  const qs = sp.toString();
  return requestJson(`/api/admin/system/drugs${qs ? `?${qs}` : ''}`, { method: 'GET' });
}
