// The scribe pipeline (T-021, docs/04 §1–§4): audio or transcript → T-019 provider (AI_MODE) →
// RxDraft → deterministic post-processing (grounding, speaker gate, number check, drug master
// match, safety checks) → ScribeDraft. Only the extraction step uses a model; everything after
// it is plain TypeScript. Nothing here logs: transcripts, drafts and audio never leave the call.
import {
  hasBlockingAlert,
  runSafetyChecks,
  withDosing,
  type SafetyMed,
  type SafetyPatient,
  type SafetyRules,
} from '@clinic-os/safety';
import { ApprovableRxSchema, type RxDraft, type RxDraftDrug } from '@clinic-os/schemas';
import type { ScribeProvider, Transcript } from '@clinic-os/station/ai';
import { groundQuote, type Grounding } from './grounding';
import type { DrugCandidate, DrugMatcher, MasterDrug } from './matcher';
import {
  SCRIBE_DRAFT_VERSION,
  type Candidate,
  type MedReview,
  type NeedsInputField,
  type ReviewFlag,
  type ReviewStatus,
  type ScribeDraft,
} from './schema';
import { COMMON_BRANDS } from './common-brands';
import { heardName } from './heard';
import { adviceWasGiven, diagnosisWasNamed, isErrand, readable } from './notes';
import { alignFormularyBrand, correctBrandSpelling } from './spelling';
import { brandNumbers, checkSupport, type CheckedField } from './support';
import { baseKey, tokenize } from './tokens';
import { parseTranscript, quoteLine, type Speaker, type TranscriptLine } from './transcript';

/** How many master candidates to fetch (the single-strength check needs more than the top 3). */
const MATCH_LIMIT = 10;

export const NO_PATIENT: SafetyPatient = { age_years: null, weight_kg: null, allergies: [] };
export const NO_RULES: SafetyRules = { max_daily_mg: {}, allergy_map: {} };

export type ScribeSource =
  | { kind: 'audio'; bytes: Uint8Array; mimeType: string }
  | { kind: 'transcript'; transcript: Transcript };

export interface ExtractEncounterInput {
  /** From createScribeProvider (T-019): AI_MODE decides which providers are allowed. */
  provider: ScribeProvider;
  source: ScribeSource;
  matcher: DrugMatcher;
  /**
   * Audio only: have the provider listen and fill the draft in one step, when it can. Cheaper and
   * faster, but it leaves no transcript to check the quotes against.
   */
  oneStep?: boolean;
  /** The doctor's formulary brand names, passed to the model to resolve mishearings. */
  formulary?: readonly string[];
  patient?: SafetyPatient;
  /** Curated tables (loadSafetyRules); without them no max-dose or allergy-group claim is made. */
  rules?: SafetyRules;
}

export interface PostProcessInput {
  draft: RxDraft;
  /**
   * Speaker-labelled transcript text (DOCTOR: …). Null when the model listened and filled the draft
   * in one step: each row is then checked only against its own source_quote, and never GREEN.
   */
  transcript: string | null;
  matcher: DrugMatcher;
  patient?: SafetyPatient;
  rules?: SafetyRules;
  providerId: string;
  /** Optional doctor formulary names used only for safe post-extraction spelling fixes (T-125). */
  formulary?: readonly string[];
}

/** A doctor with this many saved medicines gets their own names only, as measured in T-125. */
const OWN_LIST_IS_ENOUGH = 40;

/** What the model answered, before any of it is checked. Hand it to `postProcess`. */
export type EncounterReading = Pick<
  PostProcessInput,
  'draft' | 'transcript' | 'providerId' | 'formulary'
>;

/**
 * The model half of the pipeline: seconds to minutes of waiting on the network, no database. The
 * docks run it before they open a transaction, because the server ends one that sits idle for 60 s
 * (T-122). Two-stage (transcribe, then extract from text) unless `oneStep` is asked for.
 */
export async function readEncounter(
  input: Pick<ExtractEncounterInput, 'provider' | 'source' | 'formulary' | 'oneStep'>,
): Promise<EncounterReading> {
  const options = input.formulary ? { formulary: input.formulary } : {};
  const carryFormulary = input.formulary ? { formulary: input.formulary } : {};
  if (input.oneStep && input.source.kind === 'audio' && input.provider.extractFromAudio) {
    const { bytes, mimeType } = input.source;
    const draft = await input.provider.extractFromAudio(bytes, mimeType, {
      ...options,
      ...((input.formulary?.length ?? 0) < OWN_LIST_IS_ENOUGH ? { spellings: COMMON_BRANDS } : {}),
    });
    return { draft, transcript: null, providerId: input.provider.id, ...carryFormulary };
  }
  const transcript =
    input.source.kind === 'audio'
      ? await input.provider.transcribe(input.source.bytes, input.source.mimeType)
      : input.source.transcript;
  const draft = await input.provider.extract(transcript, options);
  return { draft, transcript: transcript.text, providerId: input.provider.id, ...carryFormulary };
}

