// Consult workspace rules (T-022), shared by apps/web (to disable Approve) and apps/api (to refuse
// an approval the browser should never have sent). Pure TypeScript: no model, no network, no
// clock. The AI never fills a value here; this only decides what still blocks approval.
import {
  adminsPerDay,
  normalizeTerm,
  runSafetyChecks,
  type SafetyAlert,
  type SafetyMed,
  type SafetyPatient,
  type SafetyRules,
} from '@clinic-os/safety';
import {
  ApprovableRxSchema,
  missingForApproval,
  type EditDiff,
  type RxDraft,
  type RxDraftDrug,
  type RxRequiredField,
} from '@clinic-os/schemas';
import { z } from 'zod';
import type { MasterDrug } from './matcher';
import { NO_PATIENT, NO_RULES, unitsPerAdmin } from './pipeline';

/**
 * Why a doctor kept a medicine despite a blocking alert (D-015). Codes, not free text, so the
 * audit log stays "ids and codes only" (AGENTS A1.3) and nothing typed can carry patient details.
 */
export const OVERRIDE_REASONS = [
  'tolerated_before',
  'allergy_history_doubtful',
  'benefit_outweighs_risk',
  'specialist_advised',
  'dose_checked_for_patient',
] as const;
export const OverrideReasonSchema = z.enum(OVERRIDE_REASONS);
export type OverrideReason = z.infer<typeof OverrideReasonSchema>;

export const OVERRIDE_REASON_LABELS: Readonly<Record<OverrideReason, string>> = {
  tolerated_before: 'Patient has taken it before without reaction',
  allergy_history_doubtful: 'Allergy history is doubtful',
  benefit_outweighs_risk: 'Benefit outweighs the risk',
  specialist_advised: 'Advised by the treating specialist',
  dose_checked_for_patient: 'Dose checked for this patient',
};

