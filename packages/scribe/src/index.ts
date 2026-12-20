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
export {
  GROUNDING_MAX_GAP,
  GROUNDING_MIN,
  groundQuote,
  lcsTokens,
  windowedLcsTokens,
  type Grounding,
} from './grounding';
export {
  CHECKED_FIELDS,
  checkSupport,
  doseSupported,
  durationSupported,
  frequencySupported,
  stripBrandNumbers,
  textNumbersSupported,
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
  EVAL_DATASETS,
  EvalReportJsonSchema,
  GATE_PROVIDERS,
  SCRIBE_GATE,
  SHA256_HEX,
  doseHallucinationRate,
  drugF1,
  parseEvalReport,
  scribeGateDecision,
  sha256Hex,
  type ConsultScribeMode,
  type EvalDataset,
  type EvalReportJson,
  type EvalRunMetrics,
  type GateDecision,
  type GateReason,
  type ParsedEvalReport,
} from './gate';
export { unitsPerAdmin } from './pipeline';
export {
  OVERRIDE_REASONS,
  OVERRIDE_REASON_LABELS,
  OverrideReasonSchema,
  alertKey,
  appliedOverrides,
  approvalBlockers,
  blockerSummary,
  consultSafetyMed,
  runConsultSafety,
  rxEditDiff,
  saltName,
  type ApprovalBlocker,
  type ApprovalInput,
  type ConsultSafetyInput,
  type OverrideReason,
} from './consult';
