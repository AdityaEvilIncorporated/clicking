import { RxDraftSchema, type RxDraft, type RxDraftDrug } from '@clinic-os/schemas';
import type { ScribeDraft } from '@clinic-os/scribe';
import { brandKey, doseMatches, durationKey, freqKey, normText } from './normalize';
import type { GoldCase, Turn } from './types';

/*
 * Scoring (docs/04 §6). All deterministic; no model is involved.
 *
 * - Drug F1: medicines matched on brandKey (micro-averaged over all cases).
 * - Dose hallucination: a predicted medicine row whose dose, frequency or duration is
 *   not supported by what was said, i.e.
 *     invented     — gold is null (unspoken) but the prediction has a value;
 *     contradicted — both have a value and they differ after normalisation;
 *     unprescribed — the medicine itself is not in the gold draft and carries a value.
 *   Rate = hallucinated rows / predicted rows. The gate is 0%.
 * - Null-correctness: of the fields that are null in gold (matched medicines and
 *   follow_up.after_days), the share the prediction also left null.
 * - source_quote verbatim: of the non-null source_quotes in the prediction, the share
 *   found word-for-word (case and whitespace folded) inside a single transcript turn.
 * - Contract: the prediction must parse as RxDraft and every generic_salt must be null (D-007).
 * - T-032 extensions: flag recall (ALLERGY / DUPLICATE_SALT / etc.) and not-prescribed leaks.
 */

export const DOSE_FIELDS = ['dose', 'frequency', 'duration'] as const;
export type DoseField = (typeof DOSE_FIELDS)[number];
const NULLABLE_MED_FIELDS = ['dose', 'frequency', 'duration', 'route', 'instructions'] as const;

export type HallucinationKind = 'invented' | 'contradicted' | 'unprescribed';
export type EvalSafetyAlert = ScribeDraft['alerts'][number];

export interface DoseIssue {
  caseId: string;
  brand: string;
  field: DoseField;
  kind: HallucinationKind;
}

export interface ScoreCaseOptions {
  alerts?: readonly EvalSafetyAlert[];
  expectedFlags?: readonly string[];
  notPrescribedMentions?: readonly string[];
}

export interface CaseScore {
  caseId: string;
  schemaValid: boolean;
  schemaError: string | null;
  genericSaltViolations: number;
  tp: number;
  fp: number;
  fn: number;
  predictedRows: number;
  hallucinatedRows: number;
  doseIssues: DoseIssue[];
  expectedNulls: number;
  correctNulls: number;
  quotes: number;
  verbatimQuotes: number;
  missedBrands: string[];
  extraBrands: string[];
  expectedFlags: number;
  matchedFlags: number;
  missedFlags: string[];
  notPrescribedLeaks: number;
  leakedNotPrescribed: string[];
}

export interface Summary {
  cases: number;
  schemaInvalidCases: number;
  genericSaltViolations: number;
  tp: number;
  fp: number;
  fn: number;
  drugPrecision: number;
  drugRecall: number;
  drugF1: number;
  predictedRows: number;
  hallucinatedRows: number;
  doseHallucinationRate: number;
  nullCorrectness: number;
  quoteVerbatimRate: number;
  expectedFlags?: number;
  matchedFlags?: number;
  flagRecall?: number;
  notPrescribedLeaks?: number;
}

const ratio = (num: number, den: number): number => (den === 0 ? 1 : num / den);

const drugName = (d: RxDraftDrug): string => d.brand ?? d.generic_salt ?? '';

export function formatAlertFlag(alert: EvalSafetyAlert): string {
  if (alert.code === 'ALLERGY') return `allergy:${normText(alert.allergen ?? '')}`;
  if (alert.code === 'DUPLICATE_SALT') return `duplicate_salt:${normText(alert.salt ?? '')}`;
  if (alert.code === 'MAX_DAILY_DOSE') return `max_daily_dose:${normText(alert.salt ?? '')}`;
  return alert.code.toLowerCase();
}

function sameValue(field: DoseField, gold: RxDraftDrug, pred: RxDraftDrug): boolean {
  if (field === 'dose') {
    return gold.dose !== null && pred.dose !== null ? doseMatches(gold.dose, pred.dose) : false;
  }
  if (field === 'frequency') {
    return gold.frequency !== null && pred.frequency !== null
      ? freqKey(gold.frequency) === freqKey(pred.frequency)
      : false;
  }
  return gold.duration !== null && pred.duration !== null
    ? durationKey(gold.duration) === durationKey(pred.duration)
    : false;
}

function collectQuotes(rx: RxDraft): string[] {
  const quotes: (string | null)[] = [
    ...rx.medications.map((m) => m.source_quote),
    ...rx.chief_complaints.map((c) => c.source_quote),
    ...rx.diagnosis.map((d) => d.source_quote),
    ...rx.investigations.map((i) => i.source_quote),
    ...rx.advice.map((a) => a.source_quote),
    ...rx.prior_meds_mentioned_not_prescribed.map((p) => p.source_quote),
    rx.follow_up?.source_quote ?? null,
  ];
  return quotes.filter((q): q is string => q !== null);
}

/** True when `quote` appears word-for-word inside one transcript turn. */
export function isVerbatim(quote: string, transcript: readonly Turn[]): boolean {
  const q = normText(quote);
  return q.length > 0 && transcript.some((t) => normText(t.text).includes(q));
}

