// Drug master: matcher, custom brands, formulary, safety inputs (T-008, docs/05).
export { NOISE_WORDS, normalizeDrugQuery, numbersIn, type DrugQuery } from './normalize';
export {
  AMBER_MIN,
  bandFor,
  FORMULARY_TRGM_MIN,
  GREEN_MIN,
  isRelevant,
  scoreCandidate,
  stagesFor,
  strengthMatch,
  TRGM_MIN,
  WEIGHTS,
  type CandidateSignals,
  type MatchBand,
  type MatchStage,
} from './score';
export {
  addCustomBrand,
  CUSTOM_BRAND_ROLES,
  CustomBrandError,
  CustomBrandInputSchema,
  loadSafetyRules,
  matchDrug,
  recordFormularyUse,
  toSafetyMed,
  type CustomBrandInput,
  type DrugMatch,
  type DrugRow,
} from './repo';
export {
  extractBrandAliasCandidates,
  isSafeAliasText,
  learnAliasesFromEditDiff,
  normalizeAliasText,
  type AliasSkipReason,
  type BrandAliasCandidate,
  type LearnAliasesInput,
  type LearnAliasesResult,
} from './alias-learning';