/** Both halves in one call, for the evals and anything else without a database to hold open. */
export async function extractEncounter(input: ExtractEncounterInput): Promise<ScribeDraft> {
  return postProcess({
    ...(await readEncounter(input)),
    matcher: input.matcher,
    ...(input.patient ? { patient: input.patient } : {}),
    ...(input.rules ? { rules: input.rules } : {}),
  });
}

interface Row {
  med: RxDraftDrug;
  grounding: Grounding;
  removed: CheckedField[];
  candidates: DrugCandidate[];
  match: DrugCandidate | null;
}

const toCandidate = (c: DrugCandidate): Candidate => ({
  drug_id: c.drug.id,
  brand: c.drug.brand,
  generic_salt: c.drug.genericSalt,
  score: Math.min(1, Math.max(0, c.score)),
  band: c.band,
});

/** True when the master has exactly one product for this brand and its name carries `n`. */
function singleStrengthCheck(brand: string, candidates: readonly DrugCandidate[]) {
  const key = baseKey(brand);
  const same = candidates.filter((c) => baseKey(c.drug.brand) === key);
  const distinct = new Set(same.map((c) => c.drug.brand.toLowerCase()));
  return (n: number): boolean =>
    distinct.size === 1 && same.length > 0 && brandNumbers(same[0]?.drug.brand ?? '').includes(n);
}

const SPOKEN_FORMS: ReadonlySet<string> = new Set([
  'cream',
  'lotion',
  'gel',
  'ointment',
  'drops',
  'spray',
  'inhaler',
  'syrup',
  'suspension',
  'powder',
  'sachet',
]);

function hasContiguousTokens(spoken: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0 || phrase.length > spoken.length) return false;
  for (let i = 0; i <= spoken.length - phrase.length; i += 1) {
    if (phrase.every((t, j) => spoken[i + j] === t)) return true;
  }
  return false;
}

/** A model once wrote the word "null" as a dose. That is an empty field, and must block Approve. */
function realText<T extends string>(value: T | null): T | null {
  return value !== null && /^\s*(null|none|nil|undefined|unknown|n\/?a|-*)\s*$/i.test(value)
    ? null
    : value;
}