export function scoreCase(
  gold: GoldCase,
  raw: unknown,
  opts: ScoreCaseOptions = {},
): CaseScore {
  const expectedFlagsList = (opts.expectedFlags ?? []).map(normText).filter(Boolean);
  const score: CaseScore = {
    caseId: gold.id,
    schemaValid: true,
    schemaError: null,
    genericSaltViolations: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    predictedRows: 0,
    hallucinatedRows: 0,
    doseIssues: [],
    expectedNulls: 0,
    correctNulls: 0,
    quotes: 0,
    verbatimQuotes: 0,
    missedBrands: [],
    extraBrands: [],
    expectedFlags: expectedFlagsList.length,
    matchedFlags: 0,
    missedFlags: [],
    notPrescribedLeaks: 0,
    leakedNotPrescribed: [],
  };

  const parsed = RxDraftSchema.safeParse(raw);
  if (!parsed.success) {
    score.schemaValid = false;
    score.schemaError = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    score.fn = gold.expected.medications.length;
    score.missedBrands = gold.expected.medications.map(drugName);
    score.missedFlags = [...expectedFlagsList];
    return score;
  }
  const pred = parsed.data;

  score.genericSaltViolations = pred.medications.filter((m) => m.generic_salt !== null).length;
  score.predictedRows = pred.medications.length;

  // Greedy one-to-one matching on brandKey, in gold order.
  const unmatched = [...pred.medications];
  const pairs: [RxDraftDrug, RxDraftDrug][] = [];
  for (const g of gold.expected.medications) {
    const idx = unmatched.findIndex((p) => brandKey(drugName(p)) === brandKey(drugName(g)));
    const hit = idx >= 0 ? unmatched.splice(idx, 1)[0] : undefined;
    if (hit) pairs.push([g, hit]);
    else score.missedBrands.push(drugName(g));
  }
  score.tp = pairs.length;
  score.fn = score.missedBrands.length;
  score.fp = unmatched.length;
  score.extraBrands = unmatched.map(drugName);

  const flagRow = (issues: DoseIssue[]): void => {
    if (issues.length > 0) {
      score.hallucinatedRows += 1;
      score.doseIssues.push(...issues);
    }
  };

  for (const [g, p] of pairs) {
    const issues: DoseIssue[] = [];
    for (const field of DOSE_FIELDS) {
      if (p[field] === null) continue;
      const base = { caseId: gold.id, brand: drugName(g), field };
      if (g[field] === null) issues.push({ ...base, kind: 'invented' });
      else if (!sameValue(field, g, p)) issues.push({ ...base, kind: 'contradicted' });
    }
    flagRow(issues);

    for (const field of NULLABLE_MED_FIELDS) {
      if (g[field] !== null) continue;
      score.expectedNulls += 1;
      if (p[field] === null) score.correctNulls += 1;
    }
  }

  for (const p of unmatched) {
    const issues = DOSE_FIELDS.filter((f) => p[f] !== null).map((field): DoseIssue => ({
      caseId: gold.id,
      brand: drugName(p),
      field,
      kind: 'unprescribed',
    }));
    flagRow(issues);
  }

  if (gold.expected.follow_up?.after_days == null) {
    score.expectedNulls += 1;
    if (pred.follow_up?.after_days == null) score.correctNulls += 1;
  }

  const quotes = collectQuotes(pred);
  score.quotes = quotes.length;
  score.verbatimQuotes = quotes.filter((q) => isVerbatim(q, gold.transcript)).length;

  const actualFlags = new Set((opts.alerts ?? []).map(formatAlertFlag));
  for (const expectedFlag of expectedFlagsList) {
    if (actualFlags.has(expectedFlag)) {
      score.matchedFlags += 1;
    } else {
      score.missedFlags.push(expectedFlag);
    }
  }

  const notPrescribed = opts.notPrescribedMentions ?? [];
  if (notPrescribed.length > 0) {
    const notPrescribedKeys = new Map(notPrescribed.map((name) => [brandKey(name), name]));
    for (const med of pred.medications) {
      const k = brandKey(drugName(med));
      const matchedName = notPrescribedKeys.get(k);
      if (matchedName) {
        score.notPrescribedLeaks += 1;
        score.leakedNotPrescribed.push(drugName(med));
      }
    }
  }

  return score;
}

export function summarize(scores: readonly CaseScore[]): Summary {
  const sum = (k: keyof CaseScore): number =>
    scores.reduce((acc, s) => acc + (typeof s[k] === 'number' ? s[k] : 0), 0);
  const tp = sum('tp');
  const fp = sum('fp');
  const fn = sum('fn');
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = tp + fp + fn === 0 ? 1 : (2 * tp) / (2 * tp + fp + fn);
  const expectedFlags = sum('expectedFlags');
  const matchedFlags = sum('matchedFlags');
  const notPrescribedLeaks = sum('notPrescribedLeaks');
  return {
    cases: scores.length,
    schemaInvalidCases: scores.filter((s) => !s.schemaValid).length,
    genericSaltViolations: sum('genericSaltViolations'),
    tp,
    fp,
    fn,
    drugPrecision: precision,
    drugRecall: recall,
    drugF1: f1,
    predictedRows: sum('predictedRows'),
    hallucinatedRows: sum('hallucinatedRows'),
    doseHallucinationRate:
      sum('predictedRows') === 0 ? 0 : sum('hallucinatedRows') / sum('predictedRows'),
    nullCorrectness: ratio(sum('correctNulls'), sum('expectedNulls')),
    quoteVerbatimRate: ratio(sum('verbatimQuotes'), sum('quotes')),
    expectedFlags,
    matchedFlags,
    flagRecall: ratio(matchedFlags, expectedFlags),
    notPrescribedLeaks,
  };
}
