// Composite re-ranking for matcher candidates (docs/05 §2.4). Pure and deterministic.

export type MatchBand = 'GREEN' | 'AMBER' | 'RED';
export type MatchStage = 'formulary' | 'exact' | 'trigram' | 'phonetic';

export interface CandidateSignals {
  /** Best pg_trgm similarity of the brand key or an alias key to the query key (0..1). */
  trgm: number;
  /** Brand key or an alias key equals the query key. */
  exact: boolean;
  /** Double Metaphone of the brand or an alias equals the query's. */
  phonetic: boolean;
  /** The doctor's use count for this drug ÷ their highest use count (0..1); 0 if not in formulary. */
  prior: number;
  inFormulary: boolean;
  /** 1 = strengths agree, 0.5 = nothing to compare, 0 = they differ. */
  strengthMatch: number;
}

export const WEIGHTS = { trgm: 0.45, phonetic: 0.25, strength: 0.15, prior: 0.15 } as const;
export const AMBER_MIN = 0.72;
/** Below these a candidate is not returned at all. */
export const TRGM_MIN = 0.3;
export const FORMULARY_TRGM_MIN = 0.2;

/** Score = 0.45·trgm + 0.25·phonetic + 0.15·strength + 0.15·prior. An exact key counts as trgm 1 and phonetic 1. */
export function scoreCandidate(s: CandidateSignals): number {
  const trgm = s.exact ? 1 : s.trgm;
  const phonetic = s.exact || s.phonetic ? 1 : 0;
  const raw =
    WEIGHTS.trgm * trgm +
    WEIGHTS.phonetic * phonetic +
    WEIGHTS.strength * s.strengthMatch +
    WEIGHTS.prior * s.prior;
  return Math.round(raw * 1e4) / 1e4;
}

/**
 * GREEN (auto-select) needs the exact name (the brand's or a known mishearing) and an agreeing
 * strength. A name that is only similar is never GREEN, however often the doctor uses it: with a
 * full medicine list it may be another real brand (T-057). AMBER (pre-filled, the doctor confirms)
 * from 0.72. Otherwise RED (the doctor must pick).
 */
export function bandFor(score: number, s: CandidateSignals): MatchBand {
  if (s.strengthMatch === 1 && s.exact) return 'GREEN';
  return score >= AMBER_MIN ? 'AMBER' : 'RED';
}

/**
 * Below what a caller takes as "this is the medicine" (0.65 in the consultation): a brand offered
 * for its substance was never named, so nothing may be worked out from it until the doctor picks it.
 */
export const SUBSTANCE_SCORE = 0.64;
/** Just above an exact name in the wrong strength, still RED: the doctor must pick. */
export const LONGER_NAME_SCORE = 0.71;

/** Whether a candidate is close enough to return. Formulary drugs get a looser trigram floor. */
export function isRelevant(s: CandidateSignals): boolean {
  return (
    s.exact || s.phonetic || s.trgm >= TRGM_MIN || (s.inFormulary && s.trgm >= FORMULARY_TRGM_MIN)
  );
}

/** The stages that found this candidate, in pipeline order. */
export function stagesFor(s: CandidateSignals): MatchStage[] {
  const out: MatchStage[] = [];
  if (s.inFormulary) out.push('formulary');
  if (s.exact) out.push('exact');
  if (s.trgm >= TRGM_MIN) out.push('trigram');
  if (s.phonetic) out.push('phonetic');
  return out;
}

/**
 * Query strength vs the drug's numbers (from its brand name, ingredient strengths and strength
 * text). With no spoken strength, a brand whose name carries no number (Pan-D) agrees fully.
 */
export function strengthMatch(
  queryStrength: number | null,
  drugNumbers: readonly number[],
  brandHasNumber: boolean,
): number {
  if (queryStrength === null) return brandHasNumber ? 0.5 : 1;
  return drugNumbers.includes(queryStrength) ? 1 : 0;
}