async function processRow(
  given: RxDraftDrug,
  transcript: readonly TranscriptLine[] | null,
  matcher: DrugMatcher,
  formulary?: readonly string[],
): Promise<Row | { prior: { name: string; source_quote: string | null } }> {
  const raw: RxDraftDrug = {
    ...given,
    dose: realText(given.dose),
    frequency: realText(given.frequency),
    route: realText(given.route),
    instructions: realText(given.instructions),
  };
  // generic_salt never comes from the model (D-007): keep its text only as a name to match on.
  const name = raw.brand ?? raw.generic_salt ?? '';
  const med: RxDraftDrug = { ...raw, brand: name, generic_salt: null };
  const lines = transcript ?? (raw.source_quote === null ? [] : [quoteLine(raw.source_quote)]);
  const grounding = groundQuote(raw.source_quote, lines);

  // Speaker gate (docs/04 §4): a grounded order said by anyone but the doctor is not prescribed.
  if (grounding.grounded && grounding.speaker !== 'doctor') {
    return { prior: { name, source_quote: raw.source_quote } };
  }

  // An ungrounded row has no evidence, so every number-bearing field is removed.
  const evidence = grounding.grounded ? grounding.evidence : [];
  let candidates = await matcher.match(name, MATCH_LIMIT);
  const support = checkSupport(med, evidence, singleStrengthCheck(name, candidates));
  if (support.med.brand !== name) {
    candidates = await matcher.match(support.med.brand ?? '', MATCH_LIMIT);
  }
  // Safe formulary & spelling alignment (T-125): align dosage-form differences when grounded
  // against verified transcript evidence, then run spelling correction if not exact in master.
  const spoken =
    grounding.grounded && grounding.line !== null ? (lines[grounding.line]?.tokens ?? []) : [];
  let activeBrand = support.med.brand ?? '';
  if (grounding.grounded && activeBrand !== '' && formulary && formulary.length > 0) {
    const aligned = alignFormularyBrand(activeBrand, formulary, grounding.evidence.join(' '));
    if (aligned !== null) {
      support.med.brand = aligned;
      activeBrand = aligned;
      candidates = await matcher.match(aligned, MATCH_LIMIT);
    }
  }
  if (
    grounding.grounded &&
    activeBrand !== '' &&
    !candidates.some((c) => c.band === 'GREEN') &&
    spoken.length > 0
  ) {
    const baseTokens = tokenize(activeBrand);
    const formMatches = candidates.filter((c) => {
      const candTokens = tokenize(c.drug.brand);
      const last = candTokens[candTokens.length - 1] ?? '';
      return (
        candTokens.length === baseTokens.length + 1 &&
        SPOKEN_FORMS.has(last) &&
        baseTokens.every((t, i) => candTokens[i] === t) &&
        hasContiguousTokens(spoken, candTokens)
      );
    });
    const uniqueForms = [...new Set(formMatches.map((c) => c.drug.brand))];
    if (uniqueForms.length === 1 && uniqueForms[0]) {
      support.med.brand = uniqueForms[0];
      activeBrand = uniqueForms[0];
      candidates = await matcher.match(uniqueForms[0], MATCH_LIMIT);
    }
  }
  const exactBaseInMaster =
    activeBrand !== '' && candidates.some((c) => baseKey(c.drug.brand) === baseKey(activeBrand));
  if (grounding.grounded && !exactBaseInMaster && activeBrand !== '') {
    const corrected = correctBrandSpelling(activeBrand, {
      ...(formulary ? { formulary } : {}),
      spellings: COMMON_BRANDS,
    });
    if (corrected !== null && baseKey(corrected) !== baseKey(activeBrand)) {
      support.med.brand = corrected;
      activeBrand = corrected;
      candidates = await matcher.match(corrected, MATCH_LIMIT);
    }
  }
  const best = candidates[0];
  let match = grounding.grounded && best?.band === 'GREEN' ? best : null;
  if (match !== null) {
    const name = await heardName(match.drug.brand, spoken, matcher);
    if (name.verdict !== 'heard') {
      // The doctor picks. A product that was not named is not even shown as the medicine.
      match = null;
      if (name.verdict === 'not_said' && name.words !== null) {
        const correctedWords =
          formulary && formulary.length > 0
            ? correctBrandSpelling(name.words, {
                formulary,
                spellings: COMMON_BRANDS,
              })
            : null;
        const nextBrand = correctedWords ?? name.words;
        support.med.brand = nextBrand;
        candidates = await matcher.match(nextBrand, MATCH_LIMIT);
      }
      candidates = candidates.map((c) => (c.band === 'GREEN' ? { ...c, band: 'AMBER' } : c));
    } else {
      support.med.brand = match.drug.brand;
    }
  } else if (grounding.grounded && activeBrand !== '' && spoken.length > 0) {
    // Also reject unspoken brands that weren't a GREEN match (e.g. Electral when doctor said ORS).
    const name = await heardName(activeBrand, spoken, matcher);
    if (name.verdict === 'not_said') {
      let replacement = name.words;
      if (replacement === null && formulary && formulary.length > 0) {
        const spokenKeys = [
          ...new Set(
            formulary
              .filter((f) => {
                const ft = tokenize(f);
                return ft.length > 0 && hasContiguousTokens(spoken, ft);
              })
              .map((f) => f.trim()),
          ),
        ];
        const uniqueBases = new Set(spokenKeys.map(baseKey));
        if (uniqueBases.size === 1 && spokenKeys[0]) replacement = spokenKeys[0];
      }
      if (replacement !== null) {
        const correctedWords =
          formulary && formulary.length > 0
            ? correctBrandSpelling(replacement, {
                formulary,
                spellings: COMMON_BRANDS,
              })
            : null;
        const nextBrand = correctedWords ?? replacement;
        support.med.brand = nextBrand;
        candidates = (await matcher.match(nextBrand, MATCH_LIMIT)).map((c) =>
          c.band === 'GREEN' ? { ...c, band: 'AMBER' } : c,
        );
      }
    }
  }
  return {
    med: { ...support.med, generic_salt: match?.drug.genericSalt ?? null },
    grounding,
    removed: support.removed,
    candidates,
    match,
  };
}

