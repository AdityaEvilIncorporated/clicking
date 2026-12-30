import { AS_OF_HEADER } from '@clinic-os/offline';
import type { SafetyAlert, Schedule } from '@clinic-os/safety';
import type {
  Allergy,
  ApprovableRx,
  DoctorProfile,
  Duration,
  EditDiff,
  MissingRxField,
  RxApprover,
  RxDraft,
  RxSafetyOverride,
  Sex,
  Vitals,
} from '@clinic-os/schemas';
import type { ScribeDraft } from '@clinic-os/scribe';

import { refreshDay } from './offline';

export interface ConsultDoctorOptionDto {
  id: string;
  name: string;
  specialty: string | null;
  cabin: string | null;
}

export interface ConsultQueueItemDto {
  encounter_id: string;
  token_number: number;
  status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
  queue_position: number | null;
  created_at: string;
  doctor_id?: string | null;
  doctor_name?: string | null;
  doctor_cabin?: string | null;
  /** In another doctor's cabin or queue. */
  with_another_doctor?: boolean;
  patient: {
    id: string;
    patient_code?: string;
    full_name: string;
    age_years: number | null;
    sex: Sex | null;
    allergies: Allergy[];
  };
}

export interface DrugSearchMatchDto {
  drug_id: string;
  brand_name: string;
  /** Null: the clinic's own medicine, added without its salt. */
  generic_salt: string | null;
  strength: string | null;
  dosage_form: string | null;
  schedule: Schedule;
  score: number;
  band: 'GREEN' | 'AMBER' | 'RED';
  ingredients: { salt: string; strength_mg: number | null }[];
  drug_classes: string[];
}

export interface ConsultLetterheadDto {
  mode: 'blank' | 'preprinted';
  paper_size: 'A4' | 'A5';
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm?: number;
  opening_hours?: string;
  style?: 'classic' | 'hospital' | 'minimal';
  accent_color?: 'navy' | 'teal' | 'slate' | 'maroon';
  show_emblem?: boolean;
  header_badge?: string;
  doctor_credentials?: string;
  email?: string;
  footer_note?: string;
  show_drug_count?: boolean;
  valid_days?: number | null;
  logo_url?: string | null;
}

export interface ConsultHistoryItemDto {
  id: string;
  encounter_id: string;
  version: number;
  structured_rx: RxDraft;
  approved_at: string | null;
  approver?: RxApprover | null;
  /** Its approver's own. */
  letterhead?: ConsultLetterheadDto;
  /** Safety warnings the doctor overrode, with the typed reasons. */
  safety_overrides?: RxSafetyOverride[];
}

export interface ConsultWorkspaceDto {
  /**
   * Opened without internet from this computer's copy (T-170), which can be older than the draft on
   * the server. So it is only read: an edit of it would replace the newer draft later.
   */
  from_this_computer?: true;
  encounter: {
    id: string;
    token_number: number;
    status: 'waiting' | 'in_consult' | 'completed' | 'skipped' | 'cancelled';
    doctor_id?: string | null;
    doctor_name?: string | null;
    doctor_cabin?: string | null;
    vitals: Vitals;
    /** Saved long ago in words that can't be read as a measurement, such as "BP 120". */
    vitals_unread?: string[];
    created_at: string;
  };
  patient: {
    id: string;
    patient_code?: string;
    full_name: string;
    phone: string;
    age_years: number | null;
    sex: Sex | null;
    weight_kg: number | null;
    abha_number: string | null;
    allergies: Allergy[];
  };
  clinic: {
    id: string;
    name: string;
    address?: string | null;
    phone?: string | null;
    city: string | null;
    state: string | null;
    /** Of whoever will approve this visit. */
    letterhead: ConsultLetterheadDto;
    doctor_name: string;
    doctor_profile: DoctorProfile | null;
  };
  prescription: {
    id: string | null;
    version: number;
    status: 'draft' | 'approved';
    structured_rx: RxDraft;
    ai_draft_rx: ScribeDraft | null;
    /** Places of the copied doses the doctor has not confirmed yet (T-144). */
    doses_to_confirm?: number[];
    approved_at: string | null;
    approved_by: string | null;
    /** The doctor details saved at approval. Absent or null on a draft. */
    approver?: RxApprover | null;
    /** Its approver's own letterhead. Absent or null on a draft. */
    letterhead?: ConsultLetterheadDto | null;
  };
  safety_alerts: SafetyAlert[];
  missing: MissingRxField[];
  ambient_consent_granted: boolean;
  scribe_mode: 'ambient' | 'dictation_or_manual';
  /** The recorder is open on a test system, for made-up speech only. */
  scribe_test_only?: boolean;
  /** Why a clinic on paid Google can't use voice now (T-095). The doctor sees one sentence. */
  scribe_refusal?: string | null;
  history: ConsultHistoryItemDto[];
  doctors?: ConsultDoctorOptionDto[];
}

