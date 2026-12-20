// @clinic-os/scribe (T-021): consultation → RxDraft that never invents a dose.
// Worker-safe: no Node APIs and no DB imports here (DB helpers are in '@clinic-os/scribe/db').
export {
  extractEncounter,
  postProcess,
  NO_PATIENT,
  NO_RULES,
  type ExtractEncounterInput,
  type PostProcessInput,
  type ScribeSource,
} from './pipeline';
export {
  SCRIBE_DRAFT_VERSION,
  ScribeDraftSchema,
  MedReviewSchema,
  CandidateSchema,
  ReviewFlagSchema,
  ReviewStatusSchema,
  NeedsInputFieldSchema,
  type ScribeDraft,
  type MedReview,
  type Candidate,
  type ReviewFlag,
  type ReviewStatus,
  type NeedsInputField,
} from './schema';
export { GROUNDING_MIN, groundQuote, lcsTokens, type Grounding } from './grounding';
export {
  CHECKED_FIELDS,
  checkSupport,
  doseSupported,
  durationSupported,
  frequencySupported,
  stripBrandNumbers,
  type CheckedField,
  type SupportResult,
} from './support';
export {
  createListMatcher,
  trigramSimilarity,
  type DrugCandidate,
  type DrugMatcher,
  type MasterDrug,
  type MatchBand,
} from './matcher';
export { parseTranscript, renderTranscript, SPEAKERS, type Speaker } from './transcript';
export { baseKey, numbersInTokens, tokenize } from './tokens';
export {
  SCRIBE_GATE,
  EVAL_DATASETS,
  GATE_PROVIDERS,
  drugF1,
  doseHallucinationRate,
  scribeGateDecision,
  type ConsultScribeMode,
  type EvalDataset,
  type EvalRunMetrics,
  type GateDecision,
  type GateReason,
} from './gate';