/** "leta hoon", "roz leti ho", "chal rahi hai": what the patient takes already. */
const ALREADY_TAKEN =
  /\b((leta|leti|lete|khata|khati|khate) (hoon|hu|hun|ho|hain|hai)|(le|kha) (raha|rahi|rahe) (hoon|hu|hun|ho|hain|hai)|(chal|chalu) (hi |to )?(raha|rahi|rahe) (hai|hain|thi|tha))\b/;
/** "teen baar lena pada": had to take it, in the past. */
const HAD_TO = /\b(lena|leni|khana|khani) (pada|padi|padta|padti|pad)\b/g;
/** Any word that could be the doctor's order, "keep taking it" included. */
const ORDERED =
  /\b(lena|leni|lene|lijiye|lijiyega|lo|dena|deni|dijiye|do|de|karna|karo|rakhna|rakho|rakhiye|rehna|raho|rahiye|continue|chalu|jaari|jari|chalne|likh|likha|likhta|lagana|lagao|khana|khani|piyo|peena|shuru|start|badha|badhao)\b/;

/**
 * One step from sound has no speaker labels, so the speaker gate can't see that a line is the
 * patient's. Two signs count: the model filed the same words as a medicine the patient already
 * takes, or the words say so and hold no order. Never when an amount or days were given. The
 * consultation names these medicines, so one that was meant as an order can still be added.
 */
function isPatientsOwn(raw: RxDraftDrug, prior: RxDraft['prior_meds_mentioned_not_prescribed']) {
  if (raw.source_quote === null || raw.dose !== null) return false;
  if (raw.duration !== null && raw.duration !== 'CONTINUE') return false;
  const said = tokenize(raw.source_quote).join(' ');
  return (
    (ALREADY_TAKEN.test(said) && !ORDERED.test(said.replace(HAD_TO, ''))) ||
    prior.some(
      (p) =>
        p.source_quote !== null &&
        baseKey(p.name) === baseKey(raw.brand ?? raw.generic_salt ?? '') &&
        tokenize(p.source_quote).join(' ') === said,
    )
  );
}

/** Doses are read by the same rules as on the consult screen (T-128, T-131). */
function toSafetyMed(drug: MasterDrug, med: RxDraftDrug, rules: SafetyRules): SafetyMed | null {
  const salts =
    drug.ingredients.length > 0
      ? drug.ingredients.map((i) => ({ salt: i.salt, strength_mg: i.strength_mg }))
      : (drug.genericSalt ?? '')
          .split('+')
          .map((s) => s.trim())
          .filter((s) => s !== '')
          .map((salt) => ({ salt, strength_mg: null }));
  if (salts.length === 0) return null;
  const base: SafetyMed = {
    brand: drug.brand,
    salts,
    schedule: drug.schedule ?? 'OTC',
    drug_classes: drug.drugClasses,
    form: drug.form,
    units_per_admin: null,
    admins_per_day: null,
  };
  return withDosing(base, med.dose, med.frequency, rules);
}

const REQUIRED: readonly ('dose' | 'frequency' | 'duration')[] = ['dose', 'frequency', 'duration'];

