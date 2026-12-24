// Drug master (T-039, Stitch b6).
import type { CdciBrand } from '@clinic-os/drug-import/cdci';
import type { SheetRow, SignedRow } from '@clinic-os/drug-import/review';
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
  /** false: no pharmacist has confirmed it, so an empty schedule does not mean "OTC". */
  schedule_confirmed: boolean;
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

// ───────────── Whole lists and the pharmacist's sheet (T-057) ─────────────

export interface AdminDrugList {
  id: string;
  /** before = what was there before the first list. */
  kind: 'cdci' | 'before';
  release: string;
  status: 'loading' | 'ready' | 'active' | 'previous' | 'retired';
  brand_count: number;
  left_out_count: number;
  uploaded_at: string;
  activated_at: string | null;
}

export interface AdminDrugListChange {
  kind: 'added' | 'changed' | 'removed';
  total: number;
  examples: { brand_name: string; before: string | null; after: string | null }[];
}

const LISTS = '/api/admin/system/drugs/lists';
/** The server takes at most this many brands in one call. */
const ROWS_PER_CALL = 5000;
const post = <T>(url: string, body: unknown = {}) =>
  requestJson<T>(url, { method: 'POST', body: JSON.stringify(body) });

export async function getDrugLists(): Promise<AdminDrugList[]> {
  return (await requestJson<{ lists: AdminDrugList[] }>(LISTS)).lists;
}

/** null: the list is no longer there, or can't go live. */
export async function getDrugListChanges(id: string): Promise<AdminDrugListChange[] | null> {
  const url = `${LISTS}/${id}/changes`;
  return (await requestJson<{ changes: AdminDrugListChange[] | null }>(url)).changes;
}

/** Sends the list in parts. Nothing changes for doctors until it is made live. */
export async function uploadDrugList(
  list: { release: string; brands: readonly CdciBrand[]; leftOut: number },
  onProgress: (sent: number) => void,
): Promise<string> {
  const { id } = await post<{ id: string }>(LISTS, {
    release: list.release,
    brand_count: list.brands.length,
    left_out_count: list.leftOut,
  });
  for (let i = 0; i < list.brands.length; i += ROWS_PER_CALL) {
    const rows = list.brands.slice(i, i + ROWS_PER_CALL);
    await post(`${LISTS}/${id}/rows`, { rows });
    onProgress(i + rows.length);
  }
  await post(`${LISTS}/${id}/ready`);
  return id;
}

export const activateDrugList = (id: string, liveNow: string | null) =>
  post(`${LISTS}/${id}/activate`, { expected_active: liveNow });

export const discardDrugList = (id: string) => requestJson(`${LISTS}/${id}`, { method: 'DELETE' });

export async function getReviewSheet(): Promise<SheetRow[]> {
  const url = '/api/admin/system/drugs/review-sheet';
  return (await requestJson<{ rows: SheetRow[] }>(url)).rows;
}

export async function saveSignedSheet(sheet: {
  pharmacist_name: string;
  pharmacist_reg_no: string;
  signed_on: string;
  rows: readonly SignedRow[];
}): Promise<number> {
  const url = '/api/admin/system/drugs/reviews';
  return (await post<{ signed: number }>(url, sheet)).signed;
}