export interface ConsultSafetyCheckResponseDto {
  alerts: SafetyAlert[];
  missing: MissingRxField[];
  matchedDrugIds: (string | null)[];
  approvable: boolean;
}

export interface ConsultSaveDraftResponseDto {
  prescription: {
    id: string;
    version: number;
    status: 'draft' | 'approved';
    structured_rx: RxDraft;
    approved_at: string | null;
    approved_by: string | null;
  };
  safety_alerts: SafetyAlert[];
  missing: MissingRxField[];
}

export interface ConsultApprovePayload {
  rx: RxDraft;
  ai_draft?: ScribeDraft | null;
  overrides?: Record<string, string>;
  confirmed_ungrounded_indexes?: number[];
}

export interface ConsultApproveResponseDto {
  prescription: {
    id: string;
    version: number;
    status: 'approved';
    structured_rx: ApprovableRx;
    edit_diff: EditDiff | null;
    approved_at: string | null;
    approved_by: string | null;
    /** The doctor details saved with this prescription; print and share use only these. */
    approver: RxApprover;
  };
  safety_alerts: SafetyAlert[];
  handoff: {
    encounter_id: string;
    prescription_id: string;
    version: number;
  };
}

export class ConsultApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ConsultApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

/**
 * Stable deterministic key for a SafetyAlert matching `apps/api/src/consult-routes.ts`
 * so frontend override inputs and backend validation agree identically.
 */
export function safetyAlertKey(alert: SafetyAlert): string {
  const idx = [...alert.indexes].sort((a, b) => a - b).join(',');
  const detail = (alert.allergen ?? alert.salt ?? '').toLowerCase().trim();
  const doseTag = alert.total_mg !== undefined ? `@${alert.total_mg}` : '';
  return detail ? `${alert.code}:${idx}:${detail}${doseTag}` : `${alert.code}:${idx}${doseTag}`;
}

/**
 * A medicine heard by the scribe that is not in the list and has no salt: nothing shows that the name
 * was heard right, so the doctor confirms it (D-057). One the doctor typed needs no confirmation.
 */
const heardWithoutSalt = (m: RxDraft['medications'][number]): boolean =>
  m.source_quote !== null && m.generic_salt === null;

/**
 * Finds indexes of RED UNGROUNDED or QUOTE_UNCHECKED medications from `aiDraft` still in `rx`
 * without explicit doctor confirmation. Matches `apps/api/src/consult-routes.ts`.
 */
export function findUnconfirmedUngrounded(
  aiDraft: ScribeDraft | null,
  rx: RxDraft,
  confirmedIndexes: ReadonlySet<number>,
): number[] {
  const ungroundedQuotes = new Set<string>();
  const ungroundedBrands = new Set<string>();
  const ungroundedSalts = new Set<string>();
  aiDraft?.review.forEach((rev, idx) => {
    if (
      (rev.status === 'RED' && rev.flags.includes('UNGROUNDED')) ||
      rev.flags.includes('QUOTE_UNCHECKED')
    ) {
      const m = aiDraft.rx.medications[idx];
      if (m?.source_quote) ungroundedQuotes.add(m.source_quote.trim().toLowerCase());
      if (m?.brand) ungroundedBrands.add(m.brand.trim().toLowerCase());
      if (!m?.source_quote && !m?.brand && m?.generic_salt) {
        ungroundedSalts.add(m.generic_salt.trim().toLowerCase());
      }
    }
  });

  const pending: number[] = [];
  rx.medications.forEach((m, idx) => {
    if (confirmedIndexes.has(idx)) return;
    const q = (m.source_quote ?? '').trim().toLowerCase();
    const b = (m.brand ?? '').trim().toLowerCase();
    const s = (m.generic_salt ?? '').trim().toLowerCase();
    if (
      heardWithoutSalt(m) ||
      (q && ungroundedQuotes.has(q)) ||
      (b && ungroundedBrands.has(b)) ||
      (!q && !b && s && ungroundedSalts.has(s))
    ) {
      pending.push(idx);
    }
  });
  return pending;
}