/** Strips a trailing strength from a salt string: "Paracetamol 650 mg" → "Paracetamol". */
export function saltName(text: string): string {
  return text
    .replace(/\(.*?\)/g, ' ')
    .replace(/\s*\d+(\.\d+)?\s*(mg|mcg|µg|g|ml|iu|%|units?)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * One Rx row for the deterministic safety checks. Salts come from the drug master when the row
 * has a master drug (D-007); otherwise from the row's generic_salt, with unknown strengths so the
 * allergy and duplicate checks still run but no max-dose claim is made from free text.
 */
export function consultSafetyMed(drug: MasterDrug | null, med: RxDraftDrug): SafetyMed | null {
  const fromMaster =
    drug && drug.ingredients.length > 0
      ? drug.ingredients.map((i) => ({ salt: i.salt, strength_mg: i.strength_mg }))
      : null;
  const saltText = drug?.genericSalt ?? med.generic_salt ?? '';
  const salts =
    fromMaster ??
    saltText
      .split('+')
      .map((s) => saltName(s))
      .filter((s) => s !== '')
      .map((salt) => ({ salt, strength_mg: null }));
  if (salts.length === 0) return null;
  return {
    brand: drug?.brand ?? med.brand ?? saltText,
    salts,
    schedule: drug?.schedule ?? 'OTC',
    drug_classes: drug?.drugClasses ?? [],
    form: drug?.form ?? null,
    units_per_admin: unitsPerAdmin(med),
    admins_per_day: adminsPerDay(med.frequency),
  };
}

export interface ConsultSafetyInput {
  rx: RxDraft;
  /** Master drug per rx.medications row (same index), null when the row has none. */
  drugs: readonly (MasterDrug | null)[];
  patient?: SafetyPatient;
  rules?: SafetyRules;
}

/** Re-runs the T-008 checks on the doctor's current Rx. Alert indexes point into rx.medications. */
export function runConsultSafety(input: ConsultSafetyInput): SafetyAlert[] {
  const index: number[] = [];
  const meds: SafetyMed[] = [];
  input.rx.medications.forEach((med, i) => {
    const sm = consultSafetyMed(input.drugs[i] ?? null, med);
    if (sm) {
      index.push(i);
      meds.push(sm);
    }
  });
  return runSafetyChecks({
    patient: input.patient ?? NO_PATIENT,
    medications: meds,
    rules: input.rules ?? NO_RULES,
  }).map((a) => ({ ...a, indexes: a.indexes.map((k) => index[k] ?? -1) }));
}

const rowLabel = (d: RxDraftDrug | undefined): string =>
  normalizeTerm(d?.brand ?? d?.generic_salt ?? '?');

/**
 * Stable key for an alert's override: code + allergen/salt + the medicines it names. Adding
 * another medicine to the same alert changes the key, so an old override never covers a new drug.
 */
export function alertKey(alert: SafetyAlert, rx: RxDraft): string {
  const subject = alert.allergen ?? alert.salt ?? '';
  const rows = alert.indexes.map((i) => rowLabel(rx.medications[i])).sort();
  return `${alert.code}|${normalizeTerm(subject)}|${rows.join('+')}`;
}

export type ApprovalBlocker =
  | { kind: 'missing'; index: number; field: RxRequiredField }
  | { kind: 'override_needed'; key: string; code: SafetyAlert['code']; indexes: number[] }
  | { kind: 'unconfirmed'; index: number }
  | { kind: 'invalid' };

export interface ApprovalInput {
  rx: RxDraft;
  /** From runConsultSafety on this exact rx. */
  alerts: readonly SafetyAlert[];
  /** alertKey → reason, for block alerts the doctor overrode. */
  overrides: Readonly<Record<string, OverrideReason>>;
  /** Rows still waiting for an explicit Keep (ungrounded AI rows). */
  unconfirmed?: readonly number[];
}

/**
 * Everything that keeps `Approve, Print & Send` disabled. Empty = approvable. ApprovableRxSchema is
 * the gate for nulls (a null generic_salt, dose, frequency or duration blocks), every block-severity
 * alert (ALLERGY, MAX_DAILY_DOSE) needs an override reason, and ungrounded AI rows need a Keep.
 * Warn and info alerts never block (D-015).
 */
export function approvalBlockers(input: ApprovalInput): ApprovalBlocker[] {
  const out: ApprovalBlocker[] = missingForApproval(input.rx).map((m) => ({
    kind: 'missing' as const,
    index: m.index,
    field: m.field,
  }));
  if (out.length === 0 && !ApprovableRxSchema.safeParse(input.rx).success) {
    out.push({ kind: 'invalid' });
  }
  for (const alert of input.alerts) {
    if (alert.severity !== 'block') continue;
    const key = alertKey(alert, input.rx);
    if (!OverrideReasonSchema.safeParse(input.overrides[key]).success) {
      out.push({ kind: 'override_needed', key, code: alert.code, indexes: [...alert.indexes] });
    }
  }
  for (const index of input.unconfirmed ?? []) {
    if (index >= 0 && index < input.rx.medications.length) out.push({ kind: 'unconfirmed', index });
  }
  return out;
}

/** Short footer text for the blockers, e.g. "1 missing dose · 1 allergy to review". */
export function blockerSummary(blockers: readonly ApprovalBlocker[]): string {
  const missing = blockers.filter((b) => b.kind === 'missing');
  const parts: string[] = [];
  const byField = new Map<string, number>();
  for (const m of missing) byField.set(m.field, (byField.get(m.field) ?? 0) + 1);
  const names: Record<RxRequiredField, string> = {
    generic_salt: 'salt',
    dose: 'dose',
    frequency: 'frequency',
    duration: 'duration',
  };
  for (const [field, n] of byField) {
    parts.push(
      `${n} missing ${names[field as RxRequiredField]}${n > 1 && field !== 'frequency' ? 's' : ''}`,
    );
  }
  const allergy = blockers.filter(
    (b) => b.kind === 'override_needed' && b.code === 'ALLERGY',
  ).length;
  const maxDose = blockers.filter(
    (b) => b.kind === 'override_needed' && b.code === 'MAX_DAILY_DOSE',
  ).length;
  const unconfirmed = blockers.filter((b) => b.kind === 'unconfirmed').length;
  if (allergy) parts.push(`${allergy} allergy to review`);
  if (maxDose) parts.push(`${maxDose} dose over the daily limit`);
  if (unconfirmed)
    parts.push(`${unconfirmed} medicine${unconfirmed > 1 ? 's' : ''} to keep or remove`);
  if (blockers.some((b) => b.kind === 'invalid')) parts.push('check the medicines');
  return parts.join(' · ');
}

/** The overrides that actually apply to this rx (codes only, for the audit row). */
export function appliedOverrides(
  rx: RxDraft,
  alerts: readonly SafetyAlert[],
  overrides: Readonly<Record<string, OverrideReason>>,
): { code: SafetyAlert['code']; reason: OverrideReason; rows: number }[] {
  const out: { code: SafetyAlert['code']; reason: OverrideReason; rows: number }[] = [];
  for (const alert of alerts) {
    if (alert.severity !== 'block') continue;
    const reason = overrides[alertKey(alert, rx)];
    if (reason && OverrideReasonSchema.safeParse(reason).success) {
      out.push({ code: alert.code, reason, rows: alert.indexes.length });
    }
  }
  return out;
}

const escapePointer = (k: string): string => k.replace(/~/g, '~0').replace(/\//g, '~1');

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function diffInto(out: EditDiff, path: string, before: unknown, after: unknown): void {
  if (Object.is(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const n = Math.max(before.length, after.length);
    for (let i = 0; i < n; i++) {
      const p = `${path}/${i}`;
      if (i >= after.length) out.push({ op: 'remove', path: p, before: before[i] });
      else if (i >= before.length) out.push({ op: 'add', path: p, after: after[i] });
      else diffInto(out, p, before[i], after[i]);
    }
    return;
  }
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of keys) {
      const p = `${path}/${escapePointer(k)}`;
      if (!(k in after)) out.push({ op: 'remove', path: p, before: before[k] });
      else if (!(k in before)) out.push({ op: 'add', path: p, after: after[k] });
      else diffInto(out, p, before[k], after[k]);
    }
    return;
  }
  out.push({ op: 'replace', path, before, after });
}

/**
 * The doctor's edits from the AI draft to the signed Rx as JSON Pointer entries (edit-rate
 * metric). Null when there was no AI draft (a typed Rx has nothing to diff against).
 */
export function rxEditDiff(aiDraft: RxDraft | null, signed: RxDraft): EditDiff | null {
  if (aiDraft === null) return null;
  const out: EditDiff = [];
  diffInto(out, '', aiDraft, signed);
  return out;
}