/** Deterministic post-processing of a model draft. Exported for unit tests and evals. */
export async function postProcess(input: PostProcessInput): Promise<ScribeDraft> {
  const lines = input.transcript === null ? null : parseTranscript(input.transcript);
  /** Who said these words, or null when nobody did. */
  const speakerOf = (quote: string | null): Speaker | null => {
    const g = groundQuote(quote, lines ?? (quote === null ? [] : [quoteLine(quote)]));
    return g.grounded ? g.speaker : null;
  };
  const rows: Row[] = [];
  const prior = [...input.draft.prior_meds_mentioned_not_prescribed];
  const priorKeys = new Set(prior.map((p) => baseKey(p.name)));
  let moved = 0;

  for (const raw of input.draft.medications) {
    const out =
      lines === null && isPatientsOwn(raw, input.draft.prior_meds_mentioned_not_prescribed)
        ? { prior: { name: raw.brand ?? raw.generic_salt ?? '', source_quote: raw.source_quote } }
        : await processRow(raw, lines, input.matcher, input.formulary);
    if ('prior' in out) {
      moved += 1;
      const key = baseKey(out.prior.name);
      if (out.prior.name !== '' && !priorKeys.has(key)) {
        priorKeys.add(key);
        prior.push(out.prior);
      }
    } else {
      rows.push(out);
    }
  }

  // Step 4: deterministic safety checks (T-008) on rows with a master drug (GREEN, or the
  // best AMBER guess so an allergy shows before the doctor confirms).
  const rules = input.rules ?? NO_RULES;
  const safetyIndex: number[] = [];
  const safetyMeds: SafetyMed[] = [];
  rows.forEach((row, i) => {
    const best = row.candidates[0];
    const drug =
      row.match?.drug ?? (row.grounding.grounded && best?.band === 'AMBER' ? best.drug : null);
    const sm = drug ? toSafetyMed(drug, row.med, rules) : null;
    if (sm) {
      safetyIndex.push(i);
      safetyMeds.push(sm);
    }
  });
  const alerts = runSafetyChecks({
    patient: input.patient ?? NO_PATIENT,
    medications: safetyMeds,
    rules,
  }).map((a) => ({ ...a, indexes: a.indexes.map((k) => safetyIndex[k] ?? -1) }));

  // Notes the doctor did not say are left out, never reworded (T-125).
  const chiefComplaints = input.draft.chief_complaints
    .filter((c) => speakerOf(c.source_quote) !== null)
    .map((c) => ({ ...c, text: readable(c.text, c.source_quote) }));
  const diagnosis = input.draft.diagnosis.filter(
    (d) =>
      speakerOf(d.source_quote) === 'doctor' && diagnosisWasNamed(d.text, d.source_quote ?? ''),
  );
  const advice = input.draft.advice
    .filter(
      (a) => speakerOf(a.source_quote) === 'doctor' && adviceWasGiven(a.text, a.source_quote ?? ''),
    )
    .map((a) => ({ ...a, text: readable(a.text, a.source_quote) }));
  const investigations = input.draft.investigations.filter((i) => !isErrand(i.source_quote ?? ''));

  const review: MedReview[] = rows.map((row, i) => reviewRow(row, i, alerts, lines === null));
  const rx: RxDraft = {
    ...input.draft,
    chief_complaints: chiefComplaints,
    diagnosis,
    investigations,
    advice,
    prior_meds_mentioned_not_prescribed: prior,
    medications: rows.map((r) => r.med),
  };
  return {
    version: SCRIBE_DRAFT_VERSION,
    rx,
    review,
    alerts,
    moved_to_prior_meds: moved,
    approvable_as_is:
      ApprovableRxSchema.safeParse(rx).success &&
      rx.medications.every((m) => m.generic_salt !== null) &&
      review.every((r) => r.status !== 'RED' && !r.flags.includes('QUOTE_UNCHECKED')) &&
      !hasBlockingAlert(alerts),
    provider: input.providerId,
  };
}

function reviewRow(
  row: Row,
  index: number,
  alerts: readonly { severity: string; indexes: readonly number[] }[],
  quoteUnchecked: boolean,
): MedReview {
  const best = row.candidates[0];
  const needs: NeedsInputField[] = [];
  if (row.match === null) needs.push('drug');
  if (row.removed.includes('strength')) needs.push('strength');
  for (const f of REQUIRED) if (row.med[f] === null) needs.push(f);

  const mine = alerts.filter((a) => a.indexes.includes(index));
  const flags: ReviewFlag[] = [];
  if (!row.grounding.grounded) flags.push('UNGROUNDED');
  if (quoteUnchecked) flags.push('QUOTE_UNCHECKED');
  if (!best) flags.push('NOT_IN_MASTER');
  else if (best.band !== 'GREEN') flags.push('LOW_MATCH');
  if (row.removed.length > 0) flags.push('VALUE_REMOVED');
  if (needs.some((n) => n !== 'drug')) flags.push('NEEDS_INPUT');
  if (mine.some((a) => a.severity === 'block')) flags.push('SAFETY_BLOCK');
  if (mine.some((a) => a.severity === 'warn')) flags.push('SAFETY_WARN');

  let status: ReviewStatus = 'GREEN';
  if (
    flags.includes('UNGROUNDED') ||
    flags.includes('NOT_IN_MASTER') ||
    flags.includes('NEEDS_INPUT') ||
    flags.includes('SAFETY_BLOCK') ||
    best?.band === 'RED'
  ) {
    status = 'RED';
  } else if (
    flags.includes('LOW_MATCH') ||
    flags.includes('SAFETY_WARN') ||
    flags.includes('QUOTE_UNCHECKED')
  ) {
    status = 'AMBER';
  }

  return {
    status,
    flags,
    grounding: {
      overlap: Math.round(row.grounding.overlap * 1e4) / 1e4,
      speaker: row.grounding.speaker,
    },
    needs_doctor_input: needs,
    removed: row.removed,
    match: row.match ? toCandidate(row.match) : null,
    candidates: row.candidates.slice(0, 3).map(toCandidate),
  };
}