/**
 * What the scribe has written for this visit so far, with a dictated clip added. The earlier rows
 * stay, or a line that still needs Confirm would stop asking for it.
 */
export function addToScribeDraft(earlier: ScribeDraft | null, added: ScribeDraft): ScribeDraft {
  if (!earlier) return added;
  const offset = earlier.rx.medications.length;
  return {
    ...added,
    rx: { ...added.rx, medications: [...earlier.rx.medications, ...added.rx.medications] },
    review: [...earlier.review, ...added.review],
    alerts: [
      ...earlier.alerts,
      ...added.alerts.map((a) => ({ ...a, indexes: a.indexes.map((i) => i + offset) })),
    ],
    moved_to_prior_meds: earlier.moved_to_prior_meds + added.moved_to_prior_meds,
    approvable_as_is: earlier.approvable_as_is && added.approvable_as_is,
  };
}

export function emptyRxDraft(): RxDraft {
  return {
    chief_complaints: [],
    diagnosis: [],
    investigations: [],
    advice: [],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: null,
    audio_quality: null,
    medications: [],
  };
}

export function formatDurationShort(duration: Duration | null): string {
  if (!duration) return '';
  if (duration === 'CONTINUE') return 'Continue';
  if (duration.unit === 'days') return `${duration.value}d`;
  if (duration.unit === 'weeks') return `${duration.value}w`;
  return `${duration.value}m`;
}

export function formatDurationLong(duration: Duration | null): string {
  if (!duration) return '';
  if (duration === 'CONTINUE') return 'Continue';
  const unitLabel = duration.value === 1 ? duration.unit.slice(0, -1) : duration.unit;
  return `${duration.value} ${unitLabel}`;
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

function assertOk<T extends { ok?: boolean; code?: string; error?: string }>(
  res: Response,
  body: T,
  fallback: string,
): T {
  if (!res.ok || !body.ok) {
    throw new ConsultApiError(
      res.status,
      body.code ?? 'REQUEST_FAILED',
      body.error ?? fallback,
      body as Record<string, unknown>,
    );
  }
  return body;
}

export async function fetchConsultQueue(): Promise<ConsultQueueItemDto[]> {
  const res = await fetch('/api/consult/queue', { credentials: 'include' });
  const body = await readJson<{
    ok?: boolean;
    code?: string;
    error?: string;
    items?: ConsultQueueItemDto[];
  }>(res);
  assertOk(res, body, 'Failed to load consultation queue');
  return body.items ?? [];
}

/** The doctor calls a waiting patient in, as "Call now" at the front desk does. */
export async function reassignEncounterDoctor(
  encounterId: string,
  doctorId: string,
): Promise<{ doctor_id: string; doctor_name: string | null; doctor_cabin: string | null }> {
  const res = await fetch(`/api/consult/${encodeURIComponent(encounterId)}/doctor`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ doctor_id: doctorId }),
  });
  const body = await readJson<{
    ok?: boolean;
    code?: string;
    error?: string;
    doctor_id?: string;
    doctor_name?: string | null;
    doctor_cabin?: string | null;
  }>(res);
  assertOk(res, body, 'Could not assign another doctor');
  return {
    doctor_id: body.doctor_id ?? doctorId,
    doctor_name: body.doctor_name ?? null,
    doctor_cabin: body.doctor_cabin ?? null,
  };
}

export async function callInPatient(encounterId: string): Promise<void> {
  const res = await fetch(
    `/api/d/reception-queue/queue/${encodeURIComponent(encounterId)}/call-next`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
  );
  if (!res.ok)
    throw new ConsultApiError(res.status, 'CALL_FAILED', 'The patient was not called in');
}

export async function fetchConsultWorkspace(
  encounterId?: string | null,
): Promise<ConsultWorkspaceDto | null> {
  const url = encounterId
    ? `/api/consult/${encodeURIComponent(encounterId)}`
    : '/api/consult/active';
  const res = await fetch(url, { credentials: 'include' });
  const body = await readJson<{
    ok?: boolean;
    code?: string;
    error?: string;
    workspace?: ConsultWorkspaceDto | null;
  }>(res);
  assertOk(res, body, 'Failed to load consultation workspace');
  const workspace = body.workspace ?? null;
  return workspace && res.headers.has(AS_OF_HEADER)
    ? { ...workspace, from_this_computer: true }
    : workspace;
}

export async function patchConsultVitals(
  encounterId: string,
  vitals: Vitals,
): Promise<{ vitals: Vitals; unread: string[] }> {
  const res = await fetch(`/api/consult/${encodeURIComponent(encounterId)}/vitals`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(vitals),
  });
  const body = await readJson<{
    ok?: boolean;
    code?: string;
    error?: string;
    vitals?: Vitals;
    vitals_unread?: string[];
  }>(res);
  assertOk(res, body, 'Could not update vitals');
  return { vitals: body.vitals ?? {}, unread: body.vitals_unread ?? [] };
}

export async function searchDrugs(query: string): Promise<DrugSearchMatchDto[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const res = await fetch(`/api/drugs/search?q=${encodeURIComponent(trimmed)}`, {
    credentials: 'include',
  });
  const body = await readJson<{
    ok?: boolean;
    code?: string;
    error?: string;
    matches?: DrugSearchMatchDto[];
  }>(res);
  assertOk(res, body, 'Drug search failed');
  return body.matches ?? [];
}

export async function checkConsultSafety(
  encounterId: string,
  rx: RxDraft,
): Promise<ConsultSafetyCheckResponseDto> {
  const res = await fetch(`/api/consult/${encodeURIComponent(encounterId)}/safety-check`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rx }),
  });
  const body = await readJson<
    { ok?: boolean; code?: string; error?: string } & Partial<ConsultSafetyCheckResponseDto>
  >(res);
  assertOk(res, body, 'Could not run safety check');
  return {
    alerts: body.alerts ?? [],
    missing: body.missing ?? [],
    matchedDrugIds: body.matchedDrugIds ?? [],
    approvable: body.approvable ?? false,
  };
}

export async function saveConsultDraft(
  encounterId: string,
  rx: RxDraft,
  aiDraft: ScribeDraft | null,
  dosesToConfirm: ReadonlySet<number>,
  init: { keepalive?: boolean; signal?: AbortSignal } = {},
): Promise<ConsultSaveDraftResponseDto> {
  const payload = { rx, ai_draft: aiDraft, doses_to_confirm: [...dosesToConfirm] };
  const res = await fetch(`/api/consult/${encodeURIComponent(encounterId)}/draft`, {
    ...init,
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<
    { ok?: boolean; code?: string; error?: string } & Partial<ConsultSaveDraftResponseDto>
  >(res);
  assertOk(res, body, 'Could not save prescription draft');
  refreshDay();
  if (!body.prescription) {
    throw new ConsultApiError(500, 'INVALID_RESPONSE', 'Draft response missing prescription');
  }
  return {
    prescription: body.prescription,
    safety_alerts: body.safety_alerts ?? [],
    missing: body.missing ?? [],
  };
}

export async function approveConsultRx(
  encounterId: string,
  payload: ConsultApprovePayload,
): Promise<ConsultApproveResponseDto> {
  const res = await fetch(`/api/consult/${encodeURIComponent(encounterId)}/approve`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await readJson<
    { ok?: boolean; code?: string; error?: string } & Partial<ConsultApproveResponseDto>
  >(res);
  assertOk(res, body, 'Could not approve prescription');
  if (!body.prescription || !body.handoff) {
    throw new ConsultApiError(500, 'INVALID_RESPONSE', 'Approval response missing prescription');
  }
  return {
    prescription: body.prescription,
    safety_alerts: body.safety_alerts ?? [],
    handoff: body.handoff,
  };
}

/** Stores an approved version's PDF, so the front desk can print it. Stored once, never replaced. */
export async function storeRxPdf(prescriptionId: string, pdfBase64: string): Promise<void> {
  const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/pdf`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pdfBase64 }),
  });
  const body = await readJson<{ ok?: boolean; code?: string; error?: string }>(res);
  assertOk(res, body, 'The PDF was not saved');
}

/** True only when the server says there is no PDF. Not knowing is not a reason to worry anyone. */
export async function rxPdfIsMissing(prescriptionId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/pdf`, {
      method: 'HEAD',
      credentials: 'include',
    });
    return res.status === 404;
  } catch {
    return false;
  }
}
